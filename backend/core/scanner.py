"""Incremental directory scanner with EXIF parsing and thumbnail caching."""

from __future__ import annotations

import hashlib
import os
from collections.abc import Callable
from pathlib import Path
from typing import Any

from PIL import Image, ImageOps

from backend.config import THUMBS_DIR, ensure_data_dirs
from backend.core.hashing import (
    compute_color_vector,
    compute_dhash,
    compute_phash,
    compute_sha256,
)
from backend.db.repository import PhotoRepository

SUPPORTED_EXTENSIONS = {".jpg", ".jpeg", ".png", ".webp", ".bmp", ".gif", ".tif", ".tiff"}
EXIF_DATE_TAG = 36867  # DateTimeOriginal
EXIF_DATETIME_TAG = 306  # DateTime


def _extract_exif_date(img: Image.Image) -> str | None:
    try:
        exif = img.getexif()
        if not exif:
            return None
        raw = exif.get(EXIF_DATE_TAG) or exif.get(EXIF_DATETIME_TAG)
        if not raw and hasattr(exif, "get_ifd"):
            try:
                exif_ifd = exif.get_ifd(0x8769)
                raw = exif_ifd.get(EXIF_DATE_TAG)
            except Exception:
                pass
        if isinstance(raw, bytes):
            raw = raw.decode("utf-8", errors="ignore")
        if not raw:
            return None
        text = str(raw).strip()
        # Normalize "YYYY:MM:DD HH:MM:SS" -> "YYYY-MM-DD HH:MM:SS"
        if len(text) >= 10 and text[4] == ":" and text[7] == ":":
            text = f"{text[:4]}-{text[5:7]}-{text[8:]}"
        return text
    except Exception:
        return None


def _thumb_filename(sha256: str, full_path: str) -> str:
    path_hash = hashlib.md5(full_path.encode("utf-8", errors="ignore")).hexdigest()[:8]
    return f"{sha256[:16]}_{path_hash}.jpg"


def _create_thumbnail(img: Image.Image, dest: Path, max_size: int = 320) -> None:
    thumb = img.copy()
    if thumb.mode in ("RGBA", "LA", "P"):
        bg = Image.new("RGB", thumb.size, (23, 26, 35))
        converted = thumb.convert("RGBA")
        bg.paste(converted, mask=converted.split()[-1])
        thumb = bg
    elif thumb.mode != "RGB":
        thumb = thumb.convert("RGB")
    thumb.thumbnail((max_size, max_size), Image.Resampling.LANCZOS)
    thumb.save(dest, format="JPEG", quality=80, optimize=True)


def list_image_files(root: Path, recursive: bool = True) -> list[Path]:
    found: list[Path] = []
    if recursive:
        for dirpath, dirnames, filenames in os.walk(root):
            # Skip hidden/system directories gently
            dirnames[:] = [
                d for d in sorted(dirnames) if not d.startswith(".") and d != "$RECYCLE.BIN"
            ]
            for name in sorted(filenames):
                ext = os.path.splitext(name)[1].lower()
                if ext in SUPPORTED_EXTENSIONS:
                    found.append(Path(dirpath) / name)
    else:
        for entry in sorted(root.iterdir()):
            if entry.is_file() and entry.suffix.lower() in SUPPORTED_EXTENSIONS:
                found.append(entry)
    return found


def scan_folder(
    repo: PhotoRepository,
    folder_path: str,
    recursive: bool = True,
    progress_cb: Callable[[int, int, str, dict[str, Any]], None] | None = None,
    cancel_check: Callable[[], bool] | None = None,
    pause_wait: Callable[[], None] | None = None,
) -> dict[str, Any]:
    ensure_data_dirs()
    root = Path(folder_path).resolve()
    if not root.exists() or not root.is_dir():
        raise FileNotFoundError(f"La carpeta no existe o no es accesible: {folder_path}")

    folder = repo.upsert_folder(str(root), recursive=recursive)
    folder_id = int(folder["id"])
    existing_map = repo.get_existing_photos_map(folder_id)

    files = list_image_files(root, recursive=recursive)
    total = len(files)
    valid_paths: set[str] = set()
    stats = {
        "folder_id": folder_id,
        "total_files": total,
        "added_or_updated": 0,
        "skipped_unchanged": 0,
        "removed_missing": 0,
        "errors": 0,
    }

    for idx, fpath in enumerate(files, start=1):
        if cancel_check and cancel_check():
            break
        if pause_wait:
            pause_wait()

        full_str = str(fpath)
        valid_paths.add(full_str)

        try:
            st = fpath.stat()
            prev = existing_map.get(full_str)
            if (
                prev
                and int(prev.get("size_bytes") or 0) == int(st.st_size)
                and abs(float(prev.get("mtime") or 0.0) - float(st.st_mtime)) < 0.01
                and prev.get("thumb_path")
                and Path(prev["thumb_path"]).exists()
            ):
                stats["skipped_unchanged"] += 1
                if progress_cb:
                    progress_cb(idx, total, fpath.name, dict(stats))
                continue

            sha = compute_sha256(fpath)
            thumb_dest = THUMBS_DIR / _thumb_filename(sha, full_str)

            with Image.open(fpath) as raw_img:
                exif_date = _extract_exif_date(raw_img)
                img = ImageOps.exif_transpose(raw_img)
                width, height = img.size
                dhash = compute_dhash(img)
                phash = compute_phash(img)
                color_vec = compute_color_vector(img)
                _create_thumbnail(img, thumb_dest)

            repo.upsert_photo(
                {
                    "folder_id": folder_id,
                    "path": full_str,
                    "filename": fpath.name,
                    "extension": fpath.suffix.lower(),
                    "dir_path": str(fpath.parent),
                    "size_bytes": int(st.st_size),
                    "mtime": float(st.st_mtime),
                    "width": int(width),
                    "height": int(height),
                    "exif_date": exif_date,
                    "sha256": sha,
                    "dhash": dhash,
                    "phash": phash,
                    "color_vec": color_vec.tobytes(),
                    "thumb_path": str(thumb_dest),
                }
            )
            stats["added_or_updated"] += 1
        except Exception:
            stats["errors"] += 1

        if progress_cb:
            progress_cb(idx, total, fpath.name, dict(stats))

    if not (cancel_check and cancel_check()):
        stats["removed_missing"] = repo.remove_missing_photos(folder_id, valid_paths)

    repo.update_folder_scan_stats(folder_id)
    return stats
