/** Dual browser architectures: A (Ultraligera) & B (Híbrida Transformers.js CLIP WebGPU/WASM). */

import {
  computeColorVecFromSource,
  computeDhashFromSource,
  computePhashFromSource,
  dotProduct,
  hammingDistance,
  normalizeVector,
} from "./hashing.js";
import { slugifyText } from "./utils.js";

const TRANSFORMERS_CDN = "https://cdn.jsdelivr.net/npm/@huggingface/transformers@3";
const CLIP_MODEL_ID = "Xenova/clip-vit-base-patch32";

export const ZERO_SHOT_CATEGORIES = [
  ["Familia y Personas", "a photo of family, people, portrait, friends smiling"],
  ["Viajes y Paisajes", "a scenic travel landscape photo of mountains, beach, ocean or sunset"],
  ["Mascotas y Animales", "a photo of a pet, dog, cat, bird or wild animal"],
  ["Comida y Bebida", "a photo of food, meal, restaurant dish, dessert or drink"],
  ["Documentos y Texto", "a photo of a paper document, receipt, invoice, book page or text"],
  ["Naturaleza y Plantas", "a photo of nature, flowers, forest, trees or plants"],
  ["Vehículos", "a photo of a car, motorcycle, bicycle, airplane, boat or train"],
  ["Arquitectura y Ciudad", "a photo of city streets, buildings, bridge or architecture"],
  ["Capturas y Pantallas", "a computer screenshot, phone screen or software chart"],
  ["Eventos y Celebraciones", "a photo of a party, wedding, birthday cake or celebration"],
  ["Deporte", "a photo of sports, gym, running, football or cycling"],
  ["Objetos", "a close-up photo of an everyday object or gadget"],
];

const ES_TO_EN = {
  perro: "dog", perros: "dogs", gato: "cat", gatos: "cats",
  playa: "beach ocean sand", mar: "sea ocean", montaña: "mountain", montana: "mountain",
  nieve: "snow winter", bosque: "forest trees", coche: "car vehicle", auto: "car vehicle",
  comida: "food meal", pizza: "pizza food", cafe: "coffee", café: "coffee",
  familia: "family people", personas: "people", retrato: "portrait face",
  atardecer: "sunset sky", noche: "night lights", ciudad: "city buildings",
  factura: "invoice receipt document", ticket: "receipt document", recibo: "receipt document",
  documento: "document text", cumpleanos: "birthday cake party", cumpleaños: "birthday cake party",
  tarta: "cake dessert", flores: "flowers", arbol: "tree", árbol: "tree",
};

function expandQuery(q) {
  const lower = String(q || "").toLowerCase().trim();
  const extra = [];
  if (ES_TO_EN[lower]) extra.push(ES_TO_EN[lower]);
  else {
    lower.split(/\s+/).forEach((t) => {
      const clean = t.replace(/[^a-záéíóúüñ0-9]/gi, "");
      if (ES_TO_EN[clean]) extra.push(ES_TO_EN[clean]);
    });
  }
  return extra.length ? `a photo of ${extra.join(" ")} (${q})` : `a photo of ${q}`;
}

class UnionFind {
  constructor(n) {
    this.p = Array.from({ length: n }, (_, i) => i);
  }
  find(i) {
    while (this.p[i] !== i) {
      this.p[i] = this.p[this.p[i]];
      i = this.p[i];
    }
    return i;
  }
  union(a, b) {
    const ra = this.find(a);
    const rb = this.find(b);
    if (ra !== rb) this.p[rb] = ra;
  }
}

