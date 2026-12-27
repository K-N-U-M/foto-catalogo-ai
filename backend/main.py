"""FastAPI entry point serving REST APIs and local SPA frontend."""

from __future__ import annotations

from contextlib import asynccontextmanager
from pathlib import Path

from fastapi import FastAPI
from fastapi.responses import FileResponse
from fastapi.staticfiles import StaticFiles

from backend.api import (
    routes_actions,
    routes_benchmark,
    routes_config,
    routes_folders,
    routes_photos,
)
from backend.config import PROJECT_ROOT, ensure_data_dirs

FRONTEND_DIR = PROJECT_ROOT / "frontend"


@asynccontextmanager
async def lifespan(_app: FastAPI):
    ensure_data_dirs()
    yield


app = FastAPI(
    title="FotoCatálogo IA",
    description="Gestor local de imágenes para Windows con doble arquitectura IA gratuita.",
    version="1.0.0",
    lifespan=lifespan,
)

app.include_router(routes_config.router)
app.include_router(routes_folders.router)
app.include_router(routes_photos.router)
app.include_router(routes_actions.router)
app.include_router(routes_benchmark.router)

if FRONTEND_DIR.exists():
    app.mount("/static", StaticFiles(directory=str(FRONTEND_DIR)), name="static")


@app.get("/")
def serve_index() -> FileResponse:
    index_path = FRONTEND_DIR / "index.html"
    return FileResponse(str(index_path))
