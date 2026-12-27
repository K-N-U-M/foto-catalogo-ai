"""Photo listing, search, thumbnail/file serving, duplicates, and similarity routes."""

from __future__ import annotations

from pathlib import Path
from typing import Any

from fastapi import APIRouter, HTTPException, Query
from fastapi.responses import FileResponse

from backend.config import load_settings
from backend.state import get_engine, repo

router = APIRouter(prefix="/api/photos", tags=["photos"])


@router.get("")
def list_photos(
    folder_id: int | None = Query(default=None),
    category: str | None = Query(default=None),
    search: str | None = Query(default=None),
    only_unanalyzed: bool = Query(default=False),
    sort: str = Query(default="name_asc"),
    architecture: str | None = Query(default=None),
    limit: int = Query(default=120, ge=1, le=500),
    offset: int = Query(default=0, ge=0),
) -> dict[str, Any]:
    settings = load_settings()
    engine = get_engine(architecture)
    dup_hashes = repo.get_duplicate_sha256_set(folder_id=folder_id)

    search_scores: dict[int, float] = {}
    restrict_ids: list[int] | None = None
    if search and search.strip():
        hits = engine.search_photos(
            search.strip(), folder_id=folder_id, repo=repo, top_k=500
        )
        search_scores = dict(hits)
        restrict_ids = [pid for pid, _ in hits]
        if not restrict_ids:
            return {
                "items": [],
                "total": 0,
                "engine": engine.arch_id,
                "active_architecture": settings.get("active_architecture"),
            }

    if sort == "relevance" and search_scores:
        # Fetch matching rows without losing semantic ranking order
        ordered_ids = [pid for pid in restrict_ids or []]
        slice_all, _ = repo.query_photos(
            folder_id=folder_id,
            category=category,
            only_unanalyzed=only_unanalyzed,
            sort="name_asc",
            limit=max(len(ordered_ids), 1),
            offset=0,
            restrict_ids=ordered_ids,
        )
        row_map = {int(r["id"]): r for r in slice_all}
        ordered_rows = [row_map[pid] for pid in ordered_ids if pid in row_map]
        total = len(ordered_rows)
        items = ordered_rows[offset : offset + limit]
    else:
        items, total = repo.query_photos(
            folder_id=folder_id,
            category=category,
            only_unanalyzed=only_unanalyzed,
            sort="name_asc" if sort == "relevance" else sort,
            limit=limit,
            offset=offset,
            restrict_ids=restrict_ids,
        )

    for item in items:
        item["is_exact_duplicate"] = bool(item.get("sha256") and item["sha256"] in dup_hashes)
        if int(item["id"]) in search_scores:
            item["search_score"] = search_scores[int(item["id"])]

    return {
        "items": items,
        "total": total,
        "engine": engine.arch_id,
        "active_architecture": settings.get("active_architecture"),
    }


@router.get("/categories")
def photo_categories(folder_id: int | None = Query(default=None)) -> list[dict[str, Any]]:
    return repo.get_categories(folder_id=folder_id)


@router.get("/duplicates")
def get_duplicates(
    folder_id: int = Query(...),
    hamming_threshold: int | None = Query(default=None, ge=0, le=16),
    architecture: str | None = Query(default=None),
) -> dict[str, Any]:
    thresh = (
        hamming_threshold
        if hamming_threshold is not None
        else int(load_settings().get("duplicate_hamming_threshold", 6))
    )
    engine = get_engine(architecture)
    photos = repo.get_folder_photos(folder_id, include_vectors=True)
    res = engine.find_duplicates(photos, hamming_threshold=thresh)
    res["engine"] = engine.arch_id
    res["hamming_threshold"] = thresh
    return res


@router.get("/similar-clusters")
def get_similar_clusters(
    folder_id: int = Query(...),
    threshold: float | None = Query(default=None, ge=0.35, le=0.99),
    architecture: str | None = Query(default=None),
) -> dict[str, Any]:
    min_score = (
        threshold
        if threshold is not None
        else float(load_settings().get("similarity_threshold", 0.82))
    )
    engine = get_engine(architecture)
    photos = repo.get_folder_photos(folder_id, include_vectors=True)
    clusters = engine.cluster_similar(photos, min_score=min_score)
    embedded_count = sum(1 for p in photos if p.get("clip_vec") is not None)
    return {
        "engine": engine.arch_id,
        "threshold": min_score,
        "cluster_count": len(clusters),
        "embedded_count": embedded_count,
        "total_photos": len(photos),
        "clusters": clusters,
    }


@router.get("/{photo_id}")
def get_photo_detail(photo_id: int) -> dict[str, Any]:
    photo = repo.get_photo(photo_id, include_vectors=False)
    if not photo:
        raise HTTPException(status_code=404, detail="Foto no encontrada.")
    return photo


@router.get("/{photo_id}/thumb")
def get_photo_thumb(photo_id: int) -> FileResponse:
    photo = repo.get_photo(photo_id, include_vectors=False)
    if not photo:
        raise HTTPException(status_code=404, detail="Foto no encontrada.")
    thumb = photo.get("thumb_path")
    if thumb and Path(thumb).exists():
        return FileResponse(
            thumb,
            media_type="image/jpeg",
            headers={"Cache-Control": "public, max-age=86400"},
        )
    orig = Path(photo["path"])
    if orig.exists():
        return FileResponse(str(orig))
    raise HTTPException(status_code=404, detail="Miniatura no disponible.")


@router.get("/{photo_id}/file")
def get_photo_file(photo_id: int) -> FileResponse:
    photo = repo.get_photo(photo_id, include_vectors=False)
    if not photo:
        raise HTTPException(status_code=404, detail="Foto no encontrada.")
    orig = Path(photo["path"])
    if not orig.exists():
        raise HTTPException(status_code=404, detail="Archivo no encontrado en disco.")
    return FileResponse(str(orig))


@router.get("/{photo_id}/similar")
def get_similar_to_photo(
    photo_id: int,
    top_k: int = Query(default=30, ge=1, le=200),
    threshold: float = Query(default=0.60, ge=0.2, le=0.99),
    architecture: str | None = Query(default=None),
) -> dict[str, Any]:
    target = repo.get_photo(photo_id, include_vectors=True)
    if not target:
        raise HTTPException(status_code=404, detail="Foto no encontrada.")
    all_photos = repo.get_folder_photos(int(target["folder_id"]), include_vectors=True)
    engine = get_engine(architecture)
    items = engine.find_similar_to(target, all_photos, top_k=top_k, min_score=threshold)
    return {
        "target_id": photo_id,
        "engine": engine.arch_id,
        "items": items,
    }
