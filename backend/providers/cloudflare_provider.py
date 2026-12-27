"""Cloudflare Workers AI vision provider."""

from __future__ import annotations

import base64
from typing import Any

import httpx

from backend.providers.base import (
    VISION_PROMPT,
    BaseVisionProvider,
    ProviderAuthError,
    ProviderRequestError,
    QuotaExceededError,
    parse_ai_json,
    parse_retry_after,
)


class CloudflareProvider(BaseVisionProvider):
    provider_id = "cloudflare"

    def _base(self) -> str:
        return self.base_url or "https://api.cloudflare.com/client/v4"

    async def analyze_image(self, img_b64: str, mime_type: str = "image/jpeg") -> dict[str, Any]:
        if not self.api_key or not self.account_id:
            raise ProviderAuthError("Cloudflare requiere Account ID y API Token de Workers AI.")
        model = self.model or "@cf/meta/llama-3.2-11b-vision-instruct"
        url = f"{self._base()}/accounts/{self.account_id}/ai/run/{model}"
        headers = {
            "Authorization": f"Bearer {self.api_key}",
            "Content-Type": "application/json",
        }
        img_bytes = list(base64.b64decode(img_b64))
        payload = {
            "prompt": VISION_PROMPT,
            "image": img_bytes,
            "max_tokens": 512,
        }
        async with httpx.AsyncClient(timeout=55.0) as client:
            resp = await client.post(url, headers=headers, json=payload)

        if resp.status_code == 429:
            raise QuotaExceededError(
                "Cloudflare Workers AI alcanzó su cuota gratuita diaria (HTTP 429).",
                retry_after_sec=parse_retry_after(resp.headers, 120.0),
            )
        if resp.status_code in (401, 403):
            raise ProviderAuthError(f"Token o Account ID inválidos en Cloudflare ({resp.status_code}).")
        if resp.status_code >= 400:
            raise ProviderRequestError(f"Error de Cloudflare ({resp.status_code}): {resp.text[:220]}")

        data = resp.json()
        result = data.get("result") or {}
        text = str(result.get("response") or result.get("description") or "")
        return parse_ai_json(text)

    async def test_connection(self) -> dict[str, Any]:
        if not self.api_key or not self.account_id:
            return {"ok": False, "message": "Introduce Account ID y API Token de Cloudflare."}
        url = f"{self._base()}/accounts/{self.account_id}/ai/models/search"
        headers = {"Authorization": f"Bearer {self.api_key}"}
        try:
            async with httpx.AsyncClient(timeout=15.0) as client:
                resp = await client.get(url, headers=headers, params={"per_page": 10})
            if resp.status_code == 200:
                return {"ok": True, "message": "Conexión correcta con Cloudflare Workers AI."}
            if resp.status_code in (401, 403):
                return {"ok": False, "message": f"Credenciales rechazadas por Cloudflare ({resp.status_code})."}
            return {"ok": False, "message": f"Error ({resp.status_code}): {resp.text[:160]}"}
        except Exception as exc:
            return {"ok": False, "message": f"Error de red: {exc}"}

    async def list_available_models(self) -> list[dict[str, str]]:
        return [
            {
                "id": "@cf/meta/llama-3.2-11b-vision-instruct",
                "label": "Llama 3.2 11B Vision Instruct",
            }
        ]