export function findDuplicates(photos, hammingThreshold = 6) {
  const bySha = new Map();
  for (const p of photos) {
    if (!p.sha256) continue;
    if (!bySha.has(p.sha256)) bySha.set(p.sha256, []);
    bySha.get(p.sha256).push(p);
  }

  const exactGroups = [];
  for (const [sha, grp] of bySha.entries()) {
    if (grp.length < 2) continue;
    grp.sort((a, b) => (b.width * b.height - a.width * a.height) || (b.sizeBytes - a.sizeBytes));
    exactGroups.push({
      type: "exact",
      similarity: 1.0,
      count: grp.length,
      photos: grp,
      key: sha.slice(0, 12),
    });
  }

  const seenSha = new Set();
  const reps = [];
  for (const p of photos) {
    if (p.sha256 && seenSha.has(p.sha256)) continue;
    if (p.sha256) seenSha.add(p.sha256);
    reps.push(p);
  }

  const n = reps.length;
  const uf = new UnionFind(n);
  const dists = new Map();
  for (let i = 0; i < n; i++) {
    for (let j = i + 1; j < n; j++) {
      const dd = hammingDistance(reps[i].dhash, reps[j].dhash);
      const pd = hammingDistance(reps[i].phash, reps[j].phash);
      const minD = Math.min(dd, pd);
      if (minD <= hammingThreshold) {
        uf.union(i, j);
        dists.set(`${i}_${j}`, minD);
      }
    }
  }

  const comps = new Map();
  for (let i = 0; i < n; i++) {
    const r = uf.find(i);
    if (!comps.has(r)) comps.set(r, []);
    comps.get(r).push(i);
  }

  const nearGroups = [];
  for (const [r, members] of comps.entries()) {
    if (members.length < 2) continue;
    const memberPhotos = members.map((i) => reps[i]);
    memberPhotos.sort((a, b) => (b.width * b.height - a.width * a.height) || (b.sizeBytes - a.sizeBytes));
    const pairVals = [];
    for (let a = 0; a < members.length; a++) {
      for (let b = a + 1; b < members.length; b++) {
        const key = `${Math.min(members[a], members[b])}_${Math.max(members[a], members[b])}`;
        if (dists.has(key)) pairVals.push(dists.get(key));
      }
    }
    const avgDist = pairVals.length ? pairVals.reduce((s, v) => s + v, 0) / pairVals.length : 0;
    nearGroups.push({
      type: "near",
      similarity: Math.max(0, Number((1 - avgDist / 64).toFixed(3))),
      count: memberPhotos.length,
      photos: memberPhotos,
      key: `near_${r}`,
    });
  }

  exactGroups.sort((a, b) => b.count - a.count);
  nearGroups.sort((a, b) => b.similarity - a.similarity || b.count - a.count);

  return {
    exactGroups,
    nearGroups,
    exactDupFiles: exactGroups.reduce((s, g) => s + (g.count - 1), 0),
    nearDupFiles: nearGroups.reduce((s, g) => s + (g.count - 1), 0),
  };
}

function tagOverlap(a, b) {
  const sa = new Set([...(a.aiTags || []).map((t) => t.toLowerCase())]);
  if (a.aiCategory) sa.add(`cat:${a.aiCategory.toLowerCase()}`);
  const sb = new Set([...(b.aiTags || []).map((t) => t.toLowerCase())]);
  if (b.aiCategory) sb.add(`cat:${b.aiCategory.toLowerCase()}`);
  if (!sa.size || !sb.size) return null;
  let inter = 0;
  sa.forEach((v) => { if (sb.has(v)) inter++; });
  const union = sa.size + sb.size - inter;
  return union ? inter / union : 0;
}

export function lightweightPairScore(a, b) {
  const colorCos = Math.max(0, dotProduct(a.colorVec, b.colorVec));
  const minH = Math.min(hammingDistance(a.dhash, b.dhash), hammingDistance(a.phash, b.phash));
  const hashSim = 1 - minH / 64;
  const jacc = tagOverlap(a, b);
  if (jacc !== null) return 0.50 * colorCos + 0.30 * hashSim + 0.20 * jacc;
  return 0.62 * colorCos + 0.38 * hashSim;
}

