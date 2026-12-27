"""Architecture A — Ultraligera (zero neural weights, fast hashing + color/gradient + FTS5)."""

from __future__ import annotations

from collections.abc import Callable
from typing import Any

import numpy as np

from backend.core.hashing import hamming_distance
from backend.db.repository import PhotoRepository
from backend.engines.base import (
    BaseEngine,
    _strip_blobs,
    cluster_from_similarity_matrix,
)


def _decode_color_vec(blob: bytes | None) -> np.ndarray | None:
    if not blob:
        return None
    vec = np.frombuffer(blob, dtype=np.float32)
    if vec.size != 64:
        return None
    return vec


def _tag_set(photo: dict[str, Any]) -> set[str]:
    out = set()
    cat = (photo.get("ai_category") or "").strip().lower()
    if cat:
        out.add(f"cat:{cat}")
    for t in photo.get("ai_tags_list") or []:
        if t:
            out.add(str(t).strip().lower())
    return out


class LightweightEngine(BaseEngine):
    arch_id = "lightweight"
    display_name = "Arquitectura A — Ultraligera"

    def index_embeddings(
        self,
        photos: list[dict[str, Any]],
        repo: PhotoRepository,
        progress_cb: Callable[[int, int, str], None] | None = None,
        cancel_check: Callable[[], bool] | None = None,
        pause_wait: Callable[[], None] | None = None,
    ) -> dict[str, Any]:
        # Color/gradient descriptors are already created during folder scan
        return {
            "engine": self.arch_id,
            "indexed": 0,
            "skipped": len(photos),
            "note": "Las huellas visuales ligeras ya se calcularon durante el escaneo.",
        }

    def _pairwise_score(self, a: dict[str, Any], b: dict[str, Any], color_cos: float) -> float:
        d_dist = hamming_distance(a.get("dhash"), b.get("dhash"))
        p_dist = hamming_distance(a.get("phash"), b.get("phash"))
        hash_sim = 1.0 - (min(d_dist, p_dist) / 64.0)

        tags_a = _tag_set(a)
        tags_b = _tag_set(b)
        if tags_a and tags_b:
            jaccard = len(tags_a & tags_b) / max(1, len(tags_a | tags_b))
            return 0.50 * max(0.0, color_cos) + 0.30 * hash_sim + 0.20 * jaccard
        return 0.62 * max(0.0, color_cos) + 0.38 * hash_sim

    def find_similar_to(
        self,
        target_photo: dict[str, Any],
        all_photos: list[dict[str, Any]],
        top_k: int = 30,
        min_score: float = 0.65,
    ) -> list[dict[str, Any]]:
        t_id = int(target_photo["id"])
        t_vec = _decode_color_vec(target_photo.get("color_vec"))
        scored: list[dict[str, Any]] = []
        for p in all_photos:
            if int(p["id"]) == t_id:
                continue
            p_vec = _decode_color_vec(p.get("color_vec"))
            color_cos = float(np.dot(t_vec, p_vec)) if (t_vec is not None and p_vec is not None) else 0.0
            score = self._pairwise_score(target_photo, p, color_cos)
            if score >= min_score:
                item = _strip_blobs(p)
                item["similarity_score"] = round(score, 3)
                item["similarity_engine"] = self.arch_id
                scored.append(item)
        scored.sort(key=lambda x: x["similarity_score"], reverse=True)
        return scored[:top_k]

    def cluster_similar(
        self, all_photos: list[dict[str, Any]], min_score: float = 0.80
    ) -> list[dict[str, Any]]:
        # Cap dense matrix size to keep RAM comfortable on thousands of photos
        subset = all_photos[:2500]
        n = len(subset)
        if n < 2:
            return []

        mat = np.zeros((n, 64), dtype=np.float32)
        valid_mask = np.zeros(n, dtype=bool)
        for i, p in enumerate(subset):
            vec = _decode_color_vec(p.get("color_vec"))
            if vec is not None:
                mat[i] = vec
                valid_mask[i] = True

        color_sim = np.clip(mat @ mat.T, 0.0, 1.0)
        tag_sets = [_tag_set(p) for p in subset]
        d_ints = [int(p["dhash"], 16) if p.get("dhash") else None for p in subset]
        p_ints = [int(p["phash"], 16) if p.get("phash") else None for p in subset]

        # Build refined matrix only on candidate pairs that have decent color overlap
        sim = np.zeros((n, n), dtype=np.float32)
        cand_thresh = max(0.35, min_score - 0.35)
        ci, cj = np.where(np.triu(color_sim, k=1) >= cand_thresh)
        for i, j in zip(ci.tolist(), cj.tolist()):
            if not (valid_mask[i] and valid_mask[j]):
                continue
            di, dj = d_ints[i], d_ints[j]
            pi, pj = p_ints[i], p_ints[j]
            d_dist = (di ^ dj).bit_count() if (di is not None and dj is not None) else 64
            p_dist = (pi ^ pj).bit_count() if (pi is not None and pj is not None) else 64
            hash_sim = 1.0 - (min(d_dist, p_dist) / 64.0)
            ta, tb = tag_sets[i], tag_sets[j]
            if ta and tb:
                jacc = len(ta & tb) / max(1, len(ta | tb))
                score = 0.50 * float(color_sim[i, j]) + 0.30 * hash_sim + 0.20 * jacc
            else:
                score = 0.62 * float(color_sim[i, j]) + 0.38 * hash_sim
            if score >= min_score:
                sim[i, j] = score
                sim[j, i] = score

        return cluster_from_similarity_matrix(subset, sim, min_score=min_score, engine_id=self.arch_id)

    def search_photos(
        self,
        query: str,
        folder_id: int | None,
        repo: PhotoRepository,
        top_k: int = 120,
    ) -> list[tuple[int, float]]:
        return repo.fts_search_ids(query, folder_id=folder_id, limit=top_k)
