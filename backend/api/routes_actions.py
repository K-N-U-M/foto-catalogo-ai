"""Safe disk action routes: rename, move, AI subfolder organization, delete, history, undo."""

from __future__ import annotations

from typing import Any

from fastapi import APIRouter, HTTPException, Query

from backend.core.file_ops import (
    delete_photos_to_trash,
    execute_file_plan,
    preview_bulk_move,
    preview_bulk_rename,
    propose_subfolders,
    undo_batch,
)
from backend.models import (
    DeletePhotosRequest,
    ExecutePlanRequest,
    MovePreviewRequest,
    OrganizeProposeRequest,
    RenamePreviewRequest,
)
from backend.state import repo

router = APIRouter(prefix="/api/actions", tags=["actions"])


@router.post("/rename/preview")
def rename_preview(body: RenamePreviewRequest) -> dict[str, Any]:
    photos = repo.get_photos_by_ids(body.photo_ids, include_vectors=False)
    if not photos:
        raise HTTPException(status_code=400, detail="No hay fotos seleccionadas válidas.")
    items = preview_bulk_rename(
        photos=photos,
        pattern=body.pattern,
        prefix=body.prefix,
        suffix=body.suffix,
        find_text=body.find_text,
        replace_text=body.replace_text,
        slugify=body.slugify,
        start_index=body.start_index,
    )
    return {
        "items": items,
        "total": len(items),
        "changed_count": sum(1 for i in items if i["changed"]),
        "conflict_count": sum(1 for i in items if i["conflict"]),
    }


@router.post("/rename/execute")
def rename_execute(body: ExecutePlanRequest) -> dict[str, Any]:
    ops = [op.model_dump() for op in body.operations]
    return execute_file_plan(repo, op_type="rename", operations=ops)


@router.post("/move/preview")
def move_preview(body: MovePreviewRequest) -> dict[str, Any]:
    photos = repo.get_photos_by_ids(body.photo_ids, include_vectors=False)
    if not photos:
        raise HTTPException(status_code=400, detail="No hay fotos seleccionadas válidas.")
    items = preview_bulk_move(photos=photos, target_dir=body.target_dir)
    return {
        "items": items,
        "total": len(items),
        "changed_count": sum(1 for i in items if i["changed"]),
        "conflict_count": sum(1 for i in items if i["conflict"]),
    }


@router.post("/move/execute")
def move_execute(body: ExecutePlanRequest) -> dict[str, Any]:
    ops = [op.model_dump() for op in body.operations]
    return execute_file_plan(repo, op_type="move", operations=ops)


@router.post("/organize/propose")
def organize_propose(body: OrganizeProposeRequest) -> dict[str, Any]:
    if body.photo_ids:
        photos = repo.get_photos_by_ids(body.photo_ids, include_vectors=False)
    elif body.folder_id is not None:
        photos = repo.get_folder_photos(body.folder_id, include_vectors=False)
    else:
        raise HTTPException(
            status_code=400, detail="Indica una carpeta o una selección de fotos."
        )
    if not photos:
        raise HTTPException(status_code=400, detail="No hay fotos para organizar.")
    return propose_subfolders(
        photos=photos,
        base_dir=body.base_dir,
        strategy=body.strategy,
        include_uncategorized=body.include_uncategorized,
        rename_with_ai=body.rename_with_ai,
        custom_folder_names=body.custom_folder_names,
    )


@router.post("/organize/execute")
def organize_execute(body: ExecutePlanRequest) -> dict[str, Any]:
    ops = [op.model_dump() for op in body.operations]
    return execute_file_plan(repo, op_type="organize", operations=ops)


@router.post("/delete")
def delete_photos(body: DeletePhotosRequest) -> dict[str, Any]:
    photos = repo.get_photos_by_ids(body.photo_ids, include_vectors=False)
    if not photos:
        raise HTTPException(status_code=400, detail="No hay fotos seleccionadas válidas.")
    return delete_photos_to_trash(repo, photos)


@router.get("/history")
def action_history(limit: int = Query(default=30, ge=1, le=100)) -> list[dict[str, Any]]:
    return repo.list_batches(limit=limit)


@router.post("/undo/{batch_id}")
def undo_action(batch_id: int) -> dict[str, Any]:
    try:
        return undo_batch(repo, batch_id)
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc
