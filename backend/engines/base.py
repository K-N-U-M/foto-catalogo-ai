"""Abstract base class and shared duplicate/clustering helpers for both engines."""

from __future__ import annotations

from abc import ABC, abstractmethod
from collections import defaultdict
from collections.abc import Callable
from typing import Any

import numpy as np

from backend.core.hashing import hamming_distance
from backend.db.repository import PhotoRepository


def _strip_blobs(photo: dict[str, Any]) -> dict[str, Any]:
    out = dict(photo)
    out["has_clip_vec"] = out.get("clip_vec") is not None
    out["has_color_vec"] = out.get("color_vec") is not None
    out.pop("clip_vec", None)
    out.pop("color_vec", None)
    return out


class _UnionFind:
    def __init__(self, n: int) -> None:
        self.parent = list(range(n))

    def find(self, i: int) -> int:
        while self.parent[i] != i:
            self.parent[i] = self.parent[self.parent[i]]
            i = self.parent[i]
        return i

    def union(self, a: int, b: int) -> None:
        ra, rb = self.find(a), self.find(b)
        if ra != rb:
            self.parent[rb] = ra


def find_duplicates_common(
    photos: list[dict[str, Any]], hamming_threshold: int = 6
) -> dict[str, Any]:
    """Compute exact SHA-256 groups and perceptual near-duplicate groups (dHash/pHash)."""
    by_sha: dict[str, list[dict[str, Any]]] = defaultdict(list)
    for p in photos:
        sha = p.get("sha256")
        if sha:
            by_sha[sha].append(p)

    exact_groups: list[dict[str, Any]] = []
    exact_member_ids: set[int] = set()
    for sha, grp in by_sha.items():
        if len(grp) > 1:
            sorted_grp = sorted(
                grp,
                key=lambda x: (
                    int(x.get("width") or 0) * int(x.get("height") or 0),
                    int(x.get("size_bytes") or 0),
                ),
                reverse=True,
            )
            exact_member_ids.update(int(x["id"]) for x in sorted_grp)
            exact_groups.append(
                {
                    "group_key": f"exact_{sha[:12]}",
                    "type": "exact",
                    "sha256": sha,
                    "similarity": 1.0,
                    "count": len(sorted_grp),
                    "photos": [_strip_blobs(x) for x in sorted_grp],
                }
            )

    # Near-duplicates: pick one representative per exact SHA group to avoid noise
    reps: list[dict[str, Any]] = []
    seen_sha: set[str] = set()
    for p in photos:
        sha = p.get("sha256") or ""
        if sha and sha in seen_sha:
            continue
        if sha:
            seen_sha.add(sha)
        if p.get("dhash") or p.get("phash"):
            reps.append(p)

    n = len(reps)
    near_groups: list[dict[str, Any]] = []
    if n > 1 and n <= 5000:
        d_ints = [int(p["dhash"], 16) if p.get("dhash") else 0 for p in reps]
        p_ints = [int(p["phash"], 16) if p.get("phash") else 0 for p in reps]
        uf = _UnionFind(n)
        best_dist: dict[tuple[int, int], int] = {}

        for i in range(n):
            di, pi = d_ints[i], p_ints[i]
            for j in range(i + 1, n):
                dd = (di ^ d_ints[j]).bit_count() if reps[i].get("dhash") and reps[j].get("dhash") else 64
                pd = (pi ^ p_ints[j]).bit_count() if reps[i].get("phash") and reps[j].get("phash") else 64
                min_d = min(dd, pd)
                if min_d <= hamming_threshold:
                    uf.union(i, j)
                    best_dist[(i, j)] = min_d

        comp: dict[int, list[int]] = defaultdict(list)
        for i in range(n):
            comp[uf.find(i)].append(i)

        for root_idx, members in comp.items():
            if len(members) < 2:
                continue
            member_photos = [reps[idx] for idx in members]
            member_photos.sort(
                key=lambda x: (
                    int(x.get("width") or 0) * int(x.get("height") or 0),
                    int(x.get("size_bytes") or 0),
                ),
                reverse=True,
            )
            dists = []
            for a_pos in range(len(members)):
                for b_pos in range(a_pos + 1, len(members)):
                    pair = (min(members[a_pos], members[b_pos]), max(members[a_pos], members[b_pos]))
                    if pair in best_dist:
                        dists.append(best_dist[pair])
            avg_dist = sum(dists) / len(dists) if dists else 0.0
            sim_score = round(max(0.0, 1.0 - (avg_dist / 64.0)), 3)
            near_groups.append(
                {
                    "group_key": f"near_{root_idx}",
                    "type": "near",
                    "avg_hamming": round(avg_dist, 1),
                    "similarity": sim_score,
                    "count": len(member_photos),
                    "photos": [_strip_blobs(x) for x in member_photos],
                }
            )
    elif n > 5000:
        # Bucketed LSH prefix approach for very large collections
        buckets: dict[str, list[int]] = defaultdict(list)
        for idx, p in enumerate(reps):
            dh = p.get("dhash") or ""
            ph = p.get("phash") or ""
            if len(dh) >= 4:
                buckets[f"d1_{dh[:4]}"].append(idx)
                buckets[f"d2_{dh[4:8]}"].append(idx)
            if len(ph) >= 4:
                buckets[f"p1_{ph[:4]}"].append(idx)
        uf = _UnionFind(n)
        for ids in buckets.values():
            if len(ids) > 200 or len(ids) < 2:
                continue
            for a_i in range(len(ids)):
                for b_i in range(a_i + 1, len(ids)):
                    i, j = ids[a_i], ids[b_i]
                    dd = hamming_distance(reps[i].get("dhash"), reps[j].get("dhash"))
                    pd = hamming_distance(reps[i].get("phash"), reps[j].get("phash"))
                    if min(dd, pd) <= hamming_threshold:
                        uf.union(i, j)
        comp = defaultdict(list)
        for i in range(n):
            comp[uf.find(i)].append(i)
        for root_idx, members in comp.items():
            if len(members) < 2:
                continue
            member_photos = [_strip_blobs(reps[idx]) for idx in members]
            near_groups.append(
                {
                    "group_key": f"near_{root_idx}",
                    "type": "near",
                    "avg_hamming": float(hamming_threshold),
                    "similarity": round(max(0.0, 1.0 - (hamming_threshold / 64.0)), 3),
                    "count": len(member_photos),
                    "photos": member_photos,
                }
            )

    exact_groups.sort(key=lambda g: g["count"], reverse=True)
    near_groups.sort(key=lambda g: (-g["similarity"], -g["count"]))

    return {
        "exact_groups": exact_groups,
        "near_groups": near_groups,
        "exact_group_count": len(exact_groups),
        "near_group_count": len(near_groups),
        "exact_duplicate_files": sum(g["count"] - 1 for g in exact_groups),
        "near_duplicate_files": sum(g["count"] - 1 for g in near_groups),
    }