export function clusterSimilar(photos, threshold = 0.78, arch = "lightweight") {
  const useClip = arch === "hybrid" && photos.filter((p) => p.clipVec).length >= 2;
  const subset = useClip ? photos.filter((p) => p.clipVec) : photos;
  const n = subset.length;
  if (n < 2) return { engine: useClip ? "hybrid" : "lightweight", clusters: [] };

  const uf = new UnionFind(n);
  const scores = new Map();
  for (let i = 0; i < n; i++) {
    for (let j = i + 1; j < n; j++) {
      const s = useClip
        ? Math.max(0, dotProduct(subset[i].clipVec, subset[j].clipVec))
        : lightweightPairScore(subset[i], subset[j]);
      if (s >= threshold) {
        uf.union(i, j);
        scores.set(`${i}_${j}`, s);
      }
    }
  }

  const comps = new Map();
  for (let i = 0; i < n; i++) {
    const r = uf.find(i);
    if (!comps.has(r)) comps.set(r, []);
    comps.get(r).push(i);
  }

  const clusters = [];
  for (const [r, members] of comps.entries()) {
    if (members.length < 2) continue;
    const pairVals = [];
    for (let a = 0; a < members.length; a++) {
      for (let b = a + 1; b < members.length; b++) {
        const key = `${Math.min(members[a], members[b])}_${Math.max(members[a], members[b])}`;
        if (scores.has(key)) pairVals.push(scores.get(key));
      }
    }
    const avg = pairVals.length ? pairVals.reduce((s, v) => s + v, 0) / pairVals.length : threshold;
    clusters.push({
      type: "similar",
      similarity: Number(avg.toFixed(3)),
      count: members.length,
      photos: members.map((i) => subset[i]),
      key: `sim_${r}`,
    });
  }
  clusters.sort((a, b) => b.count - a.count || b.similarity - a.similarity);
  return { engine: useClip ? "hybrid" : "lightweight", clusters };
}

export function findSimilarTo(target, allPhotos, arch = "lightweight", topK = 24, minScore = 0.5) {
  const useClip = arch === "hybrid" && Boolean(target.clipVec);
  const scored = [];
  for (const p of allPhotos) {
    if (p.id === target.id) continue;
    let s;
    if (useClip) {
      if (!p.clipVec) continue;
      s = Math.max(0, dotProduct(target.clipVec, p.clipVec));
    } else {
      s = lightweightPairScore(target, p);
    }
    if (s >= minScore) scored.push({ photo: p, score: Number(s.toFixed(3)) });
  }
  scored.sort((a, b) => b.score - a.score);
  return { engine: useClip ? "hybrid" : "lightweight", items: scored.slice(0, topK) };
}

export function textSearchScores(photos, query) {
  const cleaned = String(query || "").toLowerCase().trim();
  const scores = new Map();
  if (!cleaned) return scores;
  const tokens = cleaned.split(/\s+/).filter(Boolean);
  for (const p of photos) {
    const haystack = [
      p.filename, p.aiCategory, p.aiTitle, p.aiDescription, ...(p.aiTags || []),
    ].join(" ").toLowerCase();
    let hits = 0;
    for (const tok of tokens) {
      if (haystack.includes(tok)) hits++;
    }
    if (hits > 0) {
      scores.set(p.id, Math.min(1, 0.45 + 0.55 * (hits / tokens.length)));
    }
  }
  return scores;
}

// ---------- Hybrid Engine (Transformers.js v3 CLIP in Browser) ----------

let tfLib = null;
let clipProcessor = null;
let clipTokenizer = null;
let clipVisionModel = null;
let clipTextModel = null;
let clipDeviceUsed = "";
let categoryVectors = null;

export async function loadBrowserClip(devicePref = "auto", onStatus = null) {
  if (clipVisionModel && clipTextModel) {
    return clipDeviceUsed;
  }
  if (onStatus) onStatus("Cargando motor CLIP en el navegador (la 1.ª vez descarga ~150 MB)...");
  tfLib = await import(TRANSFORMERS_CDN);
  if (tfLib.env) {
    tfLib.env.allowLocalModels = false;
  }

  let device = "wasm";
  if (devicePref !== "cpu" && typeof navigator !== "undefined" && "gpu" in navigator) {
    try {
      const adapter = await navigator.gpu.requestAdapter();
      if (adapter) device = "webgpu";
    } catch {
      device = "wasm";
    }
  }

  const loadModels = async (chosenDevice) => {
    clipProcessor = await tfLib.AutoProcessor.from_pretrained(CLIP_MODEL_ID);
    clipTokenizer = await tfLib.AutoTokenizer.from_pretrained(CLIP_MODEL_ID);
    clipVisionModel = await tfLib.CLIPVisionModelWithProjection.from_pretrained(CLIP_MODEL_ID, {
      device: chosenDevice,
      dtype: chosenDevice === "webgpu" ? "fp32" : "q8",
    });
    clipTextModel = await tfLib.CLIPTextModelWithProjection.from_pretrained(CLIP_MODEL_ID, {
      device: chosenDevice,
      dtype: chosenDevice === "webgpu" ? "fp32" : "q8",
    });
    clipDeviceUsed = chosenDevice === "webgpu" ? "WebGPU (GPU navegador)" : "WASM (CPU navegador)";
  };

  try {
    await loadModels(device);
  } catch {
    if (device === "webgpu") {
      if (onStatus) onStatus("WebGPU falló en esta gráfica; cambiando a WASM (CPU)...");
      await loadModels("wasm");
    } else {
      throw new Error("No se pudo inicializar el modelo CLIP en el navegador.");
    }
  }
  return clipDeviceUsed;
}

