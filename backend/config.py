"""Persistent configuration and encrypted API key storage."""

from __future__ import annotations

import json
import os
import threading
from pathlib import Path
from typing import Any

from cryptography.fernet import Fernet, InvalidToken

PROJECT_ROOT = Path(__file__).resolve().parent.parent
DATA_DIR = PROJECT_ROOT / "data"
THUMBS_DIR = DATA_DIR / "thumbs"
DB_PATH = DATA_DIR / "catalog.db"
SETTINGS_PATH = DATA_DIR / "settings.json"
SECRET_KEY_PATH = DATA_DIR / ".secret.key"

_lock = threading.RLock()


def ensure_data_dirs() -> None:
    DATA_DIR.mkdir(parents=True, exist_ok=True)
    THUMBS_DIR.mkdir(parents=True, exist_ok=True)


def _detect_fastembed_installed() -> bool:
    try:
        import importlib.util

        return importlib.util.find_spec("fastembed") is not None
    except Exception:
        return False


def _get_or_create_fernet() -> Fernet:
    ensure_data_dirs()
    with _lock:
        if SECRET_KEY_PATH.exists():
            raw = SECRET_KEY_PATH.read_bytes().strip()
        else:
            raw = Fernet.generate_key()
            SECRET_KEY_PATH.write_bytes(raw)
            if os.name != "nt":
                try:
                    os.chmod(SECRET_KEY_PATH, 0o600)
                except OSError:
                    pass
        return Fernet(raw)


def encrypt_secret(plain: str) -> str:
    if not plain:
        return ""
    f = _get_or_create_fernet()
    return f.encrypt(plain.encode("utf-8")).decode("ascii")


def decrypt_secret(token: str) -> str:
    if not token:
        return ""
    try:
        f = _get_or_create_fernet()
        return f.decrypt(token.encode("ascii")).decode("utf-8")
    except (InvalidToken, ValueError):
        return ""


def mask_secret(plain: str) -> str:
    if not plain:
        return ""
    if len(plain) <= 8:
        return "•" * len(plain)
    return f"{plain[:4]}••••{plain[-4:]}"


def default_providers() -> list[dict[str, Any]]:
    return [
        {
            "id": "gemini",
            "enabled": True,
            "priority": 1,
            "model": "gemini-2.5-flash",
            "api_key_enc": "",
            "account_id": "",
            "base_url": "https://generativelanguage.googleapis.com/v1beta",
        },
        {
            "id": "openrouter",
            "enabled": False,
            "priority": 2,
            "model": "openrouter/free",
            "api_key_enc": "",
            "account_id": "",
            "base_url": "https://openrouter.ai/api/v1",
        },
        {
            "id": "groq",
            "enabled": False,
            "priority": 3,
            "model": "meta-llama/llama-4-scout-17b-16e-instruct",
            "api_key_enc": "",
            "account_id": "",
            "base_url": "https://api.groq.com/openai/v1",
        },
        {
            "id": "cloudflare",
            "enabled": False,
            "priority": 4,
            "model": "@cf/meta/llama-3.2-11b-vision-instruct",
            "api_key_enc": "",
            "account_id": "",
            "base_url": "https://api.cloudflare.com/client/v4",
        },
        {
            "id": "ollama",
            "enabled": False,
            "priority": 5,
            "model": "llava",
            "api_key_enc": "",
            "account_id": "",
            "base_url": "http://127.0.0.1:11434",
        },
    ]


def default_settings() -> dict[str, Any]:
    return {
        "active_architecture": "hybrid" if _detect_fastembed_installed() else "lightweight",
        "local_device": "auto",
        "max_upload_px": 768,
        "api_rpm_limit": 12,
        "skip_duplicate_ai_calls": True,
        "similarity_threshold": 0.82,
        "duplicate_hamming_threshold": 6,
        "providers": default_providers(),
    }


def _merge_defaults(loaded: dict[str, Any]) -> dict[str, Any]:
    defaults = default_settings()
    merged = {**defaults, **loaded}

    # Ensure all known providers exist in priority order
    existing_by_id = {p.get("id"): p for p in loaded.get("providers", []) if isinstance(p, dict)}
    providers: list[dict[str, Any]] = []
    for dp in default_providers():
        pid = dp["id"]
        if pid in existing_by_id:
            item = {**dp, **existing_by_id[pid]}
        else:
            item = dict(dp)
        providers.append(item)

    providers.sort(key=lambda x: int(x.get("priority", 99)))
    for idx, item in enumerate(providers, start=1):
        item["priority"] = idx
    merged["providers"] = providers

    if merged.get("active_architecture") not in ("lightweight", "hybrid"):
        merged["active_architecture"] = "lightweight"
    if merged.get("local_device") not in ("auto", "gpu", "cpu"):
        merged["local_device"] = "auto"
    if merged.get("max_upload_px") not in (512, 768, 1024):
        merged["max_upload_px"] = 768
    merged["api_rpm_limit"] = max(1, min(120, int(merged.get("api_rpm_limit", 12))))
    merged["similarity_threshold"] = max(0.3, min(0.99, float(merged.get("similarity_threshold", 0.82))))
    merged["duplicate_hamming_threshold"] = max(0, min(16, int(merged.get("duplicate_hamming_threshold", 6))))
    merged["skip_duplicate_ai_calls"] = bool(merged.get("skip_duplicate_ai_calls", True))
    return merged


