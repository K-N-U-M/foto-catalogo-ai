"""Shared application service singletons."""

from __future__ import annotations

from backend.config import load_settings
from backend.db.repository import PhotoRepository
from backend.engines.base import BaseEngine
from backend.engines.hybrid_engine import HybridEngine, is_hybrid_installed
from backend.engines.lightweight_engine import LightweightEngine
from backend.jobs.manager import JobManager
from backend.providers.orchestrator import ProviderOrchestrator

repo = PhotoRepository()
jobs = JobManager()
orchestrator = ProviderOrchestrator()
lightweight_engine = LightweightEngine()
hybrid_engine = HybridEngine()


def get_engine(arch_override: str | None = None) -> BaseEngine:
    arch = arch_override or load_settings().get("active_architecture", "lightweight")
    if arch == "hybrid" and is_hybrid_installed():
        return hybrid_engine
    return lightweight_engine