export function getClipDeviceLabel() {
  return clipDeviceUsed || ("gpu" in navigator ? "WebGPU disponible / WASM" : "WASM (CPU)");
}

async function embedSingleImageClip(photo) {
  const srcUrl = photo.objectUrl || photo.thumbUrl;
  const rawImg = await tfLib.RawImage.fromURL(srcUrl);
  const inputs = await clipProcessor(rawImg);
  const { image_embeds } = await clipVisionModel(inputs);
  return normalizeVector(image_embeds.data);
}

async function embedSingleTextClip(text) {
  const inputs = clipTokenizer([text], { padding: true, truncation: true });
  const { text_embeds } = await clipTextModel(inputs);
  return normalizeVector(text_embeds.data);
}

export async function indexClipEmbeddings(photos, devicePref, onProgress, cancelCheck, pauseWait) {
  await loadBrowserClip(devicePref, (msg) => onProgress && onProgress(0, photos.length, msg));
  const missing = photos.filter((p) => !p.clipVec);
  let indexed = 0;
  for (let i = 0; i < missing.length; i++) {
    if (cancelCheck && cancelCheck()) break;
    if (pauseWait) await pauseWait();
    const p = missing[i];
    try {
      p.clipVec = await embedSingleImageClip(p);
      indexed++;
    } catch {
      // Skip image error
    }
    if (onProgress) onProgress(i + 1, missing.length, p.filename);
  }
  return { indexed, device: clipDeviceUsed };
}

export async function classifyZeroShotBrowser(photos, devicePref, onProgress, cancelCheck, pauseWait) {
  await indexClipEmbeddings(photos, devicePref, onProgress, cancelCheck, pauseWait);
  if (!categoryVectors) {
    categoryVectors = [];
    for (const [label, prompt] of ZERO_SHOT_CATEGORIES) {
      categoryVectors.push({ label, vec: await embedSingleTextClip(prompt) });
    }
  }
  let classified = 0;
  for (let i = 0; i < photos.length; i++) {
    if (cancelCheck && cancelCheck()) break;
    const p = photos[i];
    if (!p.clipVec) continue;
    let best = { label: "Objetos", score: -1 };
    let second = { label: "", score: -1 };
    for (const c of categoryVectors) {
      const s = dotProduct(p.clipVec, c.vec);
      if (s > best.score) {
        second = best;
        best = { label: c.label, score: s };
      } else if (s > second.score) {
        second = { label: c.label, score: s };
      }
    }
    p.aiCategory = best.label;
    p.aiTitle = `${best.label} (local)`;
    p.aiDescription = `Clasificada en el navegador con CLIP (${Math.round(best.score * 100)}% afinidad relativa). 2.ª opción: ${second.label}.`;
    p.aiTags = [best.label.toLowerCase(), "clip-web"];
    p.aiSlug = slugifyText(`${best.label}-${p.filename.replace(/\.[^.]+$/, "")}`);
    p.aiProvider = "clip-web";
    classified++;
  }
  return { classified, device: clipDeviceUsed };
}

