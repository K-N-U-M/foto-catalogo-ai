/** Pure-browser SHA-256, dHash, DCT pHash, 64d color/gradient vector, and thumbnailing. */

function buildDctMatrix(n = 32) {
  const mat = new Array(n);
  const scale0 = Math.sqrt(1 / n);
  const scaleN = Math.sqrt(2 / n);
  for (let k = 0; k < n; k++) {
    const row = new Float32Array(n);
    const scale = k === 0 ? scale0 : scaleN;
    for (let i = 0; i < n; i++) {
      row[i] = scale * Math.cos((Math.PI * k * (2 * i + 1)) / (2 * n));
    }
    mat[k] = row;
  }
  return mat;
}

const DCT_32 = buildDctMatrix(32);

export async function computeSha256(arrayBuffer) {
  const hashBuf = await crypto.subtle.digest("SHA-256", arrayBuffer);
  const bytes = new Uint8Array(hashBuf);
  let out = "";
  for (let i = 0; i < bytes.length; i++) {
    out += bytes[i].toString(16).padStart(2, "0");
  }
  return out;
}

function bitsToHex(bits) {
  let hex = "";
  for (let i = 0; i < bits.length; i += 4) {
    const nibble =
      ((bits[i] ? 1 : 0) << 3) |
      ((bits[i + 1] ? 1 : 0) << 2) |
      ((bits[i + 2] ? 1 : 0) << 1) |
      (bits[i + 3] ? 1 : 0);
    hex += nibble.toString(16);
  }
  return hex;
}

export function hammingDistance(hex1, hex2) {
  if (!hex1 || !hex2 || hex1.length !== hex2.length) return 64;
  let dist = 0;
  for (let i = 0; i < hex1.length; i++) {
    let x = parseInt(hex1[i], 16) ^ parseInt(hex2[i], 16);
    while (x) {
      dist += x & 1;
      x >>= 1;
    }
  }
  return dist;
}

export function dotProduct(a, b) {
  if (!a || !b || a.length !== b.length) return 0;
  let sum = 0;
  for (let i = 0; i < a.length; i++) sum += a[i] * b[i];
  return sum;
}

export function normalizeVector(vec) {
  const out = Float32Array.from(vec);
  let normSq = 0;
  for (let i = 0; i < out.length; i++) normSq += out[i] * out[i];
  const norm = Math.sqrt(normSq);
  if (norm > 1e-8) {
    for (let i = 0; i < out.length; i++) out[i] /= norm;
  }
  return out;
}

function getImageDataOnCanvas(source, w, h) {
  const canvas = document.createElement("canvas");
  canvas.width = w;
  canvas.height = h;
  const ctx = canvas.getContext("2d", { willReadFrequently: true });
  ctx.drawImage(source, 0, 0, w, h);
  return { canvas, data: ctx.getImageData(0, 0, w, h).data };
}

export async function createThumbnailBlobUrl(source, maxSize = 320) {
  const w = source.width || source.naturalWidth || 320;
  const h = source.height || source.naturalHeight || 240;
  const scale = Math.min(1, maxSize / Math.max(w, h));
  const tw = Math.max(1, Math.round(w * scale));
  const th = Math.max(1, Math.round(h * scale));
  const canvas = document.createElement("canvas");
  canvas.width = tw;
  canvas.height = th;
  const ctx = canvas.getContext("2d");
  ctx.fillStyle = "#171a23";
  ctx.fillRect(0, 0, tw, th);
  ctx.drawImage(source, 0, 0, tw, th);
  return new Promise((resolve) => {
    canvas.toBlob(
      (blob) => resolve(blob ? URL.createObjectURL(blob) : canvas.toDataURL("image/jpeg", 0.78)),
      "image/jpeg",
      0.78
    );
  });
}

export function computeDhashFromSource(source) {
  const { data } = getImageDataOnCanvas(source, 9, 8);
  const gray = new Float32Array(72);
  for (let i = 0; i < 72; i++) {
    gray[i] = 0.299 * data[i * 4] + 0.587 * data[i * 4 + 1] + 0.114 * data[i * 4 + 2];
  }
  const bits = new Uint8Array(64);
  let k = 0;
  for (let y = 0; y < 8; y++) {
    for (let x = 0; x < 8; x++) {
      bits[k++] = gray[y * 9 + x + 1] > gray[y * 9 + x] ? 1 : 0;
    }
  }
  return bitsToHex(bits);
}

