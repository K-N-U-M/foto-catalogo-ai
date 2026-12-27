"""Windows-safe file rename, move, AI subfolder organization, undo, and Recycle Bin delete."""

from __future__ import annotations

import re
import shutil
import unicodedata
from datetime import datetime
from pathlib import Path
from typing import Any

from send2trash import send2trash

from backend.db.repository import PhotoRepository

_INVALID_WIN_CHARS = re.compile(r'[<>:"/\\|?*\x00-\x1f]')
_WHITESPACE_RE = re.compile(r"\s+")
_WINDOWS_RESERVED = {
    "CON",
    "PRN",
    "AUX",
    "NUL",
    *(f"COM{i}" for i in range(1, 10)),
    *(f"LPT{i}" for i in range(1, 10)),
}


def slugify_text(text: str, max_len: int = 80) -> str:
    norm = unicodedata.normalize("NFKD", text or "")
    ascii_str = norm.encode("ascii", "ignore").decode("ascii")
    cleaned = re.sub(r"[^a-zA-Z0-9]+", "-", ascii_str).strip("-").lower()
    return cleaned[:max_len].strip("-") or "foto"


def sanitize_windows_name(name: str, max_len: int = 120, fallback: str = "archivo") -> str:
    cleaned = _INVALID_WIN_CHARS.sub("_", (name or "").strip())
    cleaned = _WHITESPACE_RE.sub(" ", cleaned).strip(" .")
    if not cleaned:
        cleaned = fallback
    if cleaned.upper() in _WINDOWS_RESERVED:
        cleaned = f"_{cleaned}"
    if len(cleaned) > max_len:
        cleaned = cleaned[:max_len].rstrip(" .")
    return cleaned or fallback


def _extract_date_parts(photo: dict[str, Any]) -> tuple[str, str]:
    exif = photo.get("exif_date") or ""
    if len(exif) >= 10 and exif[4] == "-" and exif[7] == "-":
        return exif[:10], exif[:4]
    mtime = float(photo.get("mtime") or 0.0)
    if mtime > 0:
        dt = datetime.fromtimestamp(mtime)
        return dt.strftime("%Y-%m-%d"), dt.strftime("%Y")
    return "sin-fecha", "Sin-año"


def _resolve_unique_path(desired: Path, reserved_lower: set[str], source_path: Path | None = None) -> tuple[Path, bool]:
    """Ensure target path does not collide with existing files or batch siblings (case-insensitive)."""
    source_norm = str(source_path).lower() if source_path else ""
    candidate = desired
    counter = 1
    had_collision = False
    while True:
        cand_lower = str(candidate).lower()
        exists_on_disk = candidate.exists() and cand_lower != source_norm
        taken_in_batch = cand_lower in reserved_lower
        if not exists_on_disk and not taken_in_batch:
            reserved_lower.add(cand_lower)
            return candidate, had_collision
        had_collision = True
        stem = desired.stem
        # Respect Windows stem length budget
        suffix_str = f"_{counter}"
        max_stem = max(1, 120 - len(suffix_str))
        candidate = desired.with_name(f"{stem[:max_stem]}{suffix_str}{desired.suffix}")
        counter += 1


class _SafeFormatDict(dict):
    def __missing__(self, key: str) -> str:
        return ""


def _render_stem(
    photo: dict[str, Any],
    pattern: str,
    prefix: str,
    suffix: str,
    find_text: str,
    replace_text: str,
    slugify: bool,
    index: int,
) -> str:
    old_path = Path(photo["path"])
    old_stem = old_path.stem
    date_str, year_str = _extract_date_parts(photo)
    category = (photo.get("ai_category") or "Sin-categoria").strip()
    slug = (photo.get("ai_slug") or "").strip() or slugify_text(
        photo.get("ai_title") or old_stem
    )
    title = (photo.get("ai_title") or old_stem).strip()

    ctx = _SafeFormatDict(
        name=old_stem,
        category=category,
        slug=slug,
        title=title,
        date=date_str,
        year=year_str,
        index=index,
    )
    tpl = (pattern or "{name}").strip() or "{name}"
    try:
        rendered = tpl.format_map(ctx)
    except Exception:
        rendered = old_stem

    if find_text:
        rendered = rendered.replace(find_text, replace_text or "")

    rendered = f"{prefix or ''}{rendered}{suffix or ''}"
    if slugify:
        rendered = slugify_text(rendered, max_len=110)
    return sanitize_windows_name(rendered, max_len=120, fallback=old_stem)


