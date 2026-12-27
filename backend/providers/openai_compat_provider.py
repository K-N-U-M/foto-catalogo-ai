"""OpenAI-compatible vision provider (OpenRouter and GroqCloud)."""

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


class OpenAICompatProvider(BaseVisionProvider):
    def __init__(self, provider_id: str, config: dict[str, Any]) -> None:
        self.provider_id = provider_id
        super().__init__(config)

    def _headers(self) -> dict[str, str]:
        headers = {
            "Authorization": f"Bearer {self.api_key}",
            "Content-Type": "application/json",
        }
        if self.provider_id == "openrouter":
            headers["HTTP-Referer"] = "http://127.0.0.1:8765"
            headers["X-Title"] = "FotoCatalogo IA"
        return headers

    def _default_base(self) -> str:
        if self.provider_id == "groq":
            return "https://api.groq.com/openai/v1"
        return "https://openrouter.ai/api/v1"

    async def analyze_image(self, img_b64: str, mime_type: str = "image/jpeg") -> dict[str, Any]:
        if not self.api_key:
            raise ProviderAuthError(f"Falta la API key de {self.provider_id}.")
        base = self.base_url or self._default_base()
        url = f"{base}/chat/completions"
        model = self.model or (
            "openrouter/free"
            if self.provider_id == "openrouter"
            else "meta-llama/llama-4-scout-17b-16e-instruct"
        )
        payload: dict[str, Any] = {
            "model": model,
            "temperature": 0.2,
            "max_tokens": 512,
            "messages": [
                {
                    "role": "user",
                    "content": [
                        {"type": "text", "text": VISION_PROMPT},
                        {
                            "type": "image_url",
                            "image_url": {"url": f"data:{mime_type};base64,{img_b64}"},
                        },
                    ],
                }
            ],
        }
        async with httpx.AsyncClient(timeout=50.0) as client:
            resp = await client.post(url, headers=self._headers(), json=payload)

        if resp.status_code == 429:
            raise QuotaExceededError(
                f"{self.provider_id} alcanzó su límite de cuota gratuita (HTTP 429).",
                retry_after_sec=parse_retry_after(resp.headers, 75.0),
            )
        if resp.status_code in (401, 403):
            raise ProviderAuthError(f"Clave inválida en {self.provider_id} ({resp.status_code}).")
        if resp.status_code >= 400:
            raise ProviderRequestError(
                f"Error de {self.provider_id} ({resp.status_code}): {resp.text[:220]}"
            )

        data = resp.json()
        choices = data.get("choices") or []
        if not choices:
            raise ProviderRequestError(f"{self.provider_id} no devolvió respuesta.")
        content = choices[0].get("message", {}).get("content", "")
        if isinstance(content, list):
            text = "".join(str(part.get("text") or "") for part in content if isinstance(part, dict))
        else:
            text = str(content or "")
        return parse_ai_json(text)

    async def test_connection(self) -> dict[str, Any]:
        if not self.api_key:
            return {"ok": False, "message": f"Introduce una API key de {self.provider_id}."}
        base = self.base_url or self._default_base()
        url = f"{base}/models"
        try:
            async with httpx.AsyncClient(timeout=15.0) as client:
                resp = await client.get(url, headers=self._headers())
            if resp.status_code == 200:
                items = resp.json().get("data") or []
                return {
                    "ok": True,
                    "message": f"Conexión correcta con {self.provider_id} ({len(items)} modelos listados).",
                }
            if resp.status_code in (401, 403):
                return {"ok": False, "message": f"Clave rechazada ({resp.status_code})."}
            return {"ok": False, "message": f"Error ({resp.status_code}): {resp.text[:160]}"}
        except Exception as exc:
            return {"ok": False, "message": f"Error de red: {exc}"}

    async def list_available_models(self) -> list[dict[str, str]]:
        base = self.base_url or self._default_base()
        url = f"{base}/models"
        headers = self._headers() if self.api_key else {"Content-Type": "application/json"}
        async with httpx.AsyncClient(timeout=20.0) as client:
            resp = await client.get(url, headers=headers)
        if resp.status_code != 200:
            raise ProviderRequestError(f"No se pudieron cargar modelos de {self.provider_id} ({resp.status_code}).")

        items = resp.json().get("data") or []
        out: list[dict[str, str]] = []
        if self.provider_id == "openrouter":
            out.append({"id": "openrouter/free", "label": "openrouter/free (Router automático gratuito)"})
            for m in items:
                mid = str(m.get("id") or "")
                pricing = m.get("pricing") or {}
                is_free = mid.endswith(":free") or (
                    str(pricing.get("prompt", "1")) == "0"
                    and str(pricing.get("completion", "1")) == "0"
                )
                arch = m.get("architecture") or {}
                input_mods = arch.get("input_modalities") or []
                modality = str(arch.get("modality") or "")
                has_vision = "image" in input_mods or "image" in modality
                if is_free and has_vision:
                    out.append({"id": mid, "label": f"{m.get('name') or mid} [GRATIS]"})
        else:
            for m in items:
                mid = str(m.get("id") or "")
                if mid:
                    out.append({"id": mid, "label": mid})
        return out[:60]
