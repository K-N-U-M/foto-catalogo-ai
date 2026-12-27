"""Architecture B — Híbrida (local ONNX CLIP multimodal embeddings + FTS5 fusion + zero-shot)."""

from __future__ import annotations

import importlib.util
import threading
from collections.abc import Callable
from typing import Any

import numpy as np

from backend.config import load_settings
from backend.core.file_ops import slugify_text
from backend.core.hardware import select_execution_provider
from backend.db.repository import PhotoRepository
from backend.engines.base import (
    BaseEngine,
    _strip_blobs,
    cluster_from_similarity_matrix,
)
from backend.engines.lightweight_engine import LightweightEngine

CLIP_IMAGE_MODEL = "Qdrant/clip-ViT-B-32-vision"
CLIP_TEXT_MODEL = "Qdrant/clip-ViT-B-32-text"

# Curated bilingual zero-shot categories for offline categorization without API keys
ZERO_SHOT_CATEGORIES: list[tuple[str, str]] = [
    ("Familia y Personas", "a photo of family, people, portrait, friends smiling"),
    ("Viajes y Paisajes", "a scenic travel landscape photo of mountains, beach, ocean or sunset"),
    ("Mascotas y Animales", "a photo of a pet, dog, cat, bird or wild animal"),
    ("Comida y Bebida", "a photo of food, meal, restaurant dish, dessert or drink"),
    ("Documentos y Texto", "a photo of a paper document, receipt, invoice, book page or text"),
    ("Naturaleza y Plantas", "a photo of nature, flowers, forest, trees or plants"),
    ("Vehículos", "a photo of a car, motorcycle, bicycle, airplane, boat or train"),
    ("Arquitectura y Ciudad", "a photo of city streets, buildings, bridge, architecture or interior room"),
    ("Capturas y Pantallas", "a computer screenshot, phone screen, software interface or chart"),
    ("Eventos y Celebraciones", "a photo of a party, wedding, birthday cake, concert or celebration"),
    ("Deporte", "a photo of sports, gym, running, football, cycling or hiking"),
    ("Objetos", "a close-up photo of an everyday object, gadget or product"),
]

# Compact Spanish -> English visual concept booster for CLIP text queries
_ES_TO_EN_VISUAL: dict[str, str] = {
    "perro": "dog",
    "perros": "dogs",
    "cachorro": "puppy dog",
    "gato": "cat",
    "gatos": "cats",
    "playa": "beach sand ocean",
    "mar": "sea ocean water",
    "montaña": "mountain",
    "montana": "mountain",
    "nieve": "snow winter",
    "bosque": "forest trees",
    "coche": "car vehicle",
    "auto": "car vehicle",
    "moto": "motorcycle",
    "bici": "bicycle",
    "bicicleta": "bicycle",
    "avion": "airplane",
    "avión": "airplane",
    "comida": "food meal",
    "cena": "dinner food",
    "restaurante": "restaurant meal",
    "cafe": "coffee",
    "café": "coffee",
    "familia": "family people",
    "personas": "people group",
    "gente": "people crowd",
    "niño": "child kid",
    "nino": "child kid",
    "bebe": "baby",
    "bebé": "baby",
    "retrato": "portrait face",
    "atardecer": "sunset sky",
    "noche": "night dark lights",
    "ciudad": "city street buildings",
    "calle": "street",
    "edificio": "building architecture",
    "casa": "house home interior",
    "flores": "flowers",
    "flor": "flower",
    "planta": "plant",
    "factura": "invoice receipt document text",
    "recibo": "receipt document",
    "documento": "paper document text",
    "texto": "text page",
    "captura": "screenshot screen",
    "pantalla": "screen computer",
    "boda": "wedding celebration",
    "fiesta": "party celebration",
    "cumpleaños": "birthday cake party",
    "cumpleanos": "birthday cake party",
    "deporte": "sports",
    "futbol": "soccer football",
    "fútbol": "soccer football",
    "pajaro": "bird",
    "pájaro": "bird",
    "barco": "boat ship",
    "tren": "train",
    "rio": "river water",
    "río": "river water",
    "lago": "lake water",
    "cielo": "sky clouds",
    "lluvia": "rain",
    "sol": "sun sunny",
    "gato negro": "black cat",
    "coche rojo": "red car",
}


