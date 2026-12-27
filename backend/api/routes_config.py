"""Health, hardware probe, settings, and multi-API provider configuration routes."""

from __future__ import annotations

from typing import Any

from fastapi import APIRouter, HTTPException

from backend.config import (
    get_decrypted_provider,
    get_masked_settings,
    load_settings,
    update_settings,
)
from backend.core.hardware import detect_hardware
from backend.models import ProviderTestRequest, SettingsUpdateRequest
from backend.providers.catalog import PROVIDER_ADVISOR, get_advisor_map
from backend.providers.orchestrator import build_provider

router = APIRouter(prefix="/api", tags=["config"])


@router.get("/health")
def health() -> dict[str, Any]:
    s = load_settings()
    return {
        "ok": True,
        "app": "FotoCatálogo IA",
        "active_architecture": s.get("active_architecture"),
    }


@router.get("/hardware")
def hardware() -> dict[str, Any]:
    s = load_settings()
    return detect_hardware(s.get("local_device", "auto"))


@router.get("/config")
def get_config() -> dict[str, Any]:
    return get_masked_settings()


@router.put("/config")
def put_config(body: SettingsUpdateRequest) -> dict[str, Any]:
    payload = body.model_dump(exclude_none=True)
    return update_settings(payload)


@router.get("/providers/advisor")
def providers_advisor() -> list[dict[str, Any]]:
    return PROVIDER_ADVISOR


@router.post("/providers/{provider_id}/test")
async def test_provider(provider_id: str, body: ProviderTestRequest) -> dict[str, Any]:
    advisor = get_advisor_map()
    if provider_id not in advisor:
        raise HTTPException(status_code=404, detail="Proveedor no soportado.")
    stored = get_decrypted_provider(provider_id) or {"id": provider_id}
    cfg = dict(stored)

    if body.api_key and "••••" not in body.api_key and set(body.api_key.strip()) != {"•"}:
        cfg["api_key"] = body.api_key.strip()
    if body.model is not None and body.model.strip():
        cfg["model"] = body.model.strip()
    if body.account_id is not None and body.account_id.strip():
        cfg["account_id"] = body.account_id.strip()
    if body.base_url is not None and body.base_url.strip():
        cfg["base_url"] = body.base_url.strip()

    prov = build_provider(cfg)
    return await prov.test_connection()


@router.get("/providers/{provider_id}/models")
async def list_provider_models(provider_id: str) -> dict[str, Any]:
    advisor = get_advisor_map()
    if provider_id not in advisor:
        raise HTTPException(status_code=404, detail="Proveedor no soportado.")
    stored = get_decrypted_provider(provider_id) or {"id": provider_id}
    prov = build_provider(stored)
    try:
        models = await prov.list_available_models()
        return {"ok": True, "models": models}
    except Exception as exc:
        return {
            "ok": False,
            "message": str(exc),
            "models": [
                {"id": m, "label": m} for m in advisor[provider_id].get("suggested_models", [])
            ],
        }