export async function hybridSearchScores(photos, query, devicePref) {
  const textScores = textSearchScores(photos, query);
  const embedded = photos.filter((p) => p.clipVec);
  if (!embedded.length || !clipTextModel) {
    return { engine: "lightweight", scores: textScores };
  }
  try {
    const qVec = await embedSingleTextClip(expandQuery(query));
    const sims = embedded.map((p) => ({ id: p.id, sim: dotProduct(p.clipVec, qVec) }));
    const minS = Math.min(...sims.map((x) => x.sim));
    const maxS = Math.max(...sims.map((x) => x.sim));
    const span = Math.max(0.05, maxS - minS);
    const out = new Map();
    for (const { id, sim } of sims) {
      const norm = Math.max(0, Math.min(1, (sim - minS) / span));
      const ts = textScores.get(id) || 0;
      if (ts > 0) out.set(id, Number((0.55 * ts + 0.45 * norm).toFixed(4)));
      else if (sim >= 0.21 || norm >= 0.65) out.set(id, Number((norm * 0.85).toFixed(4)));
    }
    textScores.forEach((v, id) => {
      if (!out.has(id)) out.set(id, Number((v * 0.9).toFixed(4)));
    });
    return { engine: "hybrid", scores: out };
  } catch {
    return { engine: "lightweight", scores: textScores };
  }
}

export async function runBrowserBenchmark(photos, sampleSize, devicePref, onStep) {
  const sample = photos.slice(0, Math.min(sampleSize, photos.length));
  if (onStep) onStep(1, 3, "Midiendo Arquitectura A (Ultraligera Canvas/Hash)...");

  const t0a = performance.now();
  const tempA = [];
  for (const p of sample) {
    try {
      const bmp = await createImageBitmap(p.file, { imageOrientation: "from-image" });
      const item = {
        ...p,
        dhash: computeDhashFromSource(bmp),
        phash: computePhashFromSource(bmp),
        colorVec: computeColorVecFromSource(bmp),
      };
      if (bmp.close) bmp.close();
      tempA.push(item);
    } catch {
      // skip
    }
  }
  const clustersA = clusterSimilar(tempA, 0.78, "lightweight").clusters.length;
  const secA = Math.max(0.001, (performance.now() - t0a) / 1000);
  const archA = {
    status: "ok",
    provider: "CPU navegador (Canvas + Hash)",
    loadSec: 0,
    inferenceSec: Number(secA.toFixed(3)),
    fps: Number((tempA.length / secA).toFixed(2)),
    clusters: clustersA,
    offlineSemantic: false,
  };

  if (onStep) onStep(2, 3, "Midiendo Arquitectura B (Híbrida CLIP WebGPU/WASM)...");
  let archB;
  try {
    const t0Load = performance.now();
    const devLabel = await loadBrowserClip(devicePref);
    const loadSec = (performance.now() - t0Load) / 1000;
    const t0Inf = performance.now();
    const tempB = [];
    for (const p of sample) {
      try {
        const vec = await embedSingleImageClip(p);
        tempB.push({ ...p, clipVec: vec });
      } catch {
        // skip
      }
    }
    const clustersB = clusterSimilar(tempB, 0.80, "hybrid").clusters.length;
    const infSec = Math.max(0.001, (performance.now() - t0Inf) / 1000);
    archB = {
      status: "ok",
      provider: devLabel,
      loadSec: Number(loadSec.toFixed(3)),
      inferenceSec: Number(infSec.toFixed(3)),
      fps: Number((tempB.length / infSec).toFixed(2)),
      clusters: clustersB,
      offlineSemantic: true,
    };
  } catch (err) {
    archB = {
      status: "error",
      provider: "CLIP WebGPU/WASM",
      message: err.message,
      loadSec: null,
      inferenceSec: null,
      fps: null,
      clusters: null,
      offlineSemantic: true,
    };
  }

  let verdict = "";
  if (archB.status !== "ok") {
    verdict = `Arquitectura A procesó ${tempA.length} fotos a ${archA.fps} fotos/s. La Arquitectura B no pudo cargarse en este navegador (${archB.message}).`;
  } else {
    const est1000 = Math.round(1000 / Math.max(0.05, archB.fps));
    verdict = archB.fps >= 2.0
      ? `Recomendada B (Híbrida · ${archB.provider}): ${archB.fps} fotos/s (~${est1000} s por 1.000 fotos tras carga) con búsqueda visual offline y cero gasto de cuota API.`
      : `A es mucho más rápida (${archA.fps} vs ${archB.fps} fotos/s en ${archB.provider}). Para miles de fotos en CPU te irá aún más fluida la versión instalable de Windows.`;
  }

  if (onStep) onStep(3, 3, "Comparativa finalizada.");
  return {
    createdAt: new Date().toISOString(),
    sampleSize: sample.length,
    archA,
    archB,
    verdict,
  };
}
