"""Architecture A vs B benchmark routes."""

from __future__ import annotations

from typing import Any

from fastapi import APIRouter, HTTPException

from backend.engines.benchmark import run_benchmark
from backend.jobs.manager import JobRecord
from backend.models import BenchmarkRunRequest
from backend.state import jobs, repo

router = APIRouter(prefix="/api/benchmark", tags=["benchmark"])


@router.post("/run")
def start_benchmark(body: BenchmarkRunRequest) -> dict[str, Any]:
    folder = repo.get_folder(body.folder_id)
    if not folder:
        raise HTTPException(status_code=404, detail="Carpeta no encontrada.")

    def _worker(rec: JobRecord) -> dict[str, Any]:
        def _cb(cur: int, tot: int, msg: str) -> None:
            jobs.update(rec, current=cur, total=tot, message=msg)

        res = run_benchmark(
            repo=repo,
            folder_id=body.folder_id,
            sample_size=body.sample_size,
            progress_cb=_cb,
        )
        jobs.update(rec, current=3, total=3, message="Comparativa completada.")
        return res

    return jobs.start_job(
        "benchmark",
        f"Benchmark A vs B ({body.sample_size} fotos)",
        _worker,
    )


@router.get("/history")
def benchmark_history() -> list[dict[str, Any]]:
    return repo.list_benchmark_runs(limit=20)