def preview_bulk_rename(
    photos: list[dict[str, Any]],
    pattern: str = "{name}",
    prefix: str = "",
    suffix: str = "",
    find_text: str = "",
    replace_text: str = "",
    slugify: bool = False,
    start_index: int = 1,
) -> list[dict[str, Any]]:
    reserved_lower: set[str] = set()
    results: list[dict[str, Any]] = []
    for offset, photo in enumerate(photos):
        old_path = Path(photo["path"])
        idx = start_index + offset
        new_stem = _render_stem(
            photo, pattern, prefix, suffix, find_text, replace_text, slugify, idx
        )
        desired = old_path.with_name(f"{new_stem}{old_path.suffix}")
        final_path, conflict = _resolve_unique_path(desired, reserved_lower, source_path=old_path)
        changed = str(final_path).lower() != str(old_path).lower() or final_path.name != old_path.name
        results.append(
            {
                "photo_id": int(photo["id"]),
                "old_path": str(old_path),
                "old_name": old_path.name,
                "new_path": str(final_path),
                "new_name": final_path.name,
                "conflict": conflict,
                "changed": changed,
            }
        )
    return results


def preview_bulk_move(photos: list[dict[str, Any]], target_dir: str) -> list[dict[str, Any]]:
    dest_root = Path(target_dir).expanduser()
    reserved_lower: set[str] = set()
    results: list[dict[str, Any]] = []
    for photo in photos:
        old_path = Path(photo["path"])
        desired = dest_root / old_path.name
        final_path, conflict = _resolve_unique_path(desired, reserved_lower, source_path=old_path)
        changed = str(final_path).lower() != str(old_path).lower()
        results.append(
            {
                "photo_id": int(photo["id"]),
                "old_path": str(old_path),
                "old_name": old_path.name,
                "new_path": str(final_path),
                "new_name": final_path.name,
                "conflict": conflict,
                "changed": changed,
                "will_create_dir": not dest_root.exists(),
            }
        )
    return results