def cluster_from_similarity_matrix(
    photos: list[dict[str, Any]],
    sim_matrix: np.ndarray,
    min_score: float,
    engine_id: str,
) -> list[dict[str, Any]]:
    n = len(photos)
    if n < 2:
        return []
    uf = _UnionFind(n)
    pair_scores: dict[tuple[int, int], float] = {}

    upper_i, upper_j = np.where(np.triu(sim_matrix, k=1) >= min_score)
    for i, j in zip(upper_i.tolist(), upper_j.tolist()):
        uf.union(i, j)
        pair_scores[(i, j)] = float(sim_matrix[i, j])

    comp: dict[int, list[int]] = defaultdict(list)
    for i in range(n):
        comp[uf.find(i)].append(i)

    clusters: list[dict[str, Any]] = []
    for root_idx, members in comp.items():
        if len(members) < 2:
            continue
        scores = []
        for a_p in range(len(members)):
            for b_p in range(a_p + 1, len(members)):
                key = (min(members[a_p], members[b_p]), max(members[a_p], members[b_p]))
                if key in pair_scores:
                    scores.append(pair_scores[key])
        avg_sim = sum(scores) / len(scores) if scores else min_score
        clusters.append(
            {
                "group_key": f"{engine_id}_sim_{root_idx}",
                "engine": engine_id,
                "similarity": round(avg_sim, 3),
                "count": len(members),
                "photos": [_strip_blobs(photos[idx]) for idx in members],
            }
        )
    clusters.sort(key=lambda g: (-g["count"], -g["similarity"]))
    return clusters


class BaseEngine(ABC):
    arch_id: str
    display_name: str

    @abstractmethod
    def index_embeddings(
        self,
        photos: list[dict[str, Any]],
        repo: PhotoRepository,
        progress_cb: Callable[[int, int, str], None] | None = None,
        cancel_check: Callable[[], bool] | None = None,
        pause_wait: Callable[[], None] | None = None,
    ) -> dict[str, Any]:
        """Compute and persist any required local vectors."""

    def find_duplicates(
        self, photos: list[dict[str, Any]], hamming_threshold: int = 6
    ) -> dict[str, Any]:
        return find_duplicates_common(photos, hamming_threshold=hamming_threshold)

    @abstractmethod
    def find_similar_to(
        self,
        target_photo: dict[str, Any],
        all_photos: list[dict[str, Any]],
        top_k: int = 30,
        min_score: float = 0.65,
    ) -> list[dict[str, Any]]:
        """Return similar photos sorted by descending score."""

    @abstractmethod
    def cluster_similar(
        self, all_photos: list[dict[str, Any]], min_score: float = 0.80
    ) -> list[dict[str, Any]]:
        """Cluster photos into similarity groups."""

    @abstractmethod
    def search_photos(
        self,
        query: str,
        folder_id: int | None,
        repo: PhotoRepository,
        top_k: int = 120,
    ) -> list[tuple[int, float]]:
        """Return (photo_id, score) pairs matching query."""