def is_hybrid_installed() -> bool:
    return importlib.util.find_spec("fastembed") is not None


def _normalize_vec(vec: np.ndarray) -> np.ndarray:
    v = np.asarray(vec, dtype=np.float32).ravel()
    norm = float(np.linalg.norm(v))
    if norm > 1e-8:
        v = v / norm
    return v


def _decode_clip_vec(blob: bytes | None) -> np.ndarray | None:
    if not blob:
        return None
    v = np.frombuffer(blob, dtype=np.float32)
    if v.size != 512:
        return None
    return v


def _expand_query_for_clip(query: str) -> str:
    q = (query or "").strip()
    lower = q.lower()
    extras: list[str] = []
    if lower in _ES_TO_EN_VISUAL:
        extras.append(_ES_TO_EN_VISUAL[lower])
    else:
        for tok in lower.split():
            clean = tok.strip(".,;:!?¿¡()[]{}")
            if clean in _ES_TO_EN_VISUAL:
                extras.append(_ES_TO_EN_VISUAL[clean])
    if extras:
        return f"a photo of {' '.join(extras)} ({q})"
    return f"a photo of {q}"


class HybridEngine(BaseEngine):
    arch_id = "hybrid"
    display_name = "Arquitectura B — Híbrida (ONNX CLIP)"

    def __init__(self) -> None:
        self._lock = threading.RLock()
        self._img_model: Any = None
        self._txt_model: Any = None
        self._loaded_provider: str = ""
        self._category_matrix: np.ndarray | None = None
        self._fallback = LightweightEngine()

    def _get_provider_chain(self) -> list[str]:
        device = load_settings().get("local_device", "auto")
        return select_execution_provider(device)

    def _ensure_image_model(self) -> Any:
        if not is_hybrid_installed():
            raise RuntimeError(
                "El motor Híbrido (fastembed) no está instalado. "
                "Ejecuta instalar_windows.bat y elige la opción [2] (CPU i7) o [3] (GPU DirectML)."
            )
        with self._lock:
            chain = self._get_provider_chain()
            desired = chain[0]
            if self._img_model is not None and self._loaded_provider == desired:
                return self._img_model
            from fastembed import ImageEmbedding

            try:
                self._img_model = ImageEmbedding(
                    model_name=CLIP_IMAGE_MODEL, providers=chain
                )
                self._loaded_provider = desired
            except Exception:
                # Safe fallback to CPU if DirectML/CUDA fails on older drivers
                self._img_model = ImageEmbedding(
                    model_name=CLIP_IMAGE_MODEL, providers=["CPUExecutionProvider"]
                )
                self._loaded_provider = "CPUExecutionProvider"
            return self._img_model

    def _ensure_text_model(self) -> Any:
        if not is_hybrid_installed():
            raise RuntimeError(
                "El motor Híbrido (fastembed) no está instalado."
            )
        with self._lock:
            chain = self._get_provider_chain()
            if self._txt_model is not None:
                return self._txt_model
            from fastembed import TextEmbedding

            try:
                self._txt_model = TextEmbedding(
                    model_name=CLIP_TEXT_MODEL, providers=chain
                )
            except Exception:
                self._txt_model = TextEmbedding(
                    model_name=CLIP_TEXT_MODEL, providers=["CPUExecutionProvider"]
                )
            return self._txt_model

    def active_provider_name(self) -> str:
        return self._loaded_provider or self._get_provider_chain()[0]

    def embed_images_raw(
        self, image_paths: list[str], batch_size: int = 16
    ) -> list[np.ndarray]:
        model = self._ensure_image_model()
        vectors = list(model.embed(image_paths, batch_size=batch_size))
        return [_normalize_vec(v) for v in vectors]

    def embed_text(self, text: str) -> np.ndarray:
        model = self._ensure_text_model()
        vec = next(iter(model.embed([text])))
        return _normalize_vec(vec)

    def index_embeddings(
        self,
        photos: list[dict[str, Any]],
        repo: PhotoRepository,
        progress_cb: Callable[[int, int, str], None] | None = None,
        cancel_check: Callable[[], bool] | None = None,
        pause_wait: Callable[[], None] | None = None,
        batch_size: int = 16,
    ) -> dict[str, Any]:
        missing = [p for p in photos if p.get("clip_vec") is None]
        if not missing:
            return {
                "engine": self.arch_id,
                "indexed": 0,
                "skipped": len(photos),
                "provider": self.active_provider_name(),
            }

        model = self._ensure_image_model()
        indexed = 0
        errors = 0
        total = len(missing)

        for start in range(0, total, batch_size):
            if cancel_check and cancel_check():
                break
            if pause_wait:
                pause_wait()

            batch = missing[start : start + batch_size]
            paths = [p["path"] for p in batch]
            try:
                vecs = list(model.embed(paths, batch_size=len(paths)))
                for p, vec in zip(batch, vecs):
                    norm_vec = _normalize_vec(vec)
                    repo.update_clip_vec(int(p["id"]), norm_vec.tobytes())
                    p["clip_vec"] = norm_vec.tobytes()
                    indexed += 1
            except Exception:
                # Retry one-by-one so a single corrupted image doesn't stall the batch
                for p in batch:
                    try:
                        vec = next(iter(model.embed([p["path"]])))
                        norm_vec = _normalize_vec(vec)
                        repo.update_clip_vec(int(p["id"]), norm_vec.tobytes())
                        p["clip_vec"] = norm_vec.tobytes()
                        indexed += 1
                    except Exception:
                        errors += 1

            if progress_cb:
                done = min(total, start + len(batch))
                progress_cb(done, total, batch[-1]["filename"])

        return {
            "engine": self.arch_id,
            "indexed": indexed,
            "skipped": len(photos) - total,
            "errors": errors,
            "provider": self._loaded_provider,
        }

    def _ensure_category_matrix(self) -> np.ndarray:
        if self._category_matrix is None:
            model = self._ensure_text_model()
            prompts = [en_prompt for _, en_prompt in ZERO_SHOT_CATEGORIES]
            vecs = [_normalize_vec(v) for v in model.embed(prompts)]
            self._category_matrix = np.vstack(vecs).astype(np.float32)
        return self._category_matrix

    def classify_locally_zero_shot(
        self,
        photos: list[dict[str, Any]],
        repo: PhotoRepository,
        force: bool = False,
        progress_cb: Callable[[int, int, str], None] | None = None,
        cancel_check: Callable[[], bool] | None = None,
    ) -> dict[str, Any]:
        # First ensure CLIP embeddings exist
        self.index_embeddings(
            photos, repo, progress_cb=progress_cb, cancel_check=cancel_check
        )
        cat_mat = self._ensure_category_matrix()
        classified = 0
        total = len(photos)

        for idx, p in enumerate(photos, start=1):
            if cancel_check and cancel_check():
                break
            if not force and p.get("ai_analyzed_at"):
                continue
            vec = _decode_clip_vec(p.get("clip_vec"))
            if vec is None:
                continue
            scores = cat_mat @ vec
            best_idx = int(np.argmax(scores))
            second_idx = int(np.argsort(scores)[-2])
            category = ZERO_SHOT_CATEGORIES[best_idx][0]
            alt_cat = ZERO_SHOT_CATEGORIES[second_idx][0]
            conf = float(scores[best_idx])
            repo.update_ai_metadata(
                photo_id=int(p["id"]),
                category=category,
                title=f"{category} (local)",
                description=f"Clasificada automáticamente en local con CLIP ({int(conf*100)}% afinidad relativa). Segunda opción: {alt_cat}.",
                tags=[category.lower(), "clip-local"],
                slug=slugify_text(f"{category}-{Path_stem(p['filename'])}"),
                provider="clip-local",
            )
            classified += 1
            if progress_cb:
                progress_cb(idx, total, p["filename"])

        return {"classified": classified, "provider": "clip-local"}

    def find_similar_to(
        self,
        target_photo: dict[str, Any],
        all_photos: list[dict[str, Any]],
        top_k: int = 30,
        min_score: float = 0.65,
    ) -> list[dict[str, Any]]:
        t_vec = _decode_clip_vec(target_photo.get("clip_vec"))
        if t_vec is None:
            return self._fallback.find_similar_to(
                target_photo, all_photos, top_k=top_k, min_score=min_score
            )
        t_id = int(target_photo["id"])
        scored: list[dict[str, Any]] = []
        for p in all_photos:
            if int(p["id"]) == t_id:
                continue
            p_vec = _decode_clip_vec(p.get("clip_vec"))
            if p_vec is None:
                continue
            sim = float(np.dot(t_vec, p_vec))
            if sim >= min_score:
                item = _strip_blobs(p)
                item["similarity_score"] = round(sim, 3)
                item["similarity_engine"] = self.arch_id
                scored.append(item)
        scored.sort(key=lambda x: x["similarity_score"], reverse=True)
        return scored[:top_k]

    def cluster_similar(
        self, all_photos: list[dict[str, Any]], min_score: float = 0.80
    ) -> list[dict[str, Any]]:
        embedded = [p for p in all_photos if _decode_clip_vec(p.get("clip_vec")) is not None]
        if len(embedded) < 2:
            return self._fallback.cluster_similar(all_photos, min_score=min_score)

        subset = embedded[:3000]
        mat = np.vstack([_decode_clip_vec(p["clip_vec"]) for p in subset]).astype(np.float32)
        sim_matrix = np.clip(mat @ mat.T, 0.0, 1.0)
        return cluster_from_similarity_matrix(
            subset, sim_matrix, min_score=min_score, engine_id=self.arch_id
        )

    def search_photos(
        self,
        query: str,
        folder_id: int | None,
        repo: PhotoRepository,
        top_k: int = 120,
    ) -> list[tuple[int, float]]:
        fts_hits = dict(repo.fts_search_ids(query, folder_id=folder_id, limit=top_k * 2))
        if not is_hybrid_installed():
            return sorted(fts_hits.items(), key=lambda x: x[1], reverse=True)[:top_k]

        if folder_id is not None:
            photos = repo.get_folder_photos(folder_id, include_vectors=True)
        else:
            photos = []
            for f in repo.list_folders():
                photos.extend(repo.get_folder_photos(int(f["id"]), include_vectors=True))

        embedded = [p for p in photos if _decode_clip_vec(p.get("clip_vec")) is not None]
        if not embedded:
            return sorted(fts_hits.items(), key=lambda x: x[1], reverse=True)[:top_k]

        try:
            q_expanded = _expand_query_for_clip(query)
            q_vec = self.embed_text(q_expanded)
            mat = np.vstack([_decode_clip_vec(p["clip_vec"]) for p in embedded]).astype(np.float32)
            raw_sims = mat @ q_vec
        except Exception:
            return sorted(fts_hits.items(), key=lambda x: x[1], reverse=True)[:top_k]

        # Normalize CLIP cosine similarities (typically ~0.16..0.34 for ViT-B/32)
        combined: dict[int, float] = {}
        min_s = float(np.min(raw_sims)) if raw_sims.size else 0.0
        max_s = float(np.max(raw_sims)) if raw_sims.size else 1.0
        span = max(0.05, max_s - min_s)

        for p, sim in zip(embedded, raw_sims.tolist()):
            pid = int(p["id"])
            # Require reasonable visual relevance before keeping non-FTS matches
            norm_clip = max(0.0, min(1.0, (sim - min_s) / span))
            fts_score = fts_hits.get(pid, 0.0)
            if fts_score > 0:
                combined[pid] = round(0.55 * fts_score + 0.45 * norm_clip, 4)
            elif sim >= 0.21 or norm_clip >= 0.65:
                combined[pid] = round(norm_clip * 0.85, 4)

        for pid, fts_score in fts_hits.items():
            if pid not in combined:
                combined[pid] = round(fts_score * 0.9, 4)

        return sorted(combined.items(), key=lambda x: x[1], reverse=True)[:top_k]


def Path_stem(filename: str) -> str:
    return filename.rsplit(".", 1)[0] if "." in filename else filename
