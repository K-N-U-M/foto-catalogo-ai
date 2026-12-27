"""Folder browser, incremental scan, AI analysis jobs, and job lifecycle routes."""

from __future__ import annotations

import asyncio
import os
import string
from pathlib import Path
from typing import Any

from fastapi import APIRouter, HTTPException, Query

from backend.config import load_settings
from backend.core.scanner import scan_folder
from backend.engines.hybrid_engine import is_hybrid_installed
from backend.jobs.manager import JobRecord
from backend.models import FolderAnalyzeRequest, FolderScanRequest
from backend.providers.orchestrator import (
    AllProvidersRateLimitedError,
    NoProviderConfiguredError,
)
from backend.state import hybrid_engine, jobs, orchestrator, repo

router = APIRouter(prefix="/api", tags=["folders"])


def _list_windows_drives() -> list[dict[str, str]]:
    drives: list[dict[str, str]] = []
    for letter in string.ascii_uppercase:
        root = f"{letter}:\\"
        if os.path.exists(root):
            drives.append({"name": root, "path": root})
    return drives


@router.get("/folders")
def list_folders() -> list[dict[str, Any]]:
    return repo.list_folders()


@router.get("/folders/browse")
def browse_folders(path: str | None = Query(default=None)) -> dict[str, Any]:
    if not path:
        home = str(Path.home())
        if os.name == "nt":
            roots = _list_windows_drives()
            return {
                "current": "",
                "parent": None,
                "home": home,
                "directories": roots,
                "is_roots": True,
            }
        target = Path(home)
    else:
        target = Path(path).expanduser()

    if not target.exists() or not target.is_dir():
        raise HTTPException(status_code=400, detail=f"Ruta no accesible: {path}")

    resolved = target.resolve()
    parent_path: str | None
    if os.name == "nt" and resolved.parent == resolved:
        parent_path = ""
    elif resolved.parent == resolved:
        parent_path = None
    else:
        parent_path = str(resolved.parent)

    dirs: list[dict[str, str]] = []
    try:
        for entry in sorted(resolved.iterdir(), key=lambda e: e.name.lower()):
            if entry.is_dir() and not entry.name.startswith(".") and entry.name != "$RECYCLE.BIN":
                dirs.append({"name": entry.name, "path": str(entry)})
    except PermissionError:
        pass

    return {
        "current": str(resolved),
        "parent": parent_path,
        "home": str(Path.home()),
        "directories": dirs[:300],
        "is_roots": False,
    }


@router.post("/folders/scan")
def start_scan(body: FolderScanRequest) -> dict[str, Any]:
    target = Path(body.path).expanduser()
    if not target.exists() or not target.is_dir():
        raise HTTPException(status_code=400, detail="La carpeta indicada no existe o no se puede abrir.")

    def _worker(rec: JobRecord) -> dict[str, Any]:
        jobs.update(rec, message=f"Explorando {target.name}...")

        def _on_progress(cur: int, tot: int, name: str, stats: dict[str, Any]) -> None:
            jobs.update(
                rec,
                current=cur,
                total=tot,
                current_item=name,
                stats=stats,
                message=f"Escaneando {cur}/{tot}: {name}",
            )

        res = scan_folder(
            repo=repo,
            folder_path=str(target),
            recursive=body.recursive,
            progress_cb=_on_progress,
            cancel_check=rec.cancel_event.is_set,
            pause_wait=lambda: jobs.wait_if_paused(rec),
        )
        jobs.update(
            rec,
            stats=res,
            message=(
                f"Escaneo listo: {res['added_or_updated']} nuevas/actualizadas, "
                f"{res['skipped_unchanged']} sin cambios, {res['removed_missing']} eliminadas del índice."
            ),
        )
        return res

    return jobs.start_job("scan", f"Escaneo: {target.name}", _worker)


