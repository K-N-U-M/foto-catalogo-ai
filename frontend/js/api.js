/** Thin fetch wrapper for FotoCatálogo IA REST endpoints. */

async function request(url, options = {}) {
  const opts = {
    headers: { "Content-Type": "application/json", ...(options.headers || {}) },
    ...options,
  };
  const resp = await fetch(url, opts);
  const text = await resp.text();
  let data = null;
  try {
    data = text ? JSON.parse(text) : null;
  } catch {
    data = { raw: text };
  }
  if (!resp.ok) {
    const detail = (data && (data.detail || data.message)) || `Error HTTP ${resp.status}`;
    throw new Error(detail);
  }
  return data;
}

export const api = {
  health: () => request("/api/health"),
  hardware: () => request("/api/hardware"),
  getConfig: () => request("/api/config"),
  saveConfig: (payload) => request("/api/config", { method: "PUT", body: JSON.stringify(payload) }),
  advisor: () => request("/api/providers/advisor"),
  testProvider: (id, payload) =>
    request(`/api/providers/${id}/test`, { method: "POST", body: JSON.stringify(payload || {}) }),
  listProviderModels: (id) => request(`/api/providers/${id}/models`),

  listFolders: () => request("/api/folders"),
  browseFolders: (path) =>
    request(`/api/folders/browse${path ? `?path=${encodeURIComponent(path)}` : ""}`),
  scanFolder: (path, recursive = true) =>
    request("/api/folders/scan", { method: "POST", body: JSON.stringify({ path, recursive }) }),
  analyzeFolder: (payload) =>
    request("/api/folders/analyze", { method: "POST", body: JSON.stringify(payload) }),

  activeJobs: () => request("/api/jobs/active"),
  pauseJob: (id) => request(`/api/jobs/${id}/pause`, { method: "POST" }),
  resumeJob: (id) => request(`/api/jobs/${id}/resume`, { method: "POST" }),
  cancelJob: (id) => request(`/api/jobs/${id}/cancel`, { method: "POST" }),

  listPhotos: (params) => {
    const qs = new URLSearchParams();
    Object.entries(params || {}).forEach(([k, v]) => {
      if (v !== undefined && v !== null && v !== "") qs.set(k, String(v));
    });
    return request(`/api/photos?${qs.toString()}`);
  },
  categories: (folderId) =>
    request(`/api/photos/categories${folderId ? `?folder_id=${folderId}` : ""}`),
  getPhoto: (id) => request(`/api/photos/${id}`),
  getSimilar: (id, topK = 30, threshold = 0.6, arch = "") =>
    request(
      `/api/photos/${id}/similar?top_k=${topK}&threshold=${threshold}${
        arch ? `&architecture=${arch}` : ""
      }`
    ),
  getDuplicates: (folderId, hammingThreshold = 6, arch = "") =>
    request(
      `/api/photos/duplicates?folder_id=${folderId}&hamming_threshold=${hammingThreshold}${
        arch ? `&architecture=${arch}` : ""
      }`
    ),
  getSimilarClusters: (folderId, threshold = 0.82, arch = "") =>
    request(
      `/api/photos/similar-clusters?folder_id=${folderId}&threshold=${threshold}${
        arch ? `&architecture=${arch}` : ""
      }`
    ),

  renamePreview: (payload) =>
    request("/api/actions/rename/preview", { method: "POST", body: JSON.stringify(payload) }),
  renameExecute: (operations) =>
    request("/api/actions/rename/execute", {
      method: "POST",
      body: JSON.stringify({ op_type: "rename", operations }),
    }),
  movePreview: (payload) =>
    request("/api/actions/move/preview", { method: "POST", body: JSON.stringify(payload) }),
  moveExecute: (operations) =>
    request("/api/actions/move/execute", {
      method: "POST",
      body: JSON.stringify({ op_type: "move", operations }),
    }),
  organizePropose: (payload) =>
    request("/api/actions/organize/propose", { method: "POST", body: JSON.stringify(payload) }),
  organizeExecute: (operations) =>
    request("/api/actions/organize/execute", {
      method: "POST",
      body: JSON.stringify({ op_type: "organize", operations }),
    }),
  deletePhotos: (photoIds) =>
    request("/api/actions/delete", {
      method: "POST",
      body: JSON.stringify({ photo_ids: photoIds }),
    }),
  actionHistory: () => request("/api/actions/history"),
  undoBatch: (batchId) => request(`/api/actions/undo/${batchId}`, { method: "POST" }),

  runBenchmark: (folderId, sampleSize) =>
    request("/api/benchmark/run", {
      method: "POST",
      body: JSON.stringify({ folder_id: folderId, sample_size: sampleSize }),
    }),
  benchmarkHistory: () => request("/api/benchmark/history"),
};