export function computePhashFromSource(source) {
  const { data } = getImageDataOnCanvas(source, 32, 32);
  const pixels = new Float32Array(1024);
  for (let i = 0; i < 1024; i++) {
    pixels[i] = 0.299 * data[i * 4] + 0.587 * data[i * 4 + 1] + 0.114 * data[i * 4 + 2];
  }
  // Compute only top-left 8x8 2D DCT coefficients (fast!)
  const tmp = new Float32Array(8 * 32);
  for (let u = 0; u < 8; u++) {
    const du = DCT_32[u];
    for (let x = 0; x < 32; x++) {
      let s = 0;
      for (let y = 0; y < 32; y++) s += du[y] * pixels[y * 32 + x];
      tmp[u * 32 + x] = s;
    }
  }
  const low = new Float32Array(64);
  for (let u = 0; u < 8; u++) {
    for (let v = 0; v < 8; v++) {
      const dv = DCT_32[v];
      let s = 0;
      for (let x = 0; x < 32; x++) s += tmp[u * 32 + x] * dv[x];
      low[u * 8 + v] = s;
    }
  }
  const ac = Array.from(low.slice(1)).sort((a, b) => a - b);
  const median = ac[Math.floor(ac.length / 2)];
  const bits = new Uint8Array(64);
  for (let i = 0; i < 64; i++) bits[i] = low[i] > median ? 1 : 0;
  return bitsToHex(bits);
}

export function computeColorVecFromSource(source) {
  const { data } = getImageDataOnCanvas(source, 64, 64);
  const vec = new Float32Array(64);
  const gray = new Float32Array(4096);
  for (let i = 0; i < 4096; i++) {
    const r = data[i * 4];
    const g = data[i * 4 + 1];
    const b = data[i * 4 + 2];
    vec[Math.min(15, r >> 4)] += 1;
    vec[16 + Math.min(15, g >> 4)] += 1;
    vec[32 + Math.min(15, b >> 4)] += 1;
    gray[i] = 0.299 * r + 0.587 * g + 0.114 * b;
  }
  for (let y = 0; y < 64; y++) {
    for (let x = 0; x < 64; x++) {
      const idx = y * 64 + x;
      const gx = x < 63 ? gray[idx + 1] - gray[idx] : 0;
      const gy = y < 63 ? gray[idx + 64] - gray[idx] : 0;
      const mag = Math.sqrt(gx * gx + gy * gy);
      const bin = Math.min(15, Math.floor((mag / 180) * 16));
      vec[48 + bin] += 1;
    }
  }
  return normalizeVector(vec);
}

export async function analyzeImageBlob(fileOrBlob) {
  const buf = await fileOrBlob.arrayBuffer();
  const sha256 = await computeSha256(buf);
  const bitmap = await createImageBitmap(fileOrBlob, { imageOrientation: "from-image" });
  const width = bitmap.width;
  const height = bitmap.height;
  const dhash = computeDhashFromSource(bitmap);
  const phash = computePhashFromSource(bitmap);
  const colorVec = computeColorVecFromSource(bitmap);
  const thumbUrl = await createThumbnailBlobUrl(bitmap, 320);
  if (bitmap.close) bitmap.close();
  return { sha256, width, height, dhash, phash, colorVec, thumbUrl };
}

export async function resizeFileToBase64(fileOrBlob, maxPx = 768, quality = 0.8) {
  const bitmap = await createImageBitmap(fileOrBlob, { imageOrientation: "from-image" });
  const scale = Math.min(1, maxPx / Math.max(bitmap.width, bitmap.height));
  const w = Math.max(1, Math.round(bitmap.width * scale));
  const h = Math.max(1, Math.round(bitmap.height * scale));
  const canvas = document.createElement("canvas");
  canvas.width = w;
  canvas.height = h;
  const ctx = canvas.getContext("2d");
  ctx.fillStyle = "#ffffff";
  ctx.fillRect(0, 0, w, h);
  ctx.drawImage(bitmap, 0, 0, w, h);
  if (bitmap.close) bitmap.close();
  const dataUrl = canvas.toDataURL("image/jpeg", quality);
  return { b64: dataUrl.split(",")[1], mime: "image/jpeg" };
}
