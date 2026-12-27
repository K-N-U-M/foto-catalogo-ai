"""Curated advisor catalog of free vision AI providers."""

from __future__ import annotations

from typing import Any

PROVIDER_ADVISOR: list[dict[str, Any]] = [
    {
        "id": "gemini",
        "name": "Google AI Studio (Gemini / Gemma)",
        "badge": "Recomendada #1",
        "badge_type": "recommended",
        "requires_key": True,
        "requires_account_id": False,
        "uses_base_url": False,
        "default_model": "gemini-2.5-flash",
        "suggested_models": ["gemini-2.5-flash", "gemini-2.5-flash-lite", "gemini-2.0-flash"],
        "key_url": "https://aistudio.google.com/apikey",
        "quota_note": "Cuota gratuita por proyecto (los límites exactos varían y se consultan en AI Studio).",
        "pros": [
            "Mejor equilibrio entre precisión visual y comprensión en español.",
            "No requiere tarjeta para empezar en el nivel gratuito.",
            "Buena capacidad para sugerir nombres de carpeta y etiquetas limpias.",
        ],
        "cons": [
            "Límites por minuto y por día sujetos a cambios sin aviso.",
            "Las imágenes enviadas en nivel gratuito se rigen por sus términos de datos gratuitos.",
        ],
    },
    {
        "id": "openrouter",
        "name": "OpenRouter (Modelos :free con visión)",
        "badge": "Comodín multi-modelo",
        "badge_type": "info",
        "requires_key": True,
        "requires_account_id": False,
        "uses_base_url": False,
        "default_model": "openrouter/free",
        "suggested_models": ["openrouter/free"],
        "key_url": "https://openrouter.ai/keys",
        "quota_note": "Tope diario gratuito reducido (≈50 req/día sin saldo previo; mayor si alguna vez cargaste créditos).",
        "pros": [
            "Una sola clave para rotar modelos abiertos gratuitos con visión.",
            "Botón integrado para consultar qué modelos :free admiten imágenes ahora mismo.",
            "Excelente respaldo cuando Gemini devuelve HTTP 429.",
        ],
        "cons": [
            "Velocidad y calidad variables según qué modelo gratuito responda.",
            "Los IDs gratuitos cambian con frecuencia; conviene refrescar la lista.",
        ],
    },
    {
        "id": "groq",
        "name": "GroqCloud (Visión ultrarrápida)",
        "badge": "Apoyo rápido",
        "badge_type": "warning",
        "requires_key": True,
        "requires_account_id": False,
        "uses_base_url": False,
        "default_model": "meta-llama/llama-4-scout-17b-16e-instruct",
        "suggested_models": ["meta-llama/llama-4-scout-17b-16e-instruct"],
        "key_url": "https://console.groq.com/keys",
        "quota_note": "Cuotas diarias gratuitas recortadas recientemente en varios modelos; ideal como respaldo.",
        "pros": [
            "Latencia muy baja en cada análisis de imagen.",
            "Sin tarjeta para probar modelos abiertos.",
        ],
        "cons": [
            "Tope diario estricto: no sirve por sí solo para analizar miles de fotos de golpe.",
            "Catálogo de modelos de visión más limitado que Gemini u OpenRouter.",
        ],
    },
    {
        "id": "cloudflare",
        "name": "Cloudflare Workers AI",
        "badge": "Respaldo diario",
        "badge_type": "info",
        "requires_key": True,
        "requires_account_id": True,
        "uses_base_url": False,
        "default_model": "@cf/meta/llama-3.2-11b-vision-instruct",
        "suggested_models": ["@cf/meta/llama-3.2-11b-vision-instruct"],
        "key_url": "https://dash.cloudflare.com/",
        "quota_note": "Cuota gratuita diaria renovable en neuronas. Requiere Account ID + API Token de Workers AI.",
        "pros": [
            "Buen salvavidas silencioso cuando los otros proveedores se agotan.",
            "Estable y predecible para lotes pequeños diarios.",
        ],
        "cons": [
            "Configuración un paso más larga (necesitas Account ID además del token).",
            "Descripciones en español algo más breves que Gemini.",
        ],
    },
    {
        "id": "ollama",
        "name": "Ollama Local (100% privado, sin cuotas)",
        "badge": "Ilimitado / Offline",
        "badge_type": "local",
        "requires_key": False,
        "requires_account_id": False,
        "uses_base_url": True,
        "default_model": "llava",
        "suggested_models": ["gemma3:4b", "qwen2.5vl:3b", "llava"],
        "key_url": "https://ollama.com/download",
        "quota_note": "Sin límites de cuota ni envío de fotos a internet. La velocidad depende de tu i7 y gráfica.",
        "pros": [
            "Privacidad absoluta: ninguna foto sale de tu equipo Windows.",
            "Cero bloqueos 429; puedes dejarlo trabajando de noche sin pagar nada.",
        ],
        "cons": [
            "Requiere instalar Ollama aparte y descargar un modelo de visión (2–5 GB).",
            "En gráficas modestas o solo CPU tarda varios segundos por foto.",
        ],
    },
]


def get_advisor_map() -> dict[str, dict[str, Any]]:
    return {item["id"]: item for item in PROVIDER_ADVISOR}
