"""Thread-safe background job tracker supporting pause, resume, quota pause, and cancel."""

from __future__ import annotations

import threading
import time
import uuid
from collections.abc import Callable
from dataclasses import dataclass, field
from datetime import datetime, timezone
from typing import Any


def _utc_now() -> str:
    return datetime.now(timezone.utc).isoformat(timespec="seconds")


@dataclass
class JobRecord:
    id: str
    job_type: str
    title: str
    status: str = "running"  # running, paused, paused_quota, completed, cancelled, error
    current: int = 0
    total: int = 0
    current_item: str = ""
    message: str = "Iniciando..."
    stats: dict[str, Any] = field(default_factory=dict)
    result: Any = None
    created_at: str = field(default_factory=_utc_now)
    updated_at: str = field(default_factory=_utc_now)
    cancel_event: threading.Event = field(default_factory=threading.Event, repr=False)
    pause_event: threading.Event = field(default_factory=threading.Event, repr=False)

    def to_dict(self) -> dict[str, Any]:
        pct = round((self.current / self.total) * 100.0, 1) if self.total > 0 else 0.0
        return {
            "id": self.id,
            "job_type": self.job_type,
            "title": self.title,
            "status": self.status,
            "current": self.current,
            "total": self.total,
            "percent": min(100.0, pct),
            "current_item": self.current_item,
            "message": self.message,
            "stats": self.stats,
            "result": self.result,
            "created_at": self.created_at,
            "updated_at": self.updated_at,
        }


class JobManager:
    def __init__(self) -> None:
        self._lock = threading.RLock()
        self._jobs: dict[str, JobRecord] = {}
        self._order: list[str] = []

    def start_job(
        self,
        job_type: str,
        title: str,
        worker: Callable[[JobRecord], Any],
    ) -> dict[str, Any]:
        job_id = uuid.uuid4().hex[:10]
        rec = JobRecord(id=job_id, job_type=job_type, title=title)
        with self._lock:
            self._jobs[job_id] = rec
            self._order.append(job_id)
            if len(self._order) > 40:
                old_id = self._order.pop(0)
                if self._jobs.get(old_id) and self._jobs[old_id].status in (
                    "completed",
                    "cancelled",
                    "error",
                ):
                    self._jobs.pop(old_id, None)

        def _runner() -> None:
            try:
                res = worker(rec)
                with self._lock:
                    if rec.cancel_event.is_set():
                        rec.status = "cancelled"
                        rec.message = "Tarea cancelada por el usuario."
                    elif rec.status not in ("paused_quota", "error"):
                        rec.status = "completed"
                        rec.result = res
                        if not rec.message or rec.message == "Iniciando...":
                            rec.message = "Completado."
                    rec.updated_at = _utc_now()
            except Exception as exc:
                with self._lock:
                    rec.status = "error"
                    rec.message = str(exc)
                    rec.updated_at = _utc_now()

        threading.Thread(target=_runner, daemon=True, name=f"job-{job_type}-{job_id}").start()
        return rec.to_dict()

    def update(
        self,
        rec: JobRecord,
        *,
        current: int | None = None,
        total: int | None = None,
        current_item: str | None = None,
        message: str | None = None,
        stats: dict[str, Any] | None = None,
        status: str | None = None,
    ) -> None:
        with self._lock:
            if current is not None:
                rec.current = current
            if total is not None:
                rec.total = total
            if current_item is not None:
                rec.current_item = current_item
            if message is not None:
                rec.message = message
            if stats is not None:
                rec.stats = stats
            if status is not None:
                rec.status = status
            rec.updated_at = _utc_now()

    def wait_if_paused(self, rec: JobRecord) -> None:
        while rec.pause_event.is_set() and not rec.cancel_event.is_set():
            time.sleep(0.25)

    def get(self, job_id: str) -> dict[str, Any] | None:
        with self._lock:
            rec = self._jobs.get(job_id)
            return rec.to_dict() if rec else None

    def get_active(self) -> list[dict[str, Any]]:
        with self._lock:
            items = [
                self._jobs[jid].to_dict()
                for jid in reversed(self._order)
                if jid in self._jobs
            ]
            # Keep active ones + most recent finished item
            active = [i for i in items if i["status"] in ("running", "paused", "paused_quota")]
            if active:
                return active
            return items[:1]

    def pause(self, job_id: str) -> dict[str, Any] | None:
        with self._lock:
            rec = self._jobs.get(job_id)
            if not rec:
                return None
            if rec.status == "running":
                rec.pause_event.set()
                rec.status = "paused"
                rec.message = "En pausa por el usuario."
                rec.updated_at = _utc_now()
            return rec.to_dict()

    def resume(self, job_id: str) -> dict[str, Any] | None:
        with self._lock:
            rec = self._jobs.get(job_id)
            if not rec:
                return None
            if rec.status in ("paused", "paused_quota"):
                rec.pause_event.clear()
                rec.status = "running"
                rec.message = "Reanudando..."
                rec.updated_at = _utc_now()
            return rec.to_dict()

    def cancel(self, job_id: str) -> dict[str, Any] | None:
        with self._lock:
            rec = self._jobs.get(job_id)
            if not rec:
                return None
            if rec.status in ("running", "paused", "paused_quota"):
                rec.cancel_event.set()
                rec.pause_event.clear()
                rec.status = "cancelled"
                rec.message = "Cancelando..."
                rec.updated_at = _utc_now()
            return rec.to_dict()
