"""Side-by-side Architecture A vs Architecture B benchmark runner."""

from __future__ import annotations

import os
import time
from collections.abc import Callable
from typing import Any

import numpy as np
import psutil
from PIL import Image, ImageOps

from backend.config import load_settings
from backend.core.hardware import detect_hardware
from backend.core.hashing import compute_color_vector, compute_dhash, compute_phash
from backend.db.repository import PhotoRepository
from backend.engines.base import find_duplicates_common
from backend.engines.hybrid_engine import HybridEngine, is_hybrid_installed
from backend.engines.lightweight_engine import LightweightEngine


def run_benchmark(
    repo: PhotoRepository,
    folder_id: int,
    sample_size: int = 25,
    progress_cb: Callable[[int, int, str], None] | None = None,
) -> dict[str, Any]:
    folder = repo.get_folder(folder_id)
    if not folder:
        raise ValueError("Carpeta no encontrada en el catálogo.")
    all_photos = repo.get_folder_photos(folder_id, include_vectors=True)
    if not all_photos:
        raise ValueError("La carpeta seleccionada no tiene fotos escaneadas.")

    sample = [p for p in all_photos if os.path.exists(p["path"])][:sample_size]
    if not sample:
        raise ValueError("No se encontraron archivos accesibles en disco para el benchmark.")

    n = len(sample)
    settings = load_settings()
    hw = detect_hardware(settings.get("local_device", "auto"))
    proc = psutil.Process(os.getpid())

    # ---------- Architecture A (Ultraligera) ----------
    if progress_cb:
        progress_cb(1, 3, "Evaluando Arquitectura A (Ultraligera)...")

    ram_before_a = proc.memory_info().rss / (1024**2)
    proc.cpu_percent(interval=None)
    t0_a = time.perf_counter()

    temp_photos_a: list[dict[str, Any]] = []
    for p in sample:
        try:
            with Image.open(p["path"]) as raw:
                img = ImageOps.exif_transpose(raw)
                dh = compute_dhash(img)
                ph = compute_phash(img)
                cv = compute_color_vector(img)
            item = dict(p)
            item["dhash"] = dh
            item["phash"] = ph
            item["color_vec"] = cv.tobytes()
            temp_photos_a.append(item)
        except Exception:
            continue

    dups_a = find_duplicates_common(temp_photos_a, hamming_threshold=6)
    lw_engine = LightweightEngine()
    clusters_a = lw_engine.cluster_similar(temp_photos_a, min_score=0.78)
    elapsed_a = max(0.001, time.perf_counter() - t0_a)
    cpu_a = proc.cpu_percent(interval=None)
    ram_after_a = proc.memory_info().rss / (1024**2)

    arch_a = {
        "status": "ok",
        "name": "Arquitectura A — Ultraligera",
        "execution_provider": "CPU (NumPy + Pillow)",
        "sample_processed": len(temp_photos_a),
        "model_load_sec": 0.0,
        "inference_sec": round(elapsed_a, 3),
        "total_sec": round(elapsed_a, 3),
        "photos_per_sec": round(len(temp_photos_a) / elapsed_a, 2),
        "ram_delta_mb": round(max(0.0, ram_after_a - ram_before_a), 1),
        "cpu_percent": round(cpu_a, 1),
        "exact_dup_groups": dups_a["exact_group_count"],
        "near_dup_groups": dups_a["near_group_count"],
        "similarity_clusters": len(clusters_a),
        "offline_semantic_search": False,
        "offline_zero_shot": False,
        "api_calls_for_search": "Depende de etiquetado API previo",
    }

    # ---------- Architecture B (Híbrida ONNX CLIP) ----------
    if progress_cb:
        progress_cb(2, 3, "Evaluando Arquitectura B (Híbrida ONNX CLIP)...")

    if not is_hybrid_installed():
        arch_b: dict[str, Any] = {
            "status": "not_installed",
            "name": "Arquitectura B — Híbrida (ONNX CLIP)",
            "message": (
                "Motor ONNX CLIP (fastembed) no instalado en este entorno. "
                "Ejecuta instalar_windows.bat con la opción [2] (CPU i7) o [3] (GPU DirectML) para medirla en tu equipo."
            ),
            "execution_provider": "No disponible",
            "sample_processed": 0,
            "model_load_sec": None,
            "inference_sec": None,
            "total_sec": None,
            "photos_per_sec": None,
            "ram_delta_mb": None,
            "cpu_percent": None,
            "similarity_clusters": None,
            "offline_semantic_search": True,
            "offline_zero_shot": True,
            "api_calls_for_search": "0 llamadas API (búsqueda visual local)",
        }
    else:
        ram_before_b = proc.memory_info().rss / (1024**2)
        proc.cpu_percent(interval=None)
        hybrid = HybridEngine()
        t0_load = time.perf_counter()
        try:
            hybrid._ensure_image_model()
            load_sec = time.perf_counter() - t0_load

            t0_inf = time.perf_counter()
            paths = [p["path"] for p in sample]
            vecs = hybrid.embed_images_raw(paths, batch_size=min(16, len(paths)))
            temp_photos_b = []
            for p, v in zip(sample, vecs):
                item = dict(p)
                item["clip_vec"] = np.asarray(v, dtype=np.float32).tobytes()
                temp_photos_b.append(item)
            clusters_b = hybrid.cluster_similar(temp_photos_b, min_score=0.80)
            inf_sec = max(0.001, time.perf_counter() - t0_inf)
            total_b = load_sec + inf_sec
            cpu_b = proc.cpu_percent(interval=None)
            ram_after_b = proc.memory_info().rss / (1024**2)

            arch_b = {
                "status": "ok",
                "name": "Arquitectura B — Híbrida (ONNX CLIP)",
                "execution_provider": hybrid.active_provider_name(),
                "sample_processed": len(temp_photos_b),
                "model_load_sec": round(load_sec, 3),
                "inference_sec": round(inf_sec, 3),
                "total_sec": round(total_b, 3),
                "photos_per_sec": round(len(temp_photos_b) / inf_sec, 2),
                "ram_delta_mb": round(max(0.0, ram_after_b - ram_before_b), 1),
                "cpu_percent": round(cpu_b, 1),
                "exact_dup_groups": dups_a["exact_group_count"],
                "near_dup_groups": dups_a["near_group_count"],
                "similarity_clusters": len(clusters_b),
                "offline_semantic_search": True,
                "offline_zero_shot": True,
                "api_calls_for_search": "0 llamadas API (búsqueda visual local)",
            }
        except Exception as exc:
            arch_b = {
                "status": "error",
                "name": "Arquitectura B — Híbrida (ONNX CLIP)",
                "message": f"Fallo al ejecutar la Arquitectura B: {exc}",
                "execution_provider": hybrid.active_provider_name(),
                "sample_processed": 0,
                "model_load_sec": None,
                "inference_sec": None,
                "total_sec": None,
                "photos_per_sec": None,
                "ram_delta_mb": None,
                "cpu_percent": None,
                "similarity_clusters": None,
                "offline_semantic_search": True,
                "offline_zero_shot": True,
                "api_calls_for_search": "0 llamadas API (búsqueda visual local)",
            }

    # ---------- Recommendation ----------
    if arch_b["status"] != "ok":
        recommendation = (
            f"Arquitectura A (Ultraligera) procesó {arch_a['sample_processed']} fotos en "
            f"{arch_a['total_sec']} s ({arch_a['photos_per_sec']} fotos/s). "
            "Para obtener una comparativa completa con tu hardware, instala también el motor Híbrido (B)."
        )
    else:
        ratio = arch_b["inference_sec"] / max(0.001, arch_a["inference_sec"])
        est_1000_b = round(1000.0 / max(0.01, arch_b["photos_per_sec"]), 0)
        if arch_b["photos_per_sec"] >= 3.0:
            recommendation = (
                f"Recomendada: Arquitectura B (Híbrida) usando {arch_b['execution_provider']}. "
                f"Procesó {arch_b['photos_per_sec']} fotos/s (~{int(est_1000_b)} s por cada 1.000 fotos tras la carga inicial), "
                "dándote búsqueda semántica y agrupación por similitud superiores sin gastar cuotas de API."
            )
        else:
            recommendation = (
                f"Equilibrio ajustado: Arquitectura A es ~{ratio:.1f}× más rápida "
                f"({arch_a['photos_per_sec']} vs {arch_b['photos_per_sec']} fotos/s en {arch_b['execution_provider']}). "
                "Si priorizas velocidad inmediata usa A; si quieres buscar por contenido sin agotar APIs y no te importa esperar "
                f"~{int(est_1000_b)} s por cada 1.000 fotos en el primer indexado, elige B."
            )

    run_id = repo.save_benchmark_run(
        folder_path=folder["path"],
        sample_size=n,
        arch_a=arch_a,
        arch_b=arch_b,
        hardware=hw,
        recommendation=recommendation,
    )

    if progress_cb:
        progress_cb(3, 3, "Comparativa finalizada")

    return {
        "id": run_id,
        "folder_path": folder["path"],
        "sample_size": n,
        "arch_a": arch_a,
        "arch_b": arch_b,
        "hardware": hw,
        "recommendation": recommendation,
    }