def load_settings() -> dict[str, Any]:
    ensure_data_dirs()
    with _lock:
        if not SETTINGS_PATH.exists():
            data = default_settings()
            _write_settings_raw(data)
            return data
        try:
            loaded = json.loads(SETTINGS_PATH.read_text(encoding="utf-8"))
            if not isinstance(loaded, dict):
                loaded = {}
        except (OSError, json.JSONDecodeError):
            loaded = {}
        return _merge_defaults(loaded)


def _write_settings_raw(data: dict[str, Any]) -> None:
    ensure_data_dirs()
    tmp_path = SETTINGS_PATH.with_suffix(".json.tmp")
    tmp_path.write_text(json.dumps(data, indent=2, ensure_ascii=False), encoding="utf-8")
    tmp_path.replace(SETTINGS_PATH)
    if os.name != "nt":
        try:
            os.chmod(SETTINGS_PATH, 0o600)
        except OSError:
            pass


def get_masked_settings() -> dict[str, Any]:
    settings = load_settings()
    masked_providers: list[dict[str, Any]] = []
    for p in settings["providers"]:
        raw_key = decrypt_secret(p.get("api_key_enc", ""))
        masked_providers.append(
            {
                "id": p["id"],
                "enabled": bool(p.get("enabled", False)),
                "priority": int(p.get("priority", 99)),
                "model": str(p.get("model", "")),
                "account_id": str(p.get("account_id", "")),
                "base_url": str(p.get("base_url", "")),
                "has_key": bool(raw_key),
                "key_preview": mask_secret(raw_key) if raw_key else "",
            }
        )
    return {
        "active_architecture": settings["active_architecture"],
        "local_device": settings["local_device"],
        "max_upload_px": settings["max_upload_px"],
        "api_rpm_limit": settings["api_rpm_limit"],
        "skip_duplicate_ai_calls": settings["skip_duplicate_ai_calls"],
        "similarity_threshold": settings["similarity_threshold"],
        "duplicate_hamming_threshold": settings["duplicate_hamming_threshold"],
        "providers": masked_providers,
    }


def get_decrypted_providers(only_enabled: bool = False) -> list[dict[str, Any]]:
    settings = load_settings()
    result: list[dict[str, Any]] = []
    for p in sorted(settings["providers"], key=lambda x: int(x.get("priority", 99))):
        if only_enabled and not p.get("enabled", False):
            continue
        item = dict(p)
        item["api_key"] = decrypt_secret(p.get("api_key_enc", ""))
        result.append(item)
    return result


def get_decrypted_provider(provider_id: str) -> dict[str, Any] | None:
    for p in get_decrypted_providers(only_enabled=False):
        if p["id"] == provider_id:
            return p
    return None


def update_settings(payload: dict[str, Any]) -> dict[str, Any]:
    with _lock:
        current = load_settings()
        for key in (
            "active_architecture",
            "local_device",
            "max_upload_px",
            "api_rpm_limit",
            "skip_duplicate_ai_calls",
            "similarity_threshold",
            "duplicate_hamming_threshold",
        ):
            if key in payload and payload[key] is not None:
                current[key] = payload[key]

        if "providers" in payload and isinstance(payload["providers"], list):
            existing_map = {p["id"]: p for p in current["providers"]}
            updated_list: list[dict[str, Any]] = []
            for item in payload["providers"]:
                if not isinstance(item, dict):
                    continue
                pid = item.get("id")
                if pid not in existing_map:
                    continue
                prev = dict(existing_map[pid])
                if "enabled" in item:
                    prev["enabled"] = bool(item["enabled"])
                if "priority" in item:
                    prev["priority"] = int(item["priority"])
                if "model" in item and item["model"] is not None:
                    prev["model"] = str(item["model"]).strip()
                if "account_id" in item and item["account_id"] is not None:
                    prev["account_id"] = str(item["account_id"]).strip()
                if "base_url" in item and item["base_url"] is not None:
                    prev["base_url"] = str(item["base_url"]).strip()

                # Clear key explicitly if requested
                if item.get("clear_key") is True:
                    prev["api_key_enc"] = ""
                else:
                    incoming_key = item.get("api_key")
                    if isinstance(incoming_key, str):
                        cleaned = incoming_key.strip()
                        if cleaned and "••••" not in cleaned and not set(cleaned) == {"•"}:
                            prev["api_key_enc"] = encrypt_secret(cleaned)
                updated_list.append(prev)

            # Keep any provider omitted from payload
            seen_ids = {p["id"] for p in updated_list}
            for pid, prev in existing_map.items():
                if pid not in seen_ids:
                    updated_list.append(prev)
            current["providers"] = updated_list

        merged = _merge_defaults(current)
        _write_settings_raw(merged)
    return get_masked_settings()