def propose_subfolders(
    photos: list[dict[str, Any]],
    base_dir: str,
    strategy: str = "by_category",
    include_uncategorized: bool = True,
    rename_with_ai: bool = False,
    custom_folder_names: dict[str, str] | None = None,
) -> dict[str, Any]:
    base_path = Path(base_dir).expanduser()
    custom_map = custom_folder_names or {}
    reserved_lower: set[str] = set()

    folder_groups: dict[str, dict[str, Any]] = {}
    operations: list[dict[str, Any]] = []

    for idx, photo in enumerate(photos, start=1):
        raw_cat = (photo.get("ai_category") or "").strip()
        if not raw_cat:
            if not include_uncategorized:
                continue
            raw_cat = "Sin clasificar"

        safe_cat = sanitize_windows_name(raw_cat, max_len=60, fallback="Sin clasificar")
        _, year_str = _extract_date_parts(photo)
        safe_year = sanitize_windows_name(year_str, max_len=16, fallback="Sin-año")

        if strategy == "by_year_category":
            default_rel = f"{safe_year}/{safe_cat}"
        elif strategy == "by_category_year":
            default_rel = f"{safe_cat}/{safe_year}"
        else:
            default_rel = safe_cat

        folder_key = default_rel
        override_name = (custom_map.get(folder_key) or "").strip()
        if override_name:
            parts = [
                sanitize_windows_name(part, max_len=60, fallback="Carpeta")
                for part in re.split(r"[\\/]+", override_name)
                if part.strip()
            ]
            rel_parts = parts or [safe_cat]
        else:
            rel_parts = default_rel.split("/")

        target_dir = base_path.joinpath(*rel_parts)
        display_rel = "/".join(rel_parts)

        old_path = Path(photo["path"])
        if rename_with_ai and (photo.get("ai_slug") or photo.get("ai_title")):
            new_stem = _render_stem(
                photo,
                pattern="{date}_{slug}",
                prefix="",
                suffix="",
                find_text="",
                replace_text="",
                slugify=False,
                index=idx,
            )
            desired_name = f"{new_stem}{old_path.suffix}"
        else:
            desired_name = old_path.name

        desired_path = target_dir / desired_name
        final_path, conflict = _resolve_unique_path(desired_path, reserved_lower, source_path=old_path)

        if folder_key not in folder_groups:
            folder_groups[folder_key] = {
                "folder_key": folder_key,
                "folder_name": display_rel,
                "target_dir": str(target_dir),
                "will_create_dir": not target_dir.exists(),
                "photo_count": 0,
                "sample_ids": [],
            }
        grp = folder_groups[folder_key]
        grp["photo_count"] += 1
        if len(grp["sample_ids"]) < 4:
            grp["sample_ids"].append(int(photo["id"]))

        operations.append(
            {
                "photo_id": int(photo["id"]),
                "old_path": str(old_path),
                "old_name": old_path.name,
                "new_path": str(final_path),
                "new_name": final_path.name,
                "folder_key": folder_key,
                "folder_name": display_rel,
                "conflict": conflict,
                "will_create_dir": not target_dir.exists(),
                "changed": str(final_path).lower() != str(old_path).lower()
                or final_path.name != old_path.name,
            }
        )

    folders_list = sorted(folder_groups.values(), key=lambda x: (-x["photo_count"], x["folder_name"].lower()))
    return {
        "base_dir": str(base_path),
        "strategy": strategy,
        "folders": folders_list,
        "operations": operations,
        "total_photos": len(operations),
        "total_folders": len(folders_list),
    }


def _ensure_dir_tracked(target_dir: Path, created_dirs: list[str], seen_dirs: set[str]) -> None:
    missing: list[Path] = []
    cur = target_dir
    while not cur.exists():
        missing.append(cur)
        parent = cur.parent
        if parent == cur:
            break
        cur = parent
    for d in reversed(missing):
        d.mkdir(exist_ok=True)
        d_str = str(d)
        if d_str not in seen_dirs:
            seen_dirs.add(d_str)
            created_dirs.append(d_str)


def execute_file_plan(
    repo: PhotoRepository,
    op_type: str,
    operations: list[dict[str, Any]],
) -> dict[str, Any]:
    created_dirs: list[str] = []
    seen_dirs: set[str] = set()
    results: list[dict[str, Any]] = []

    for op in operations:
        pid = int(op["photo_id"])
        old_path = Path(op["old_path"])
        new_path = Path(op["new_path"])

        if str(old_path) == str(new_path):
            continue
        if not old_path.exists():
            results.append(
                {
                    "photo_id": pid,
                    "old_path": str(old_path),
                    "new_path": str(new_path),
                    "status": "error",
                    "error": "El archivo de origen no existe.",
                }
            )
            continue

        try:
            _ensure_dir_tracked(new_path.parent, created_dirs, seen_dirs)
            # Handle case-only rename on Windows cleanly via temporary hop
            if str(old_path).lower() == str(new_path).lower() and old_path.name != new_path.name:
                tmp_path = old_path.with_name(f".__tmp_rename_{pid}_{new_path.name}")
                shutil.move(str(old_path), str(tmp_path))
                shutil.move(str(tmp_path), str(new_path))
            else:
                shutil.move(str(old_path), str(new_path))

            repo.update_photo_path(pid, str(new_path))
            results.append(
                {
                    "photo_id": pid,
                    "old_path": str(old_path),
                    "new_path": str(new_path),
                    "status": "ok",
                    "error": None,
                }
            )
        except PermissionError:
            results.append(
                {
                    "photo_id": pid,
                    "old_path": str(old_path),
                    "new_path": str(new_path),
                    "status": "error",
                    "error": "Archivo bloqueado o sin permisos (¿abierto en otro programa?).",
                }
            )
        except OSError as exc:
            results.append(
                {
                    "photo_id": pid,
                    "old_path": str(old_path),
                    "new_path": str(new_path),
                    "status": "error",
                    "error": str(exc),
                }
            )

    batch_id = repo.record_batch(op_type, results, created_dirs=created_dirs) if results else None
    succeeded = sum(1 for r in results if r["status"] == "ok")
    failed = len(results) - succeeded
    return {
        "batch_id": batch_id,
        "op_type": op_type,
        "total": len(results),
        "succeeded": succeeded,
        "failed": failed,
        "created_dirs": created_dirs,
        "results": results,
    }


