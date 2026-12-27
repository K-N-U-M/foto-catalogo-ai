"""Thread-safe SQLite WAL repository with FTS5 search index."""

from __future__ import annotations

import json
import sqlite3
import threading
from datetime import datetime, timezone
from pathlib import Path
from typing import Any

from backend.config import DB_PATH, ensure_data_dirs


def _utc_now() -> str:
    return datetime.now(timezone.utc).isoformat(timespec="seconds")


def _row_to_dict(row: sqlite3.Row | None) -> dict[str, Any] | None:
    if row is None:
        return None
    d = dict(row)
    if "ai_tags" in d and isinstance(d["ai_tags"], str):
        try:
            d["ai_tags_list"] = json.loads(d["ai_tags"]) if d["ai_tags"] else []
        except json.JSONDecodeError:
            d["ai_tags_list"] = [t.strip() for t in d["ai_tags"].split(",") if t.strip()]
    elif "ai_tags" in d:
        d["ai_tags_list"] = []
    # Don't accidentally leak raw blobs when serializing photo listings
    if "has_clip_vec" not in d and "clip_vec" in d:
        d["has_clip_vec"] = d["clip_vec"] is not None
    return d


def _safe_photo_summary(row: sqlite3.Row) -> dict[str, Any]:
    d = _row_to_dict(row) or {}
    d["has_clip_vec"] = d.get("clip_vec") is not None
    d["has_color_vec"] = d.get("color_vec") is not None
    d.pop("clip_vec", None)
    d.pop("color_vec", None)
    return d


