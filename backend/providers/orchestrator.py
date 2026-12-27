"""Multi-provider orchestrator with RPM throttling, cooldowns, and automatic failover."""

from __future__ import annotations

import asyncio
import time
from typing import Any

from backend.config import get_decrypted_providers, load_settings
from backend.providers.base import (
    BaseVisionProvider,
    ProviderAuthError,
    ProviderError,
    QuotaExceededError,
    prepare_image_base64,
)
from backend.providers.cloudflare_provider import CloudflareProvider
from backend.providers.gemini_provider import GeminiProvider
from backend.providers.ollama_provider import OllamaProvider
from backend.providers.openai_compat_provider import OpenAICompatProvider


class AllProvidersRateLimitedError(ProviderError):
    """All configured providers are currently rate-limited or cooling down."""

    def __init__(self, message: str, retry_after_sec: float = 60.0) -> None:
        super().__init__(message)
        self.retry_after_sec = retry_after_sec


class NoProviderConfiguredError(ProviderError):
    """No enabled provider has credentials (or local URL)."""


def build_provider(cfg: dict[str, Any]) -> BaseVisionProvider:
    pid = cfg["id"]
    if pid == "gemini":
        return GeminiProvider(cfg)
    if pid in ("openrouter", "groq"):
        return OpenAICompatProvider(pid, cfg)
    if pid == "cloudflare":
        return CloudflareProvider(cfg)
    if pid == "ollama":
        return OllamaProvider(cfg)
    raise ValueError(f"Proveedor desconocido: {pid}")


class ProviderOrchestrator:
    def __init__(self) -> None:
        self._last_call_ts: dict[str, float] = {}
        self._cooldown_until: dict[str, float] = {}

    def _usable_providers(self) -> list[BaseVisionProvider]:
        configs = get_decrypted_providers(only_enabled=True)
        usable: list[BaseVisionProvider] = []
        for cfg in configs:
            pid = cfg["id"]
            if pid == "ollama":
                usable.append(build_provider(cfg))
            elif pid == "cloudflare":
                if cfg.get("api_key") and cfg.get("account_id"):
                    usable.append(build_provider(cfg))
            elif cfg.get("api_key"):
                usable.append(build_provider(cfg))
        return usable

    def has_configured_provider(self) -> bool:
        return len(self._usable_providers()) > 0

    async def analyze_photo_file(self, image_path: str) -> tuple[dict[str, Any], str]:
        settings = load_settings()
        max_px = int(settings.get("max_upload_px", 768))
        rpm = max(1, int(settings.get("api_rpm_limit", 12)))
        min_interval = 60.0 / float(rpm)

        providers = self._usable_providers()
        if not providers:
            raise NoProviderConfiguredError(
                "No hay ninguna API gratuita activa con clave configurada. "
                "Ve a 'Configuración y APIs' para añadir una clave o activar Ollama local."
            )

        img_b64, mime = prepare_image_base64(image_path, max_px=max_px)
        now = time.monotonic()
        errors: list[str] = []
        earliest_retry = 9999.0

        for prov in providers:
            pid = prov.provider_id
            cooldown_end = self._cooldown_until.get(pid, 0.0)
            if cooldown_end > now:
                remaining = cooldown_end - now
                earliest_retry = min(earliest_retry, remaining)
                errors.append(f"{pid}: en pausa ({int(remaining)}s)")
                continue

            # Gentle per-provider RPM spacing (skip wait for unlimited local Ollama)
            if pid != "ollama":
                last_ts = self._last_call_ts.get(pid, 0.0)
                elapsed = time.monotonic() - last_ts
                if elapsed < min_interval:
                    await asyncio.sleep(min_interval - elapsed)

            try:
                self._last_call_ts[pid] = time.monotonic()
                result = await prov.analyze_image(img_b64, mime)
                return result, pid
            except QuotaExceededError as exc:
                self._cooldown_until[pid] = time.monotonic() + exc.retry_after_sec
                earliest_retry = min(earliest_retry, exc.retry_after_sec)
                errors.append(f"{pid}: cuota agotada ({int(exc.retry_after_sec)}s)")
            except ProviderAuthError as exc:
                self._cooldown_until[pid] = time.monotonic() + 600.0
                errors.append(f"{pid}: {exc}")
            except Exception as exc:
                self._cooldown_until[pid] = time.monotonic() + 20.0
                earliest_retry = min(earliest_retry, 20.0)
                errors.append(f"{pid}: {exc}")

        if earliest_retry < 9999.0:
            raise AllProvidersRateLimitedError(
                "Todos los proveedores gratuitos están en pausa o con cuota agotada. "
                + " | ".join(errors),
                retry_after_sec=earliest_retry,
            )
        raise ProviderError("Fallaron todos los proveedores configurados: " + " | ".join(errors))
