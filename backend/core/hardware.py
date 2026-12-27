"""Hardware probe and ONNX Runtime execution provider detection."""

from __future__ import annotations

import importlib.util
import os
import platform
from typing import Any

import psutil


def _get_cpu_brand() -> str:
    proc = platform.processor() or ""
    if proc:
        return proc
    if os.name == "posix" and os.path.exists("/proc/cpuinfo"):
        try:
            with open("/proc/cpuinfo", encoding="utf-8", errors="ignore") as f:
                for line in f:
                    if "model name" in line:
                        return line.split(":", 1)[1].strip()
        except OSError:
            pass
    return platform.machine() or "Desconocido"


def get_onnx_providers() -> list[str]:
    if importlib.util.find_spec("onnxruntime") is None:
        return []
    try:
        import onnxruntime as ort

        return list(ort.get_available_providers())
    except Exception:
        return []


def select_execution_provider(local_device: str = "auto") -> list[str]:
    available = get_onnx_providers()
    if not available:
        return ["CPUExecutionProvider"]

    if local_device == "cpu":
        return ["CPUExecutionProvider"]

    preferred_gpu: list[str] = []
    if "DmlExecutionProvider" in available:
        preferred_gpu.append("DmlExecutionProvider")
    if "CUDAExecutionProvider" in available:
        preferred_gpu.append("CUDAExecutionProvider")

    if local_device == "gpu" and preferred_gpu:
        return preferred_gpu + ["CPUExecutionProvider"]
    if local_device == "auto" and preferred_gpu:
        return preferred_gpu + ["CPUExecutionProvider"]
    return ["CPUExecutionProvider"]


def detect_hardware(local_device: str = "auto") -> dict[str, Any]:
    mem = psutil.virtual_memory()
    fastembed_installed = importlib.util.find_spec("fastembed") is not None
    onnx_providers = get_onnx_providers()
    gpu_available = any(
        p in onnx_providers for p in ("DmlExecutionProvider", "CUDAExecutionProvider")
    )
    selected_chain = select_execution_provider(local_device)
    active_provider = selected_chain[0] if selected_chain else "CPUExecutionProvider"

    ram_total_gb = round(mem.total / (1024**3), 1)
    ram_avail_gb = round(mem.available / (1024**3), 1)
    physical = psutil.cpu_count(logical=False) or 1
    logical = psutil.cpu_count(logical=True) or physical

    if not fastembed_installed:
        recommendation = (
            "Solo tienes instalada la Arquitectura Ultraligera (A). "
            "Para comparar también la Arquitectura Híbrida (B) en local, ejecuta instalar_windows.bat "
            "eligiendo la opción [2] (CPU i7) o [3] (GPU DirectML)."
        )
    elif gpu_available and active_provider in ("DmlExecutionProvider", "CUDAExecutionProvider"):
        recommendation = (
            f"Aceleración GPU disponible ({active_provider}) con {ram_total_gb} GB de RAM: "
            "la Arquitectura Híbrida (B) debería ofrecer similitud y búsqueda semántica local ágiles; "
            "ejecuta el comparador para confirmar si tu GPU supera a la CPU en velocidad."
        )
    elif ram_total_gb >= 8 and logical >= 4:
        recommendation = (
            f"Procesador con {physical} núcleos físicos ({logical} hilos) y {ram_total_gb} GB de RAM sin GPU ONNX activa. "
            "Ambas arquitecturas son viables: Ultraligera (A) será casi instantánea; "
            "Híbrida (B) funcionará en CPU y te ahorrará cuotas de API al buscar por contenido."
        )
    else:
        recommendation = (
            f"Equipo modesto ({logical} hilos, {ram_total_gb} GB de RAM). "
            "La Arquitectura Ultraligera (A) será más fluida; usa Híbrida (B) solo con lotes pequeños."
        )

    return {
        "os": f"{platform.system()} {platform.release()}",
        "os_is_windows": os.name == "nt",
        "cpu_info": _get_cpu_brand(),
        "cpu_cores_physical": physical,
        "cpu_cores_logical": logical,
        "ram_total_gb": ram_total_gb,
        "ram_available_gb": ram_avail_gb,
        "hybrid_engine_installed": fastembed_installed,
        "onnx_providers": onnx_providers,
        "gpu_acceleration_available": gpu_available,
        "active_execution_provider": active_provider,
        "local_device_setting": local_device,
        "recommendation": recommendation,
    }