class PhotoRepository:
    def __init__(self, db_path: Path = DB_PATH) -> None:
        ensure_data_dirs()
        self.db_path = db_path
        self._lock = threading.RLock()
        self._conn = sqlite3.connect(str(db_path), check_same_thread=False, timeout=30.0)
        self._conn.row_factory = sqlite3.Row
        self._init_schema()

    def _init_schema(self) -> None:
        with self._lock:
            cur = self._conn.cursor()
            cur.execute("PRAGMA journal_mode=WAL;")
            cur.execute("PRAGMA synchronous=NORMAL;")
            cur.execute("PRAGMA foreign_keys=ON;")
            cur.executescript(
                """
                CREATE TABLE IF NOT EXISTS folders (
                    id INTEGER PRIMARY KEY AUTOINCREMENT,
                    path TEXT UNIQUE NOT NULL,
                    recursive INTEGER DEFAULT 1,
                    last_scanned_at TEXT,
                    photo_count INTEGER DEFAULT 0
                );

                CREATE TABLE IF NOT EXISTS photos (
                    id INTEGER PRIMARY KEY AUTOINCREMENT,
                    folder_id INTEGER NOT NULL REFERENCES folders(id) ON DELETE CASCADE,
                    path TEXT UNIQUE NOT NULL,
                    filename TEXT NOT NULL,
                    extension TEXT NOT NULL,
                    dir_path TEXT NOT NULL,
                    size_bytes INTEGER DEFAULT 0,
                    mtime REAL DEFAULT 0,
                    width INTEGER DEFAULT 0,
                    height INTEGER DEFAULT 0,
                    exif_date TEXT,
                    sha256 TEXT,
                    dhash TEXT,
                    phash TEXT,
                    color_vec BLOB,
                    clip_vec BLOB,
                    ai_category TEXT,
                    ai_title TEXT,
                    ai_description TEXT,
                    ai_tags TEXT,
                    ai_slug TEXT,
                    ai_provider TEXT,
                    ai_analyzed_at TEXT,
                    thumb_path TEXT,
                    created_at TEXT,
                    updated_at TEXT
                );

                CREATE INDEX IF NOT EXISTS idx_photos_folder ON photos(folder_id);
                CREATE INDEX IF NOT EXISTS idx_photos_sha256 ON photos(sha256);
                CREATE INDEX IF NOT EXISTS idx_photos_category ON photos(ai_category);
                CREATE INDEX IF NOT EXISTS idx_photos_filename ON photos(filename);
                CREATE INDEX IF NOT EXISTS idx_photos_mtime ON photos(mtime);

                CREATE VIRTUAL TABLE IF NOT EXISTS photos_fts USING fts5(
                    photo_id UNINDEXED,
                    filename,
                    ai_category,
                    ai_title,
                    ai_description,
                    ai_tags
                );

                CREATE TABLE IF NOT EXISTS batch_operations (
                    id INTEGER PRIMARY KEY AUTOINCREMENT,
                    op_type TEXT NOT NULL,
                    created_at TEXT NOT NULL,
                    total_items INTEGER DEFAULT 0,
                    succeeded_items INTEGER DEFAULT 0,
                    failed_items INTEGER DEFAULT 0,
                    created_dirs TEXT DEFAULT '[]',
                    undone INTEGER DEFAULT 0
                );

                CREATE TABLE IF NOT EXISTS batch_items (
                    id INTEGER PRIMARY KEY AUTOINCREMENT,
                    batch_id INTEGER NOT NULL REFERENCES batch_operations(id) ON DELETE CASCADE,
                    photo_id INTEGER,
                    old_path TEXT NOT NULL,
                    new_path TEXT,
                    status TEXT NOT NULL,
                    error TEXT
                );

                CREATE TABLE IF NOT EXISTS benchmark_runs (
                    id INTEGER PRIMARY KEY AUTOINCREMENT,
                    created_at TEXT NOT NULL,
                    folder_path TEXT NOT NULL,
                    sample_size INTEGER NOT NULL,
                    arch_a_json TEXT NOT NULL,
                    arch_b_json TEXT NOT NULL,
                    hardware_json TEXT NOT NULL,
                    recommendation TEXT
                );
                """
            )
            self._conn.commit()

    def close(self) -> None:
        with self._lock:
            self._conn.close()

    def _sync_fts(self, cur: sqlite3.Cursor, photo_id: int) -> None:
        row = cur.execute(
            "SELECT filename, ai_category, ai_title, ai_description, ai_tags FROM photos WHERE id = ?",
            (photo_id,),
        ).fetchone()
        cur.execute("DELETE FROM photos_fts WHERE photo_id = ?", (photo_id,))
        if row is None:
            return
        tags_text = ""
        raw_tags = row["ai_tags"] or ""
        if raw_tags:
            try:
                parsed = json.loads(raw_tags)
                if isinstance(parsed, list):
                    tags_text = " ".join(str(x) for x in parsed)
                else:
                    tags_text = str(parsed)
            except json.JSONDecodeError:
                tags_text = str(raw_tags)
        cur.execute(
            """
            INSERT INTO photos_fts (photo_id, filename, ai_category, ai_title, ai_description, ai_tags)
            VALUES (?, ?, ?, ?, ?, ?)
            """,
            (
                photo_id,
                row["filename"] or "",
                row["ai_category"] or "",
                row["ai_title"] or "",
                row["ai_description"] or "",
                tags_text,
            ),
        )

    # ---------- Folders ----------

    def upsert_folder(self, path: str, recursive: bool = True) -> dict[str, Any]:
        norm_path = str(Path(path).resolve())
        with self._lock:
            cur = self._conn.cursor()
            cur.execute(
                """
                INSERT INTO folders (path, recursive, last_scanned_at)
                VALUES (?, ?, ?)
                ON CONFLICT(path) DO UPDATE SET recursive = excluded.recursive
                """,
                (norm_path, 1 if recursive else 0, _utc_now()),
            )
            self._conn.commit()
            row = cur.execute("SELECT * FROM folders WHERE path = ?", (norm_path,)).fetchone()
            return dict(row)

    def update_folder_scan_stats(self, folder_id: int) -> None:
        with self._lock:
            cur = self._conn.cursor()
            count = cur.execute(
                "SELECT COUNT(*) FROM photos WHERE folder_id = ?", (folder_id,)
            ).fetchone()[0]
            cur.execute(
                "UPDATE folders SET photo_count = ?, last_scanned_at = ? WHERE id = ?",
                (int(count), _utc_now(), folder_id),
            )
            self._conn.commit()

    def list_folders(self) -> list[dict[str, Any]]:
        with self._lock:
            rows = self._conn.execute(
                """
                SELECT f.*,
                       (SELECT COUNT(*) FROM photos p WHERE p.folder_id = f.id) AS actual_count,
                       (SELECT COUNT(*) FROM photos p WHERE p.folder_id = f.id AND p.ai_analyzed_at IS NOT NULL) AS analyzed_count,
                       (SELECT COUNT(*) FROM photos p WHERE p.folder_id = f.id AND p.clip_vec IS NOT NULL) AS embedded_count
                FROM folders f
                ORDER BY f.last_scanned_at DESC, f.id DESC
                """
            ).fetchall()
            out: list[dict[str, Any]] = []
            for r in rows:
                d = dict(r)
                d["photo_count"] = d.pop("actual_count", d.get("photo_count", 0))
                out.append(d)
            return out

    def get_folder(self, folder_id: int) -> dict[str, Any] | None:
        with self._lock:
            row = self._conn.execute("SELECT * FROM folders WHERE id = ?", (folder_id,)).fetchone()
            return dict(row) if row else None

    # ---------- Photos ----------

    def get_existing_photos_map(self, folder_id: int) -> dict[str, dict[str, Any]]:
        with self._lock:
            rows = self._conn.execute(
                "SELECT id, path, size_bytes, mtime, thumb_path, sha256 FROM photos WHERE folder_id = ?",
                (folder_id,),
            ).fetchall()
            return {r["path"]: dict(r) for r in rows}

    def upsert_photo(self, data: dict[str, Any]) -> int:
        now = _utc_now()
        with self._lock:
            cur = self._conn.cursor()
            cur.execute(
                """
                INSERT INTO photos (
                    folder_id, path, filename, extension, dir_path,
                    size_bytes, mtime, width, height, exif_date,
                    sha256, dhash, phash, color_vec, thumb_path,
                    created_at, updated_at
                ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
                ON CONFLICT(path) DO UPDATE SET
                    folder_id = excluded.folder_id,
                    filename = excluded.filename,
                    extension = excluded.extension,
                    dir_path = excluded.dir_path,
                    size_bytes = excluded.size_bytes,
                    mtime = excluded.mtime,
                    width = excluded.width,
                    height = excluded.height,
                    exif_date = excluded.exif_date,
                    sha256 = excluded.sha256,
                    dhash = excluded.dhash,
                    phash = excluded.phash,
                    color_vec = excluded.color_vec,
                    thumb_path = excluded.thumb_path,
                    updated_at = excluded.updated_at
                """,
                (
                    data["folder_id"],
                    data["path"],
                    data["filename"],
                    data["extension"],
                    data["dir_path"],
                    data.get("size_bytes", 0),
                    data.get("mtime", 0.0),
                    data.get("width", 0),
                    data.get("height", 0),
                    data.get("exif_date"),
                    data.get("sha256"),
                    data.get("dhash"),
                    data.get("phash"),
                    data.get("color_vec"),
                    data.get("thumb_path"),
                    now,
                    now,
                ),
            )
            row = cur.execute("SELECT id FROM photos WHERE path = ?", (data["path"],)).fetchone()
            photo_id = int(row["id"])
            self._sync_fts(cur, photo_id)
            self._conn.commit()
            return photo_id

    def remove_missing_photos(self, folder_id: int, valid_paths: set[str]) -> int:
        with self._lock:
            cur = self._conn.cursor()
            rows = cur.execute(
                "SELECT id, path FROM photos WHERE folder_id = ?", (folder_id,)
            ).fetchall()
            to_delete = [int(r["id"]) for r in rows if r["path"] not in valid_paths]
            for pid in to_delete:
                cur.execute("DELETE FROM photos_fts WHERE photo_id = ?", (pid,))
                cur.execute("DELETE FROM photos WHERE id = ?", (pid,))
            self._conn.commit()
            return len(to_delete)

    def get_photo(self, photo_id: int, include_vectors: bool = False) -> dict[str, Any] | None:
        with self._lock:
            row = self._conn.execute("SELECT * FROM photos WHERE id = ?", (photo_id,)).fetchone()
            if row is None:
                return None
            if include_vectors:
                return _row_to_dict(row)
            return _safe_photo_summary(row)

    def get_photos_by_ids(
        self, photo_ids: list[int], include_vectors: bool = False
    ) -> list[dict[str, Any]]:
        if not photo_ids:
            return []
        with self._lock:
            placeholders = ",".join("?" for _ in photo_ids)
            rows = self._conn.execute(
                f"SELECT * FROM photos WHERE id IN ({placeholders})", photo_ids
            ).fetchall()
            id_map = {
                int(r["id"]): (_row_to_dict(r) if include_vectors else _safe_photo_summary(r))
                for r in rows
            }
            return [id_map[pid] for pid in photo_ids if pid in id_map]

    def get_folder_photos(
        self, folder_id: int, include_vectors: bool = True
    ) -> list[dict[str, Any]]:
        with self._lock:
            rows = self._conn.execute(
                "SELECT * FROM photos WHERE folder_id = ? ORDER BY filename COLLATE NOCASE ASC",
                (folder_id,),
            ).fetchall()
            if include_vectors:
                return [_row_to_dict(r) for r in rows if r is not None]
            return [_safe_photo_summary(r) for r in rows]

    def update_ai_metadata(
        self,
        photo_id: int,
        category: str,
        title: str,
        description: str,
        tags: list[str],
        slug: str,
        provider: str,
    ) -> None:
        now = _utc_now()
        tags_json = json.dumps([str(t).strip() for t in tags if str(t).strip()], ensure_ascii=False)
        with self._lock:
            cur = self._conn.cursor()
            cur.execute(
                """
                UPDATE photos
                SET ai_category = ?, ai_title = ?, ai_description = ?,
                    ai_tags = ?, ai_slug = ?, ai_provider = ?,
                    ai_analyzed_at = ?, updated_at = ?
                WHERE id = ?
                """,
                (
                    category.strip() if category else "Sin categoría",
                    title.strip() if title else "",
                    description.strip() if description else "",
                    tags_json,
                    slug.strip() if slug else "",
                    provider,
                    now,
                    now,
                    photo_id,
                ),
            )
            self._sync_fts(cur, photo_id)
            self._conn.commit()

    def propagate_ai_to_sha256_duplicates(
        self, source_photo_id: int, sha256: str, folder_id: int | None = None
    ) -> int:
        if not sha256:
            return 0
        with self._lock:
            cur = self._conn.cursor()
            src = cur.execute(
                """
                SELECT ai_category, ai_title, ai_description, ai_tags, ai_slug, ai_provider
                FROM photos WHERE id = ?
                """,
                (source_photo_id,),
            ).fetchone()
            if src is None or not src["ai_provider"]:
                return 0
            params: list[Any] = [sha256, source_photo_id]
            sql = "SELECT id FROM photos WHERE sha256 = ? AND id != ? AND ai_analyzed_at IS NULL"
            if folder_id is not None:
                sql += " AND folder_id = ?"
                params.append(folder_id)
            targets = [int(r["id"]) for r in cur.execute(sql, params).fetchall()]
            now = _utc_now()
            for tid in targets:
                cur.execute(
                    """
                    UPDATE photos
                    SET ai_category = ?, ai_title = ?, ai_description = ?,
                        ai_tags = ?, ai_slug = ?, ai_provider = ?,
                        ai_analyzed_at = ?, updated_at = ?
                    WHERE id = ?
                    """,
                    (
                        src["ai_category"],
                        src["ai_title"],
                        src["ai_description"],
                        src["ai_tags"],
                        src["ai_slug"],
                        f"{src['ai_provider']} (copia exacta)",
                        now,
                        now,
                        tid,
                    ),
                )
                self._sync_fts(cur, tid)
            self._conn.commit()
            return len(targets)

    def update_clip_vec(self, photo_id: int, clip_vec_bytes: bytes) -> None:
        with self._lock:
            self._conn.execute(
                "UPDATE photos SET clip_vec = ?, updated_at = ? WHERE id = ?",
                (clip_vec_bytes, _utc_now(), photo_id),
            )
            self._conn.commit()

    def update_photo_path(self, photo_id: int, new_path: str) -> None:
        p = Path(new_path)
        now = _utc_now()
        with self._lock:
            cur = self._conn.cursor()
            cur.execute(
                """
                UPDATE photos
                SET path = ?, filename = ?, extension = ?, dir_path = ?, updated_at = ?
                WHERE id = ?
                """,
                (str(p), p.name, p.suffix.lower(), str(p.parent), now, photo_id),
            )
            self._sync_fts(cur, photo_id)
            self._conn.commit()

    def delete_photos_records(self, photo_ids: list[int]) -> list[int]:
        if not photo_ids:
            return []
        affected_folders: set[int] = set()
        with self._lock:
            cur = self._conn.cursor()
            for pid in photo_ids:
                row = cur.execute("SELECT folder_id FROM photos WHERE id = ?", (pid,)).fetchone()
                if row:
                    affected_folders.add(int(row["folder_id"]))
                cur.execute("DELETE FROM photos_fts WHERE photo_id = ?", (pid,))
                cur.execute("DELETE FROM photos WHERE id = ?", (pid,))
            self._conn.commit()
        for fid in affected_folders:
            self.update_folder_scan_stats(fid)
        return list(affected_folders)

    def get_categories(self, folder_id: int | None = None) -> list[dict[str, Any]]:
        with self._lock:
            if folder_id is not None:
                rows = self._conn.execute(
                    """
                    SELECT COALESCE(NULLIF(TRIM(ai_category), ''), 'Sin analizar') AS category,
                           COUNT(*) AS count
                    FROM photos
                    WHERE folder_id = ?
                    GROUP BY category
                    ORDER BY count DESC, category COLLATE NOCASE ASC
                    """,
                    (folder_id,),
                ).fetchall()
            else:
                rows = self._conn.execute(
                    """
                    SELECT COALESCE(NULLIF(TRIM(ai_category), ''), 'Sin analizar') AS category,
                           COUNT(*) AS count
                    FROM photos
                    GROUP BY category
                    ORDER BY count DESC, category COLLATE NOCASE ASC
                    """
                ).fetchall()
            return [{"category": r["category"], "count": int(r["count"])} for r in rows]

    def fts_search_ids(self, query: str, folder_id: int | None = None, limit: int = 500) -> list[tuple[int, float]]:
        cleaned = (query or "").strip()
        if not cleaned:
            return []
        tokens = ["".join(ch for ch in t if ch.isalnum() or ch in "_-") for t in cleaned.split()]
        tokens = [t for t in tokens if t]
        if not tokens:
            return []

        fts_expr = " OR ".join(f'"{t}"*' for t in tokens)
        scored: dict[int, float] = {}
        with self._lock:
            try:
                sql = """
                    SELECT f.photo_id, bm25(photos_fts) AS rank
                    FROM photos_fts f
                    JOIN photos p ON p.id = f.photo_id
                    WHERE photos_fts MATCH ?
                """
                params: list[Any] = [fts_expr]
                if folder_id is not None:
                    sql += " AND p.folder_id = ?"
                    params.append(folder_id)
                sql += " ORDER BY rank ASC LIMIT ?"
                params.append(limit)
                rows = self._conn.execute(sql, params).fetchall()
                for r in rows:
                    # Convert BM25 (lower is better, often negative) to positive 0..1 score
                    raw_rank = float(r["rank"])
                    score = 1.0 / (1.0 + max(0.0, raw_rank + 5.0) * 0.25)
                    scored[int(r["photo_id"])] = round(score, 4)
            except sqlite3.OperationalError:
                pass

            # Substring LIKE fallback for partial Spanish matches
            like_pattern = f"%{cleaned}%"
            sql_like = """
                SELECT id FROM photos
                WHERE (
                    filename LIKE ? OR
                    COALESCE(ai_category, '') LIKE ? OR
                    COALESCE(ai_title, '') LIKE ? OR
                    COALESCE(ai_description, '') LIKE ? OR
                    COALESCE(ai_tags, '') LIKE ?
                )
            """
            like_params: list[Any] = [like_pattern] * 5
            if folder_id is not None:
                sql_like += " AND folder_id = ?"
                like_params.append(folder_id)
            sql_like += " LIMIT ?"
            like_params.append(limit)
            for r in self._conn.execute(sql_like, like_params).fetchall():
                pid = int(r["id"])
                if pid not in scored:
                    scored[pid] = 0.55

        return sorted(scored.items(), key=lambda x: x[1], reverse=True)

    def query_photos(
        self,
        folder_id: int | None = None,
        category: str | None = None,
        only_unanalyzed: bool = False,
        sort: str = "name_asc",
        limit: int = 120,
        offset: int = 0,
        restrict_ids: list[int] | None = None,
    ) -> tuple[list[dict[str, Any]], int]:
        where: list[str] = []
        params: list[Any] = []

        if folder_id is not None:
            where.append("folder_id = ?")
            params.append(folder_id)
        if category:
            if category == "Sin analizar":
                where.append("(ai_category IS NULL OR TRIM(ai_category) = '')")
            else:
                where.append("ai_category = ?")
                params.append(category)
        if only_unanalyzed:
            where.append("ai_analyzed_at IS NULL")
        if restrict_ids is not None:
            if not restrict_ids:
                return [], 0
            placeholders = ",".join("?" for _ in restrict_ids)
            where.append(f"id IN ({placeholders})")
            params.extend(restrict_ids)

        where_sql = f"WHERE {' AND '.join(where)}" if where else ""
        order_map = {
            "name_asc": "filename COLLATE NOCASE ASC",
            "name_desc": "filename COLLATE NOCASE DESC",
            "date_desc": "COALESCE(exif_date, '') DESC, mtime DESC",
            "date_asc": "COALESCE(exif_date, '') ASC, mtime ASC",
            "size_desc": "size_bytes DESC",
            "category": "COALESCE(NULLIF(TRIM(ai_category), ''), 'ZZZ') COLLATE NOCASE ASC, filename COLLATE NOCASE ASC",
        }
        order_sql = order_map.get(sort, order_map["name_asc"])

        with self._lock:
            total = int(
                self._conn.execute(f"SELECT COUNT(*) FROM photos {where_sql}", params).fetchone()[0]
            )
            rows = self._conn.execute(
                f"SELECT * FROM photos {where_sql} ORDER BY {order_sql} LIMIT ? OFFSET ?",
                params + [limit, offset],
            ).fetchall()
            return [_safe_photo_summary(r) for r in rows], total

    # ---------- Duplicate counts summary ----------

    def get_duplicate_sha256_set(self, folder_id: int | None = None) -> set[str]:
        with self._lock:
            if folder_id is not None:
                rows = self._conn.execute(
                    """
                    SELECT sha256 FROM photos
                    WHERE folder_id = ? AND sha256 IS NOT NULL
                    GROUP BY sha256 HAVING COUNT(*) > 1
                    """,
                    (folder_id,),
                ).fetchall()
            else:
                rows = self._conn.execute(
                    """
                    SELECT sha256 FROM photos
                    WHERE sha256 IS NOT NULL
                    GROUP BY sha256 HAVING COUNT(*) > 1
                    """
                ).fetchall()
            return {r["sha256"] for r in rows}

    # ---------- Batch Operations & Undo ----------

    def record_batch(
        self,
        op_type: str,
        items: list[dict[str, Any]],
        created_dirs: list[str] | None = None,
    ) -> int:
        succeeded = sum(1 for i in items if i.get("status") == "ok")
        failed = len(items) - succeeded
        with self._lock:
            cur = self._conn.cursor()
            cur.execute(
                """
                INSERT INTO batch_operations (op_type, created_at, total_items, succeeded_items, failed_items, created_dirs, undone)
                VALUES (?, ?, ?, ?, ?, ?, 0)
                """,
                (
                    op_type,
                    _utc_now(),
                    len(items),
                    succeeded,
                    failed,
                    json.dumps(created_dirs or [], ensure_ascii=False),
                ),
            )
            batch_id = int(cur.lastrowid)
            cur.executemany(
                """
                INSERT INTO batch_items (batch_id, photo_id, old_path, new_path, status, error)
                VALUES (?, ?, ?, ?, ?, ?)
                """,
                [
                    (
                        batch_id,
                        i.get("photo_id"),
                        i.get("old_path", ""),
                        i.get("new_path"),
                        i.get("status", "error"),
                        i.get("error"),
                    )
                    for i in items
                ],
            )
            self._conn.commit()
            return batch_id

    def list_batches(self, limit: int = 30) -> list[dict[str, Any]]:
        with self._lock:
            rows = self._conn.execute(
                "SELECT * FROM batch_operations ORDER BY id DESC LIMIT ?", (limit,)
            ).fetchall()
            out: list[dict[str, Any]] = []
            for r in rows:
                d = dict(r)
                try:
                    d["created_dirs"] = json.loads(d.get("created_dirs") or "[]")
                except json.JSONDecodeError:
                    d["created_dirs"] = []
                d["undone"] = bool(d.get("undone"))
                out.append(d)
            return out

    def get_batch_with_items(self, batch_id: int) -> dict[str, Any] | None:
        with self._lock:
            row = self._conn.execute(
                "SELECT * FROM batch_operations WHERE id = ?", (batch_id,)
            ).fetchone()
            if row is None:
                return None
            d = dict(row)
            try:
                d["created_dirs"] = json.loads(d.get("created_dirs") or "[]")
            except json.JSONDecodeError:
                d["created_dirs"] = []
            d["undone"] = bool(d.get("undone"))
            items = self._conn.execute(
                "SELECT * FROM batch_items WHERE batch_id = ? ORDER BY id ASC", (batch_id,)
            ).fetchall()
            d["items"] = [dict(i) for i in items]
            return d

    def mark_batch_undone(self, batch_id: int) -> None:
        with self._lock:
            self._conn.execute(
                "UPDATE batch_operations SET undone = 1 WHERE id = ?", (batch_id,)
            )
            self._conn.commit()

    # ---------- Benchmark Runs ----------

    def save_benchmark_run(
        self,
        folder_path: str,
        sample_size: int,
        arch_a: dict[str, Any],
        arch_b: dict[str, Any],
        hardware: dict[str, Any],
        recommendation: str,
    ) -> int:
        with self._lock:
            cur = self._conn.cursor()
            cur.execute(
                """
                INSERT INTO benchmark_runs (
                    created_at, folder_path, sample_size,
                    arch_a_json, arch_b_json, hardware_json, recommendation
                ) VALUES (?, ?, ?, ?, ?, ?, ?)
                """,
                (
                    _utc_now(),
                    folder_path,
                    sample_size,
                    json.dumps(arch_a, ensure_ascii=False),
                    json.dumps(arch_b, ensure_ascii=False),
                    json.dumps(hardware, ensure_ascii=False),
                    recommendation,
                ),
            )
            self._conn.commit()
            return int(cur.lastrowid)

    def list_benchmark_runs(self, limit: int = 20) -> list[dict[str, Any]]:
        with self._lock:
            rows = self._conn.execute(
                "SELECT * FROM benchmark_runs ORDER BY id DESC LIMIT ?", (limit,)
            ).fetchall()
            out: list[dict[str, Any]] = []
            for r in rows:
                d = dict(r)
                d["arch_a"] = json.loads(d.pop("arch_a_json"))
                d["arch_b"] = json.loads(d.pop("arch_b_json"))
                d["hardware"] = json.loads(d.pop("hardware_json"))
                out.append(d)
            return out
