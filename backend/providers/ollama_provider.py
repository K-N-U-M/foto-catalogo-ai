"""Ollama local vision provider (100% offline, zero quotas)."""

from __future__ import annotations

from typing import Any

import httpx

from backend.providers.base import (
    VISION_PROMPT,
    BaseVisionProvider,
    ProviderRequestError,
    parse_ai_json,
)


class OllamaProvider(BaseVisionProvider):
    provider_id = "ollama"

    def _base(self) -> str:
        return self.base_url or "http://127.0.0.1:11434"

    async def analyze_image(self, img_b64: str, mime_type: str = "image/jpeg") -> dict[str, Any]:
        model = self.model or "llava"
        url = f"{self._base()}/api/chat"
        payload = {
            "model": model,
            "stream": False,
            "format": "json",
            "options": {"temperature": 0.2},
            "messages": [
                {
                    "role": "user",
                    "content": VISION_PROMPT,
                    "images": [img_b64],
                }
            ],
        }
        try:
            async with httpx.AsyncClient(timeout=120.0) as client:
                resp = await client.post(url, json=payload)
        except Exception as exc:
            raise ProviderRequestError(f"No se pudo conectar con Ollama local: {exc}") from exc

        if resp.status_code >= 400:
            raise ProviderRequestError(f"Error de Ollama ({resp.status_code}): {resp.text[:220]}")
        data = resp.json()
        text = str(data.get("message", {}).get("content") or "")
        return parse_ai_json(text)

    async def test_connection(self) -> dict[str, Any]:
        url = f"{self._base()}/api/tags"
        try:
            async with httpx.AsyncClient(timeout=6.0) as client:
                resp = await client.get(url)
            if resp.status_code == 200:
                models = [m.get("name", "") for m in resp.json().get("models") or []]
                if not models:
                    return {
                        "ok": True,
                        "message": "Ollama está activo pero aún no tiene modelos descargados (ej: ollama pull gemma3:4b).",
                    }
                return {
                    "ok": True,
                    "message": f"Ollama local conectado ({len(models)} modelos: {', '.join(models[:4])}).",
                }
            return {"ok": False, "message": f"Ollama respondió HTTP {resp.status_code}."}
        except Exception:
            return {
                "ok": False,
                "message": f"Ollama no responde en {self._base()}. Instálalo o arráncalo antes de usarlo.",
            }

    async def list_available_models(self) -> list[dict[str, str]]:
        url = f"{self._base()}/api/tags"
        async with httpx.AsyncClient(timeout=6.0) as client:
            resp = await client.get(url)
        if resp.status_code != 200:
            return []
        return [
            {"id": str(m.get("name")), "label": str(m.get("name"))}
            for m in (resp.json().get("models") or [])
            if m.get("name")
        ]