def undo_batch(repo: PhotoRepository, batch_id: int) -> dict[str, Any]:
    batch = repo.get_batch_with_items(batch_id)
    if not batch:
        raise ValueError("Lote no encontrado.")
    if batch["undone"]:
        raise ValueError("Este lote ya fue deshecho anteriormente.")
    if batch["op_type"] == "delete":
        raise ValueError(
            "Los archivos borrados se enviaron a la Papelera de reciclaje de Windows; restaúralos directamente desde allí."
        )

    restored = 0
    failed = 0
    errors: list[str] = []

    for item in reversed(batch["items"]):
        if item["status"] != "ok" or not item.get("new_path"):
            continue
        cur_path = Path(item["new_path"])
        orig_path = Path(item["old_path"])
        if not cur_path.exists():
            failed += 1
            errors.append(f"No existe: {cur_path.name}")
            continue
        try:
            orig_path.parent.mkdir(parents=True, exist_ok=True)
            if str(cur_path).lower() == str(orig_path).lower() and cur_path.name != orig_path.name:
                tmp_path = cur_path.with_name(f".__tmp_undo_{cur_path.name}")
                shutil.move(str(cur_path), str(tmp_path))
                shutil.move(str(tmp_path), str(orig_path))
            else:
                shutil.move(str(cur_path), str(orig_path))
            if item.get("photo_id"):
                repo.update_photo_path(int(item["photo_id"]), str(orig_path))
            restored += 1
        except OSError as exc:
            failed += 1
            errors.append(f"{cur_path.name}: {exc}")

    # Prune empty directories created by this batch (deepest first)
    removed_dirs: list[str] = []
    for d_str in sorted(batch.get("created_dirs") or [], key=len, reverse=True):
        d = Path(d_str)
        try:
            if d.exists() and d.is_dir() and not any(d.iterdir()):
                d.rmdir()
                removed_dirs.append(d_str)
        except OSError:
            pass

    if restored > 0 or failed == 0:
        repo.mark_batch_undone(batch_id)

    return {
        "batch_id": batch_id,
        "restored": restored,
        "failed": failed,
        "removed_dirs": removed_dirs,
        "errors": errors[:10],
    }


def delete_photos_to_trash(
    repo: PhotoRepository, photos: list[dict[str, Any]]
) -> dict[str, Any]:
    results: list[dict[str, Any]] = []
    deleted_ids: list[int] = []

    for photo in photos:
        pid = int(photo["id"])
        p = Path(photo["path"])
        try:
            if p.exists():
                send2trash(str(p))
            deleted_ids.append(pid)
            results.append(
                {
                    "photo_id": pid,
                    "old_path": str(p),
                    "new_path": None,
                    "status": "ok",
                    "error": None,
                }
            )
        except Exception as exc:
            results.append(
                {
                    "photo_id": pid,
                    "old_path": str(p),
                    "new_path": None,
                    "status": "error",
                    "error": str(exc),
                }
            )

    if deleted_ids:
        repo.delete_photos_records(deleted_ids)

    batch_id = repo.record_batch("delete", results) if results else None
    return {
        "batch_id": batch_id,
        "deleted": len(deleted_ids),
        "failed": len(results) - len(deleted_ids),
        "results": results,
    }