@router.post("/folders/analyze")
def start_analyze(body: FolderAnalyzeRequest) -> dict[str, Any]:
    folder = repo.get_folder(body.folder_id)
    if not folder:
        raise HTTPException(status_code=404, detail="Carpeta no encontrada.")

    settings = load_settings()
    active_arch = settings.get("active_architecture", "lightweight")
    skip_dup_ai = bool(settings.get("skip_duplicate_ai_calls", True))
    mode = body.mode

    if mode in ("embeddings_only", "zero_shot_local") and not is_hybrid_installed():
        raise HTTPException(
            status_code=400,
            detail="El motor Híbrido (ONNX CLIP) no está instalado. Usa instalar_windows.bat opción [2] o [3].",
        )
    if mode == "api_only" and not orchestrator.has_configured_provider():
        raise HTTPException(
            status_code=400,
            detail="No hay ninguna API gratuita activa con clave. Ve a 'Configuración y APIs'.",
        )

    def _worker(rec: JobRecord) -> dict[str, Any]:
        photos = repo.get_folder_photos(body.folder_id, include_vectors=True)
        if body.limit and body.limit > 0:
            photos = photos[: body.limit]

        summary: dict[str, Any] = {
            "embeddings_indexed": 0,
            "ai_analyzed": 0,
            "ai_reused_duplicates": 0,
            "ai_errors": 0,
            "zero_shot_classified": 0,
        }

        # Step 1: Local CLIP embeddings (Hybrid mode)
        if mode in ("both", "embeddings_only") and active_arch == "hybrid" and is_hybrid_installed():
            jobs.update(rec, message="Calculando embeddings visuales CLIP en local...")

            def _emb_cb(cur: int, tot: int, name: str) -> None:
                jobs.update(
                    rec,
                    current=cur,
                    total=tot,
                    current_item=name,
                    stats=summary,
                    message=f"Vectores locales ({hybrid_engine.active_provider_name()}): {cur}/{tot}",
                )

            emb_res = hybrid_engine.index_embeddings(
                photos,
                repo,
                progress_cb=_emb_cb,
                cancel_check=rec.cancel_event.is_set,
                pause_wait=lambda: jobs.wait_if_paused(rec),
            )
            summary["embeddings_indexed"] = emb_res.get("indexed", 0)
            summary["embedding_provider"] = emb_res.get("provider", "")
            if rec.cancel_event.is_set():
                return summary

        # Step 2: Optional Zero-shot local categorization (no cloud quota used)
        if mode == "zero_shot_local":
            jobs.update(rec, message="Clasificando fotos en local con CLIP (sin consumir API)...")

            def _zs_cb(cur: int, tot: int, name: str) -> None:
                jobs.update(
                    rec,
                    current=cur,
                    total=tot,
                    current_item=name,
                    stats=summary,
                    message=f"Clasificación local: {cur}/{tot} ({name})",
                )

            zs_res = hybrid_engine.classify_locally_zero_shot(
                photos,
                repo,
                force=body.force_reanalyze,
                progress_cb=_zs_cb,
                cancel_check=rec.cancel_event.is_set,
            )
            summary["zero_shot_classified"] = zs_res.get("classified", 0)
            jobs.update(
                rec,
                stats=summary,
                message=f"Clasificación local terminada: {summary['zero_shot_classified']} fotos etiquetadas sin usar API.",
            )
            return summary

        # Step 3: Free Cloud / Ollama API Vision cataloging
        if mode in ("both", "api_only"):
            if not orchestrator.has_configured_provider():
                if mode == "both" and active_arch == "hybrid" and is_hybrid_installed():
                    jobs.update(
                        rec,
                        stats=summary,
                        message=(
                            f"Vectores locales listos ({summary['embeddings_indexed']} nuevos). "
                            "No hay APIs configuradas para descripciones largas; puedes usar búsqueda visual o añadir una clave en Configuración."
                        ),
                    )
                    return summary
                raise NoProviderConfiguredError(
                    "No hay ninguna API gratuita configurada ni Ollama activo."
                )

            targets = [
                p
                for p in photos
                if body.force_reanalyze or not p.get("ai_analyzed_at")
            ]
            # Deduplicate exact SHA-256 within the batch so we never waste quota twice
            seen_sha: set[str] = set()
            unique_targets: list[dict[str, Any]] = []
            for p in targets:
                sha = p.get("sha256") or ""
                if skip_dup_ai and sha and sha in seen_sha:
                    continue
                if sha:
                    seen_sha.add(sha)
                unique_targets.append(p)

            total_t = len(unique_targets)
            if total_t == 0:
                jobs.update(
                    rec,
                    stats=summary,
                    message="Todas las fotos de esta carpeta ya estaban analizadas.",
                )
                return summary

            loop = asyncio.new_event_loop()
            asyncio.set_event_loop(loop)
            try:
                for idx, p in enumerate(unique_targets, start=1):
                    if rec.cancel_event.is_set():
                        break
                    jobs.wait_if_paused(rec)
                    if rec.cancel_event.is_set():
                        break

                    jobs.update(
                        rec,
                        current=idx - 1,
                        total=total_t,
                        current_item=p["filename"],
                        stats=summary,
                        message=f"Analizando con IA gratuita ({idx}/{total_t}): {p['filename']}",
                    )
                    try:
                        meta, prov_used = loop.run_until_complete(
                            orchestrator.analyze_photo_file(p["path"])
                        )
                        repo.update_ai_metadata(
                            photo_id=int(p["id"]),
                            category=meta["category"],
                            title=meta["title"],
                            description=meta["description"],
                            tags=meta["tags"],
                            slug=meta["suggested_slug"],
                            provider=prov_used,
                        )
                        summary["ai_analyzed"] += 1
                        if skip_dup_ai and p.get("sha256"):
                            reused = repo.propagate_ai_to_sha256_duplicates(
                                int(p["id"]), p["sha256"], folder_id=body.folder_id
                            )
                            summary["ai_reused_duplicates"] += reused
                    except AllProvidersRateLimitedError as exc:
                        jobs.update(
                            rec,
                            current=idx - 1,
                            total=total_t,
                            status="paused_quota",
                            stats=summary,
                            message=(
                                f"Pausado por límite de cuota gratuita ({int(exc.retry_after_sec)}s). "
                                "Espera un poco o añade otro proveedor en Configuración y pulsa Reanudar."
                            ),
                        )
                        return summary
                    except Exception:
                        summary["ai_errors"] += 1

                    jobs.update(rec, current=idx, total=total_t, stats=summary)
            finally:
                loop.close()

        jobs.update(
            rec,
            stats=summary,
            message=(
                f"Análisis completado: {summary['ai_analyzed']} fotos catalogadas, "
                f"{summary['ai_reused_duplicates']} copias reutilizadas sin gastar cuota, "
                f"{summary['embeddings_indexed']} vectores CLIP."
            ),
        )
        return summary

    return jobs.start_job("analyze", f"Análisis IA: {Path(folder['path']).name}", _worker)


@router.get("/jobs/active")
def get_active_jobs() -> list[dict[str, Any]]:
    return jobs.get_active()


@router.get("/jobs/{job_id}")
def get_job(job_id: str) -> dict[str, Any]:
    data = jobs.get(job_id)
    if not data:
        raise HTTPException(status_code=404, detail="Tarea no encontrada.")
    return data


@router.post("/jobs/{job_id}/pause")
def pause_job(job_id: str) -> dict[str, Any]:
    data = jobs.pause(job_id)
    if not data:
        raise HTTPException(status_code=404, detail="Tarea no encontrada.")
    return data


@router.post("/jobs/{job_id}/resume")
def resume_job(job_id: str) -> dict[str, Any]:
    data = jobs.resume(job_id)
    if not data:
        raise HTTPException(status_code=404, detail="Tarea no encontrada.")
    return data


@router.post("/jobs/{job_id}/cancel")
def cancel_job(job_id: str) -> dict[str, Any]:
    data = jobs.cancel(job_id)
    if not data:
        raise HTTPException(status_code=404, detail="Tarea no encontrada.")
    return data
