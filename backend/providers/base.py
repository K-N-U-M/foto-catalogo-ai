"""Shared vision prompt, image resizing, JSON parsing, and provider error types."""

from __future__ import annotations

import base64
import io
import json
import re
from abc import ABC, abstractmethod
from pathlib import Path
from typing import Any

from PIL import Image, ImageOps

from backend.core.file_ops import slugify_text

VISION_PROMPT = """Analiza esta fotografía y responde ÚNICAMENTE con un objeto JSON válido (sin markdown, sin explicaciones extra) en ESPAÑOL con exactamente estas claves:
{
  "category": "Una sola categoría corta y general para agrupar en carpetas (elige preferentemente entre: Familia y Personas, Viajes y Paisajes, Mascotas y Animales, Comida y Bebida, Documentos y Texto, Naturaleza y Plantas, Vehículos, Arquitectura y Ciudad, Capturas y Pantallas, Eventos y Celebraciones, Deporte, Arte y Diseño, Objetos)",
  "title": "Título descriptivo breve de 3 a 6 palabras",
  "description": "Descripción clara de 1 o 2 frases con lo que aparece (personas, objetos, lugar, colores, texto legible si hay)",
  "tags": ["etiqueta1", "etiqueta2", "etiqueta3", "etiqueta4", "etiqueta5"],
  "suggested_slug": "nombre-corto-en-minusculas-con-guiones-sin-tildes"
}"""


class ProviderError(Exception):
    """Base error for vision provider calls."""


class QuotaExceededError(ProviderError):
    def __init__(self, message: str, retry_after_sec: float = 60.0) -> None:
        super().__init__(message)
        self.retry_after_sec = retry_after_sec


class ProviderAuthError(ProviderError):
    """Invalid or missing API key / credentials."""


class ProviderRequestError(ProviderError):
    """Transient or unexpected API request error."""


def prepare_image_base64(path: str | Path, max_px: int = 768, quality: int = 80) -> tuple[str, str]:
    with Image.open(path) as raw:
        img = ImageOps.exif_transpose(raw)
        if img.mode in ("RGBA", "LA", "P"):
            bg = Image.new("RGB", img.size, (255, 255, 255))
            rgba = img.convert("RGBA")
            bg.paste(rgba, mask=rgba.split()[-1])
            img = bg
        elif img.mode != "RGB":
            img = img.convert("RGB")
        img.thumbnail((max_px, max_px), Image.Resampling.LANCZOS)
        buf = io.BytesIO()
        img.save(buf, format="JPEG", quality=quality, optimize=True)
        b64 = base64.b64encode(buf.getvalue()).decode("ascii")
        return b64, "image/jpeg"


def parse_ai_json(raw_text: str) -> dict[str, Any]:
    text = (raw_text or "").strip()
    # Strip markdown code fences if present
    text = re.sub(r"^```(?:json)?\s*", "", text, flags=re.IGNORECASE)
    text = re.sub(r"\s*```$", "", text)

    parsed: dict[str, Any] | None = None
    try:
        obj = json.loads(text)
        if isinstance(obj, dict):
            parsed = obj
    except json.JSONDecodeError:
        match = re.search(r"\{.*\}", text, flags=re.DOTALL)
        if match:
            try:
                obj = json.loads(match.group(0))
                if isinstance(obj, dict):
                    parsed = obj
            except json.JSONDecodeError:
                parsed = None

    if parsed is None:
        # Graceful fallback so usable text isn't wasted
        short_desc = text[:280].replace("\n", " ").strip()
        return {
            "category": "Sin clasificar",
            "title": short_desc[:40] or "Foto analizada",
            "description": short_desc,
            "tags": [],
            "suggested_slug": slugify_text(short_desc[:40] or "foto"),
        }

    category = str(parsed.get("category") or "Sin clasificar").strip()[:60]
    title = str(parsed.get("title") or "").strip()[:100]
    description = str(parsed.get("description") or "").strip()[:600]
    raw_tags = parsed.get("tags") or []
    if isinstance(raw_tags, str):
        tags = [t.strip() for t in raw_tags.split(",") if t.strip()]
    elif isinstance(raw_tags, list):
        tags = [str(t).strip() for t in raw_tags if str(t).strip()]
    else:
        tags = []
    slug_raw = str(parsed.get("suggested_slug") or title or category).strip()
    suggested_slug = slugify_text(slug_raw, max_len=60)

    return {
        "category": category or "Sin clasificar",
        "title": title,
        "description": description,
        "tags": tags[:12],
        "suggested_slug": suggested_slug,
    }


def parse_retry_after(headers: Any, default_sec: float = 65.0) -> float:
    raw = headers.get("retry-after") if headers else None
    if raw is None:
        return default_sec
    try:
        return max(5.0, min(600.0, float(raw)))
    except (TypeError, ValueError):
        return default_sec


class BaseVisionProvider(ABC):
    provider_id: str

    def __init__(self, config: dict[str, Any]) -> None:
        self.config = config
        self.api_key = str(config.get("api_key") or "").strip()
        self.model = str(config.get("model") or "").strip()
        self.account_id = str(config.get("account_id") or "").strip()
        self.base_url = str(config.get("base_url") or "").strip().rstrip("/")

    @abstractmethod
    async def analyze_image(self, img_b64: str, mime_type: str = "image/jpeg") -> dict[str, Any]:
        """Analyze a base64 image and return normalized metadata dict."""

    @abstractmethod
    async def test_connection(self) -> dict[str, Any]:
        """Check connectivity/credentials cleanly."""

    async def list_available_models(self) -> list[dict[str, str]]:
        return []
