"""Fast cryptographic, perceptual hashing, and lightweight visual feature vectors."""

from __future__ import annotations

import hashlib
from pathlib import Path

import numpy as np
from PIL import Image

# Precompute 32x32 DCT-II orthonormal cosine matrix for pHash (zero extra deps)
def _build_dct_matrix(n: int = 32) -> np.ndarray:
    idx = np.arange(n, dtype=np.float32)
    mat = np.cos(np.pi * (idx[:, None] * (2.0 * idx[None, :] + 1.0)) / (2.0 * n))
    mat[0, :] *= np.sqrt(1.0 / n)
    mat[1:, :] *= np.sqrt(2.0 / n)
    return mat


_DCT_32 = _build_dct_matrix(32)


def compute_sha256(path: Path, chunk_size: int = 65536) -> str:
    h = hashlib.sha256()
    with open(path, "rb") as f:
        while True:
            chunk = f.read(chunk_size)
            if not chunk:
                break
            h.update(chunk)
    return h.hexdigest()


def _bits_to_hex(bits: np.ndarray) -> str:
    flat = bits.astype(np.uint8).ravel()
    val = 0
    for b in flat:
        val = (val << 1) | int(b)
    hex_len = (len(flat) + 3) // 4
    return f"{val:0{hex_len}x}"


def compute_dhash(img: Image.Image) -> str:
    gray = img.convert("L").resize((9, 8), Image.Resampling.BILINEAR)
    arr = np.asarray(gray, dtype=np.int16)
    diff = arr[:, 1:] > arr[:, :-1]
    return _bits_to_hex(diff)


def compute_phash(img: Image.Image) -> str:
    gray = img.convert("L").resize((32, 32), Image.Resampling.BILINEAR)
    pixels = np.asarray(gray, dtype=np.float32)
    dct = _DCT_32 @ pixels @ _DCT_32.T
    low = dct[:8, :8].copy()
    # Exclude DC component (0, 0) from median calculation
    ac_vals = low.ravel()[1:]
    med = float(np.median(ac_vals))
    bits = low > med
    return _bits_to_hex(bits)


def hamming_distance(hex1: str | None, hex2: str | None) -> int:
    if not hex1 or not hex2:
        return 64
    try:
        x = int(hex1, 16) ^ int(hex2, 16)
        return x.bit_count()
    except ValueError:
        return 64


def compute_color_vector(img: Image.Image) -> np.ndarray:
    """Compute a 64-dim L2-normalized visual descriptor (RGB hist + luminance gradient)."""
    rgb = img.convert("RGB").resize((64, 64), Image.Resampling.BILINEAR)
    arr = np.asarray(rgb, dtype=np.float32)

    r_hist, _ = np.histogram(arr[:, :, 0], bins=16, range=(0.0, 256.0))
    g_hist, _ = np.histogram(arr[:, :, 1], bins=16, range=(0.0, 256.0))
    b_hist, _ = np.histogram(arr[:, :, 2], bins=16, range=(0.0, 256.0))

    gray = 0.299 * arr[:, :, 0] + 0.587 * arr[:, :, 1] + 0.114 * arr[:, :, 2]
    gx = np.diff(gray, axis=1, append=gray[:, -1:])
    gy = np.diff(gray, axis=0, append=gray[-1:, :])
    grad = np.sqrt(gx * gx + gy * gy)
    grad_hist, _ = np.histogram(grad, bins=16, range=(0.0, 180.0))

    vec = np.concatenate([r_hist, g_hist, b_hist, grad_hist]).astype(np.float32)
    norm = float(np.linalg.norm(vec))
    if norm > 1e-8:
        vec /= norm
    return vec
