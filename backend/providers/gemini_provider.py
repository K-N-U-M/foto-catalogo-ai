"""Google AI Studio (Gemini / Gemma) vision provider."""

from __future__ import annotations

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


class GeminiProvider(BaseVisionProvider):
    provider_id = "gemini"

    def _endpoint_base(self) -> str:
        return self.base_url or "https://generativelanguage.googleapis.com/v1beta"

    async def analyze_image(self, img_b64: str, mime_type: str = "image/jpeg") -> dict[str, Any]:
        if not self.api_key:
            raise ProviderAuthError("Falta la clave API de Google AI Studio (Gemini).")
        model = self.model or "gemini-2.5-flash"
        url = f"{self._endpoint_base()}/models/{model}:generateContent"
        payload = {
            "contents": [
                {
                    "parts": [
                        {"text": VISION_PROMPT},
                        {"inline_data": {"mime_type": mime_type, "data": img_b64}},
                    ]
                }
            ],
            "generationConfig": {
                "temperature": 0.2,
                "maxOutputTokens": 512,
                "responseMimeType": "application/json",
            },
        }
        headers = {"x-goog-api-key": self.api_key, "Content-Type": "application/json"}
        async with httpx.AsyncClient(timeout=45.0) as client:
            resp = await client.post(url, headers=headers, json=payload)

        if resp.status_code == 429:
            raise QuotaExceededError(
                "Gemini alcanzó el límite de cuota gratuita (HTTP 429).",
                retry_after_sec=parse_retry_after(resp.headers, 65.0),
            )
        if resp.status_code in (401, 403):
            raise ProviderAuthError(f"Clave Gemini inválida o sin permiso ({resp.status_code}).")
        if resp.status_code >= 400:
            raise ProviderRequestError(f"Error de Gemini ({resp.status_code}): {resp.text[:220]}")

        data = resp.json()
        candidates = data.get("candidates") or []
        if not candidates:
            raise ProviderRequestError("Gemini no devolvió candidatos para esta imagen.")
        parts = candidates[0].get("content", {}).get("parts") or []
        text = "".join(str(p.get("text") or "") for p in parts)
        return parse_ai_json(text)

    async def test_connection(self) -> dict[str, Any]:
        if not self.api_key:
            return {"ok": False, "message": "Introduce una API key de Google AI Studio."}
        url = f"{self._endpoint_base()}/models"
        headers = {"x-goog-api-key": self.api_key}
        try:
            async with httpx.AsyncClient(timeout=15.0) as client:
                resp = await client.get(url, headers=headers, params={"pageSize": 100})
            if resp.status_code == 200:
                models = resp.json().get("models") or []
                chosen = self.model or "gemini-2.5-flash"
                names = [m.get("name", "").replace("models/", "") for m in models]
                exists = chosen in names
                msg = f"Conexión correcta ({len(names)} modelos visibles)."
                if not exists:
                    msg += f" Nota: '{chosen}' no apareció en el listado; revisa el nombre del modelo."
                return {"ok": True, "message": msg}
            if resp.status_code in (401, 403):
                return {"ok": False, "message": f"Clave rechazada por Google AI Studio ({resp.status_code})."}
            return {"ok": False, "message": f"Respuesta inesperada ({resp.status_code}): {resp.text[:160]}"}
        except Exception as exc:
            return {"ok": False, "message": f"Error de red: {exc}"}

    async def list_available_models(self) -> list[dict[str, str]]:
        if not self.api_key:
            return []
        url = f"{self._endpoint_base()}/models"
        headers = {"x-goog-api-key": self.api_key}
        async with httpx.AsyncClient(timeout=15.0) as client:
            resp = await client.get(url, headers=headers, params={"pageSize": 100})
        if resp.status_code != 200:
            raise ProviderRequestError(f"No se pudieron listar modelos de Gemini ({resp.status_code}).")
        out: list[dict[str, str]] = []
        for m in resp.json().get("models") or []:
            methods = m.get("supportedGenerationMethods") or []
            if "generateContent" not in methods:
                continue
            mid = str(m.get("name") or "").replace("models/", "")
            if any(k in mid.lower() for k in ("gemini", "gemma")):
                out.append({"id": mid, "label": m.get("displayName") or mid})
        return out[:50]
