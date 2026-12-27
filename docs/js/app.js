/** FotoCatálogo IA · Web — Main standalone browser SPA controller. */

import {
  PROVIDER_ADVISOR,
  loadBenchmarkHistory,
  loadSettings,
  maskKeyPreview,
  saveBenchmarkRun,
  saveSettings,
} from "./storage.js";
import {
  generateDemoGallery,
  moveDiskPhoto,
  movePhotoToSafeTrash,
  pickAndScanLocalFolder,
  scanFallbackFileList,
  supportsFileSystemAccess,
} from "./fs.js";
import {
  classifyZeroShotBrowser,
  clusterSimilar,
  findDuplicates,
  findSimilarTo,
  getClipDeviceLabel,
  hybridSearchScores,
  indexClipEmbeddings,
  runBrowserBenchmark,
  textSearchScores,
} from "./engines.js";
import {
  analyzeWithProviders,
  fetchProviderModels,
  getUsableProviders,
  testProviderConnection,
} from "./providers.js";
import {
  esc,
  extractDateParts,
  formatBytes,
  formatDate,
  resolveUniqueName,
  sanitizeWindowsName,
  slugifyText,
  splitName,
  toast,
} from "./utils.js";

const PAGE_SIZE = 120;

const state = {
  settings: loadSettings(),
  mode: "none", // none | fsa | input | demo
  folderName: "",
  rootHandle: null,
  photos: [],
  activeTab: "gallery",
  selectedIds: new Set(),
  lastClickedId: null,
  visibleIds: [],
  history: [],
  search: "",
  category: "",
  sort: "name_asc",
  onlyUnanalyzed: false,
  page: 0,
  dupSubMode: "exact", // exact | near | clusters
  dupHamming: 6,
  dupSimThresh: 0.78,
  dupArchOverride: "",
  dupLastGroups: [],
  orgProposal: null,
  orgCustomNames: {},
  orgUnchecked: new Set(),
  orgOnlySelected: false,
  workingProviders: [],
  job: null,
};

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function startJob(title, message = "Procesando...") {
  state.job = {
    title,
    status: "running",
    current: 0,
    total: 0,
    message,
    paused: false,
    cancelled: false,
  };
  renderJobBanner();
  return state.job;
}

function updateJob(patch) {
  if (!state.job) return;
  Object.assign(state.job, patch);
  renderJobBanner();
}

async function waitIfPaused() {
  while (state.job && state.job.paused && !state.job.cancelled) {
    await sleep(200);
  }
}

function finishJob(status, message) {
  if (!state.job) return;
  state.job.status = status;
  state.job.message = message;
  state.job.paused = false;
  renderJobBanner();
  toast(message, status === "error" ? "error" : status === "paused_quota" ? "warning" : "success", 5000);
  if (status === "completed" || status === "cancelled") {
    const snap = state.job;
    setTimeout(() => {
      if (state.job === snap && snap.status !== "running" && !snap.paused) {
        state.job = null;
        renderJobBanner();
      }
    }, 3500);
  }
}

function renderJobBanner() {
  const banner = document.getElementById("job-banner");
  if (!state.job) {
    banner.classList.add("hidden");
    return;
  }
  const j = state.job;
  const pct = j.total > 0 ? Math.min(100, Math.round((j.current / j.total) * 100)) : 0;
  banner.classList.remove("hidden");
  document.getElementById("job-title").textContent = j.title;
  document.getElementById("job-message").textContent = j.message;
  document.getElementById("job-percent").textContent = `${pct}%`;
  document.getElementById("job-progress-fill").style.width = `${pct}%`;
  document.getElementById("job-status-dot").className = `status-dot ${j.status}`;
  document.getElementById("btn-job-pause").classList.toggle("hidden", j.status !== "running");
  document.getElementById("btn-job-resume").classList.toggle("hidden", !(j.status === "paused" || j.status === "paused_quota"));
  document.getElementById("btn-job-cancel").classList.toggle("hidden", !["running", "paused", "paused_quota"].includes(j.status));
}

function updateTopBar() {
  const pill = document.getElementById("active-mode-pill");
  if (state.mode === "fsa") {
    pill.className = "mode-pill";
    pill.textContent = `Disco local: ${state.folderName} (${state.photos.length})`;
  } else if (state.mode === "input") {
    pill.className = "mode-pill readonly";
    pill.textContent = `Solo lectura: ${state.folderName} (${state.photos.length})`;
  } else if (state.mode === "demo") {
    pill.className = "mode-pill demo";
    pill.textContent = `Demo interactiva (${state.photos.length} fotos)`;
  } else {
    pill.className = "mode-pill demo";
    pill.textContent = "Modo: Inicio";
  }

  document.querySelectorAll(".arch-pill").forEach((btn) => {
    btn.classList.toggle("active", btn.dataset.arch === state.settings.active_architecture);
  });

  const bulkBar = document.getElementById("bulk-bar");
  document.getElementById("bulk-selected-count").textContent = String(state.selectedIds.size);
  bulkBar.classList.toggle("hidden", state.selectedIds.size === 0);
}

function switchTab(tab) {
  state.activeTab = tab;
  document.querySelectorAll(".nav-tab").forEach((b) => b.classList.toggle("active", b.dataset.tab === tab));
  document.querySelectorAll(".tab-panel").forEach((p) => p.classList.toggle("active", p.id === `tab-${tab}`));
  if (tab === "gallery") renderGallery();
  if (tab === "duplicates") renderDuplicates();
  if (tab === "organize") renderOrganize();
  if (tab === "benchmark") renderBenchmark();
  if (tab === "config") renderConfig();
}

function setSelected(ids) {
  state.selectedIds = new Set(ids.map(Number));
  updateTopBar();
  syncSelectionMarks();
}

function toggleSelect(id, withShift = false) {
  const numId = Number(id);
  if (withShift && state.lastClickedId !== null && state.visibleIds.includes(state.lastClickedId)) {
    const a = state.visibleIds.indexOf(state.lastClickedId);
    const b = state.visibleIds.indexOf(numId);
    if (a !== -1 && b !== -1) {
      const [s, e] = a < b ? [a, b] : [b, a];
      for (let i = s; i <= e; i++) state.selectedIds.add(state.visibleIds[i]);
      state.lastClickedId = numId;
      updateTopBar();
      syncSelectionMarks();
      return;
    }
  }
  if (state.selectedIds.has(numId)) state.selectedIds.delete(numId);
  else state.selectedIds.add(numId);
  state.lastClickedId = numId;
  updateTopBar();
  syncSelectionMarks();
}

function syncSelectionMarks() {
  document.querySelectorAll(".photo-card[data-photo-id]").forEach((card) => {
    const id = Number(card.dataset.photoId);
    const sel = state.selectedIds.has(id);
    card.classList.toggle("selected", sel);
    const chk = card.querySelector(".photo-check");
    if (chk) chk.textContent = sel ? "✓" : "";
  });
}

function clearGalleryUrls() {
  state.photos.forEach((p) => {
    if (p.thumbUrl && p.thumbUrl.startsWith("blob:")) URL.revokeObjectURL(p.thumbUrl);
    if (p.objectUrl && p.objectUrl.startsWith("blob:")) URL.revokeObjectURL(p.objectUrl);
  });
}

function getSelectedPhotos() {
  return state.photos.filter((p) => state.selectedIds.has(p.id));
}

function getExactDupHashSet() {
  const counts = new Map();
  state.photos.forEach((p) => {
    if (p.sha256) counts.set(p.sha256, (counts.get(p.sha256) || 0) + 1);
  });
  const dupSet = new Set();
  counts.forEach((c, h) => { if (c > 1) dupSet.add(h); });
  return dupSet;
}

// ---------- Modal Helper ----------
function mountModal(html) {
  const root = document.getElementById("modal-root");
  root.innerHTML = `<div class="modal-backdrop" id="active-modal">${html}</div>`;
  const close = () => { root.innerHTML = ""; };
  document.getElementById("active-modal").addEventListener("click", (e) => {
    if (e.target.id === "active-modal") close();
  });
  root.querySelectorAll("[data-close-modal]").forEach((b) => b.addEventListener("click", close));
  return { root, close };
}

function openLightbox(photoId) {
  const photo = state.photos.find((p) => p.id === photoId);
  if (!photo) return;
  const tags = (photo.aiTags || []).map((t) => `<span class="badge badge-indigo">${esc(t)}</span>`).join(" ");
  const { root } = mountModal(`
    <div class="modal-box wide">
      <div class="modal-header">
        <h3 style="overflow:hidden;text-overflow:ellipsis;white-space:nowrap;max-width:760px;">${esc(photo.filename)}</h3>
        <button class="btn btn-ghost btn-xs" data-close-modal>✕</button>
      </div>
      <div class="modal-body">
        <div class="lightbox-grid">
          <div>
            <img class="lightbox-img" src="${esc(photo.objectUrl || photo.thumbUrl)}" alt="${esc(photo.filename)}" />
            <div style="margin-top:8px;font-size:11.5px;color:var(--text-muted);word-break:break-all;">${esc(photo.relPath)}</div>
          </div>
          <div style="display:flex;flex-direction:column;gap:12px;">
            <div class="card" style="padding:12px;background:var(--bg-canvas);">
              <div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:6px;">
                <strong>Análisis IA</strong>
                <span class="badge ${photo.aiProvider ? "badge-emerald" : "badge-slate"}">${esc(photo.aiProvider || "Sin analizar")}</span>
              </div>
              <div style="font-size:12px;color:var(--text-muted);margin-bottom:4px;">Categoría: <strong style="color:var(--text);">${esc(photo.aiCategory || "Sin analizar")}</strong></div>
              ${photo.aiTitle ? `<div style="font-weight:600;margin-bottom:4px;">${esc(photo.aiTitle)}</div>` : ""}
              <div style="font-size:12.5px;color:var(--text-muted);margin-bottom:8px;">${esc(photo.aiDescription || "Aún sin descripción.")}</div>
              <div style="display:flex;flex-wrap:wrap;gap:4px;">${tags}</div>
            </div>
            <div class="card" style="padding:12px;background:var(--bg-canvas);font-size:12px;">
              <div><strong>Resolución:</strong> ${photo.width} × ${photo.height} px</div>
              <div><strong>Tamaño:</strong> ${formatBytes(photo.sizeBytes)}</div>
              <div><strong>Fecha:</strong> ${esc(formatDate(photo.lastModified))}</div>
              <div><strong>Vector local CLIP:</strong> ${photo.clipVec ? "Sí" : "No"}</div>
              <div><strong>SHA-256:</strong> <span style="color:var(--text-muted);">${esc((photo.sha256 || "").slice(0, 16))}...</span></div>
            </div>
            <button id="lb-sim-btn" class="btn btn-primary btn-sm">Buscar fotos similares</button>
          </div>
        </div>
        <div id="lb-sim-area" class="hidden" style="margin-top:16px;">
          <h4 style="margin-bottom:8px;">Fotos más similares</h4>
          <div id="lb-sim-grid" class="group-grid"></div>
        </div>
      </div>
    </div>
  `);

  root.querySelector("#lb-sim-btn").addEventListener("click", () => {
    const res = findSimilarTo(photo, state.photos, state.settings.active_architecture, 20, 0.45);
    const area = root.querySelector("#lb-sim-area");
    const grid = root.querySelector("#lb-sim-grid");
    area.classList.remove("hidden");
    if (!res.items.length) {
      grid.innerHTML = `<div style="color:var(--text-muted);">No hay otras fotos suficientemente similares.</div>`;
      return;
    }
    grid.innerHTML = res.items.map(({ photo: p, score }) => `
      <div class="photo-card" data-open-id="${p.id}">
        <div class="photo-thumb-wrap" style="aspect-ratio:1/1;">
          <img src="${esc(p.thumbUrl)}" alt="${esc(p.filename)}" />
          <div class="photo-overlay-badges"><span class="badge badge-indigo">${Math.round(score * 100)}%</span></div>
        </div>
        <div class="photo-meta"><div class="photo-name">${esc(p.filename)}</div></div>
      </div>
    `).join("");
    grid.querySelectorAll("[data-open-id]").forEach((el) => {
      el.addEventListener("click", () => openLightbox(Number(el.dataset.openId)));
    });
  });
}

function renderPatternName(photo, tpl, prefix, suffix, findTxt, repTxt, doSlug, idx) {
  const { stem } = splitName(photo.filename);
  const { date, year } = extractDateParts(photo);
  const cat = photo.aiCategory || "Sin-categoria";
  const slug = photo.aiSlug || slugifyText(photo.aiTitle || stem);
  const title = photo.aiTitle || stem;
  let out = String(tpl || "{name}")
    .replaceAll("{name}", stem)
    .replaceAll("{category}", cat)
    .replaceAll("{slug}", slug)
    .replaceAll("{title}", title)
    .replaceAll("{date}", date)
    .replaceAll("{year}", year)
    .replace(/\{index(?::0(\d+)d)?\}/g, (_, pad) => String(idx).padStart(Number(pad || 1), "0"));
  if (findTxt) out = out.split(findTxt).join(repTxt || "");
  out = `${prefix || ""}${out}${suffix || ""}`;
  if (doSlug) out = slugifyText(out, 100);
  return sanitizeWindowsName(out, 110, stem);
}

function openBulkRenameModal() {
  const photos = getSelectedPhotos();
  if (!photos.length) return;
  let latestOps = [];
  const { root, close } = mountModal(`
    <div class="modal-box wide">
      <div class="modal-header">
        <h3>Renombrado masivo (${photos.length} fotos)</h3>
        <button class="btn btn-ghost btn-xs" data-close-modal>✕</button>
      </div>
      <div class="modal-body">
        <div class="form-grid" style="margin-bottom:12px;">
          <div class="field">
            <label>Plantilla</label>
            <input id="rn-tpl" class="text-input" value="{date}_{slug}_{index:03d}" />
            <span style="font-size:11px;color:var(--text-muted);">Tokens: {name}, {category}, {slug}, {title}, {date}, {year}, {index:03d}</span>
          </div>
          <div class="field">
            <label>Prefijo / Sufijo</label>
            <div style="display:flex;gap:6px;">
              <input id="rn-pre" class="text-input" style="width:50%;" placeholder="Prefijo" />
              <input id="rn-suf" class="text-input" style="width:50%;" placeholder="Sufijo" />
            </div>
          </div>
          <div class="field">
            <label>Buscar y reemplazar</label>
            <div style="display:flex;gap:6px;">
              <input id="rn-find" class="text-input" style="width:50%;" placeholder="Buscar" />
              <input id="rn-rep" class="text-input" style="width:50%;" placeholder="Reemplazar" />
            </div>
          </div>
          <div class="field">
            <label>Normalización</label>
            <label style="display:flex;gap:6px;align-items:center;font-weight:400;margin-top:6px;">
              <input id="rn-slug" type="checkbox" /> Sin espacios ni tildes
            </label>
          </div>
        </div>
        <div style="display:flex;gap:8px;align-items:center;margin-bottom:10px;">
          <button id="rn-prev-btn" class="btn btn-secondary btn-sm">Actualizar vista previa</button>
          <span id="rn-sum" style="font-size:12px;color:var(--text-muted);"></span>
        </div>
        <div class="table-wrap" style="max-height:300px;overflow-y:auto;">
          <table>
            <thead><tr><th>Nombre actual</th><th>Nuevo nombre</th><th>Estado</th></tr></thead>
            <tbody id="rn-body"></tbody>
          </table>
        </div>
      </div>
      <div class="modal-footer">
        <button class="btn btn-secondary btn-sm" data-close-modal>Cancelar</button>
        <button id="rn-exec-btn" class="btn btn-primary btn-sm" disabled>
          ${state.mode === "fsa" ? "Aplicar renombrado en disco" : state.mode === "demo" ? "Aplicar en galería demo" : "Solo vista previa (lectura)"}
        </button>
      </div>
    </div>
  `);

  function preview() {
    const reserved = new Set();
    const tpl = root.querySelector("#rn-tpl").value;
    const pre = root.querySelector("#rn-pre").value;
    const suf = root.querySelector("#rn-suf").value;
    const fnd = root.querySelector("#rn-find").value;
    const rep = root.querySelector("#rn-rep").value;
    const slg = root.querySelector("#rn-slug").checked;

    latestOps = photos.map((p, idx) => {
      const { ext } = splitName(p.filename);
      const newStem = renderPatternName(p, tpl, pre, suf, fnd, rep, slg, idx + 1);
      const desired = `${newStem}${ext}`;
      const uniq = resolveUniqueName(p.dirRel, desired, reserved, p.relPath.toLowerCase());
      return {
        photo: p,
        oldDir: p.dirRel,
        oldName: p.filename,
        newDir: p.dirRel,
        newName: uniq.name,
        conflict: uniq.conflict,
        changed: uniq.name !== p.filename,
      };
    });

    const changedCount = latestOps.filter((o) => o.changed).length;
    const confCount = latestOps.filter((o) => o.conflict).length;
    root.querySelector("#rn-sum").textContent = `${changedCount} cambios · ${confCount} colisiones resueltas`;
    root.querySelector("#rn-exec-btn").disabled = changedCount === 0 || state.mode === "input";
    root.querySelector("#rn-body").innerHTML = latestOps.map((o) => `
      <tr>
        <td>${esc(o.oldName)}</td>
        <td><strong>${esc(o.newName)}</strong></td>
        <td>${o.conflict ? '<span class="badge badge-amber">Ajustado</span>' : o.changed ? '<span class="badge badge-emerald">Cambiar</span>' : '<span class="badge badge-slate">Igual</span>'}</td>
      </tr>
    `).join("");
  }

  root.querySelector("#rn-prev-btn").addEventListener("click", preview);
  root.querySelector("#rn-exec-btn").addEventListener("click", async () => {
    const ops = latestOps.filter((o) => o.changed);
    const done = [];
    let failed = 0;
    for (const op of ops) {
      try {
        if (state.mode === "fsa") {
          await moveDiskPhoto(state.rootHandle, op.photo, op.newDir, op.newName);
        } else {
          op.photo.filename = op.newName;
          op.photo.relPath = op.newDir ? `${op.newDir}/${op.newName}` : op.newName;
        }
        done.push({ photo: op.photo, oldDir: op.oldDir, oldName: op.oldName, newDir: op.newDir, newName: op.newName });
      } catch {
        failed++;
      }
    }
    if (done.length) {
      state.history.unshift({
        id: Date.now(),
        type: "rename",
        createdAt: new Date().toISOString(),
        count: done.length,
        failed,
        items: done,
        undone: false,
      });
    }
    toast(`Renombradas ${done.length} fotos (${failed} errores).`, failed ? "warning" : "success");
    close();
    renderGallery();
  });

  preview();
}

// ---------- Actions: Load folders / Analyze ----------
async function handleOpenLocalFolder() {
  if (supportsFileSystemAccess()) {
    try {
      const job = startJob("Escaneando carpeta local", "Esperando permiso de carpeta...");
      const res = await pickAndScanLocalFolder(
        (cur, tot, name) => updateJob({ current: cur, total: tot, message: `${cur}/${tot}: ${name}` }),
        () => job.cancelled
      );
      clearGalleryUrls();
      state.mode = res.mode;
      state.folderName = res.folderName;
      state.rootHandle = res.rootHandle;
      state.photos = res.photos;
      state.selectedIds.clear();
      state.history = [];
      state.page = 0;
      state.category = "";
      updateTopBar();
      finishJob("completed", `Carpeta abierta: ${res.photos.length} imágenes listas.`);
      renderGallery();
    } catch (err) {
      state.job = null;
      renderJobBanner();
      if (err.name !== "AbortError") toast(err.message, "error");
    }
  } else {
    document.getElementById("fallback-dir-input").click();
  }
}

async function handleLoadDemo() {
  const job = startJob("Galería de prueba", "Generando 16 imágenes sintéticas...");
  try {
    clearGalleryUrls();
    const res = await generateDemoGallery();
    state.mode = res.mode;
    state.folderName = res.folderName;
    state.rootHandle = null;
    state.photos = res.photos;
    state.selectedIds.clear();
    state.history = [];
    state.page = 0;
    state.category = "";
    updateTopBar();
    finishJob("completed", "Galería de prueba cargada con duplicados exactos y visuales.");
    renderGallery();
  } catch (err) {
    finishJob("error", err.message);
  }
}

async function runAnalysisJob(mode) {
  if (!state.photos.length) {
    toast("Abre una carpeta local o carga la galería de prueba primero.", "warning");
    return;
  }
  const job = startJob("Análisis IA", "Preparando...");
  try {
    if (mode === "embeddings_only" || (mode === "both" && state.settings.active_architecture === "hybrid")) {
      const emb = await indexClipEmbeddings(
        state.photos,
        state.settings.local_device,
        (cur, tot, msg) => updateJob({ current: cur, total: tot, message: `Vectores CLIP: ${msg}` }),
        () => job.cancelled,
        waitIfPaused
      );
      if (job.cancelled) return finishJob("cancelled", "Análisis cancelado.");
      toast(`Vectores CLIP calculados: ${emb.indexed} (${emb.device}).`, "info");
      if (mode === "embeddings_only") {
        return finishJob("completed", `Embeddings locales listos (${emb.indexed} nuevos en ${emb.device}).`);
      }
    }

    if (mode === "zero_shot_local") {
      const zs = await classifyZeroShotBrowser(
        state.photos,
        state.settings.local_device,
        (cur, tot, msg) => updateJob({ current: cur, total: tot, message: `Clasificando en local: ${msg}` }),
        () => job.cancelled,
        waitIfPaused
      );
      if (job.cancelled) return finishJob("cancelled", "Clasificación cancelada.");
      renderGallery();
      return finishJob("completed", `${zs.classified} fotos categorizadas en local sin usar API (${zs.device}).`);
    }

    // Free cloud/local API analysis
    const usable = getUsableProviders(state.settings);
    if (!usable.length) {
      if (mode === "both" && state.settings.active_architecture === "hybrid") {
        return finishJob("completed", "Vectores locales listos. Añade una clave en 'Configuración y APIs' para descripciones detalladas.");
      }
      return finishJob("error", "No hay ninguna API gratuita activa con clave. Ve a 'Configuración y APIs'.");
    }

    const targets = state.photos.filter((p) => !p.aiProvider || p.aiProvider === "demo-sintetica" || p.aiProvider === "clip-web");
    const bySha = new Map();
    const uniqueTargets = [];
    for (const p of targets) {
      if (state.settings.skip_duplicate_ai_calls && p.sha256 && bySha.has(p.sha256)) continue;
      if (p.sha256) bySha.set(p.sha256, p);
      uniqueTargets.push(p);
    }

    let ok = 0;
    let reused = 0;
    let errors = 0;
    for (let i = 0; i < uniqueTargets.length; i++) {
      if (job.cancelled) return finishJob("cancelled", "Análisis cancelado.");
      await waitIfPaused();
      if (job.cancelled) return finishJob("cancelled", "Análisis cancelado.");
      const p = uniqueTargets[i];
      updateJob({ current: i, total: uniqueTargets.length, message: `Analizando (${i + 1}/${uniqueTargets.length}): ${p.filename}` });
      try {
        const { meta, provider } = await analyzeWithProviders(p.file, state.settings);
        p.aiCategory = meta.category;
        p.aiTitle = meta.title;
        p.aiDescription = meta.description;
        p.aiTags = meta.tags;
        p.aiSlug = meta.suggested_slug;
        p.aiProvider = provider;
        ok++;
        if (state.settings.skip_duplicate_ai_calls && p.sha256) {
          state.photos.forEach((other) => {
            if (other.id !== p.id && other.sha256 === p.sha256) {
              other.aiCategory = meta.category;
              other.aiTitle = meta.title;
              other.aiDescription = meta.description;
              other.aiTags = [...meta.tags];
              other.aiSlug = meta.suggested_slug;
              other.aiProvider = `${provider} (copia)`;
              reused++;
            }
          });
        }
      } catch (err) {
        if (err.code === "ALL_RATE_LIMITED") {
          job.paused = true;
          updateJob({ current: i, total: uniqueTargets.length });
          renderGallery();
          return finishJob("paused_quota", err.message);
        }
        errors++;
      }
      updateJob({ current: i + 1, total: uniqueTargets.length });
    }
    renderGallery();
    finishJob("completed", `Catalogadas ${ok} fotos (${reused} copias ahorradas, ${errors} errores).`);
  } catch (err) {
    finishJob("error", err.message);
  }
}

// ---------- Tab 1: Gallery ----------
async function renderGallery() {
  const root = document.getElementById("tab-gallery");
  if (!state.photos.length) {
    root.innerHTML = `
      <div class="empty-state">
        <h3>Prueba FotoCatálogo IA directamente en tu navegador</h3>
        <p style="max-width:600px;margin:0 auto;">
          Sin instalar nada: abre una carpeta real de tu disco (en Chrome o Edge de Windows podrás renombrar y crear subcarpetas reales)
          o carga la galería de prueba con 16 fotos sintéticas para explorar duplicados, similitud, búsqueda y organización al instante.
        </p>
        <div class="welcome-actions">
          <button id="wl-open-btn" class="btn btn-primary">Abrir carpeta local de fotos</button>
          <button id="wl-demo-btn" class="btn btn-secondary">Cargar galería de prueba ahora</button>
        </div>
        <p style="font-size:11.5px;margin-top:18px;opacity:0.8;">
          Nota: tus fotos nunca se suben a ningún servidor propio. Solo salen si configuras una API externa y pulsas analizar.
        </p>
      </div>
    `;
    root.querySelector("#wl-open-btn").addEventListener("click", handleOpenLocalFolder);
    root.querySelector("#wl-demo-btn").addEventListener("click", handleLoadDemo);
    return;
  }

  let scoreMap = new Map();
  let usedEngine = state.settings.active_architecture;
  if (state.search.trim()) {
    if (state.settings.active_architecture === "hybrid") {
      const h = await hybridSearchScores(state.photos, state.search, state.settings.local_device);
      scoreMap = h.scores;
      usedEngine = h.engine;
    } else {
      scoreMap = textSearchScores(state.photos, state.search);
      usedEngine = "lightweight";
    }
  }

  const catCounts = new Map();
  state.photos.forEach((p) => {
    const c = p.aiCategory || "Sin analizar";
    catCounts.set(c, (catCounts.get(c) || 0) + 1);
  });
  const sortedCats = Array.from(catCounts.entries()).sort((a, b) => b[1] - a[1]);

  let filtered = state.photos.filter((p) => {
    if (state.category && (p.aiCategory || "Sin analizar") !== state.category) return false;
    if (state.onlyUnanalyzed && p.aiCategory) return false;
    if (state.search.trim() && !scoreMap.has(p.id)) return false;
    return true;
  });

  filtered.sort((a, b) => {
    if (state.sort === "relevance" && state.search.trim()) return (scoreMap.get(b.id) || 0) - (scoreMap.get(a.id) || 0);
    if (state.sort === "name_desc") return b.filename.localeCompare(a.filename);
    if (state.sort === "date_desc") return (b.lastModified || 0) - (a.lastModified || 0);
    if (state.sort === "date_asc") return (a.lastModified || 0) - (b.lastModified || 0);
    if (state.sort === "size_desc") return (b.sizeBytes || 0) - (a.sizeBytes || 0);
    if (state.sort === "category") return (a.aiCategory || "ZZZ").localeCompare(b.aiCategory || "ZZZ") || a.filename.localeCompare(b.filename);
    return a.filename.localeCompare(b.filename);
  });

  const total = filtered.length;
  const totalPages = Math.max(1, Math.ceil(total / PAGE_SIZE));
  if (state.page >= totalPages) state.page = totalPages - 1;
  const pageItems = filtered.slice(state.page * PAGE_SIZE, (state.page + 1) * PAGE_SIZE);
  state.visibleIds = pageItems.map((p) => p.id);
  const dupSet = getExactDupHashSet();

  root.innerHTML = `
    <div class="card">
      <div class="toolbar">
        <div style="display:flex;gap:6px;align-items:center;flex-wrap:wrap;">
          <select id="gal-mode" class="select-input">
            <option value="both">Análisis completo (local + API)</option>
            <option value="api_only">Solo API gratuita (etiquetas/descripción)</option>
            <option value="embeddings_only">Solo vectores CLIP locales</option>
            <option value="zero_shot_local">Categorizar sin API (CLIP local)</option>
          </select>
          <button id="gal-analyze-btn" class="btn btn-primary btn-sm">Analizar con IA</button>
        </div>
        <div class="toolbar-search">
          <input id="gal-search" class="text-input" value="${esc(state.search)}" placeholder="Buscar por contenido o nombre (ej: perro, playa, factura)..." />
          <button id="gal-search-btn" class="btn btn-primary btn-sm">Buscar</button>
          <button id="gal-clear-btn" class="btn btn-ghost btn-sm">Limpiar</button>
        </div>
        <select id="gal-sort" class="select-input">
          <option value="name_asc" ${state.sort === "name_asc" ? "selected" : ""}>Nombre (A → Z)</option>
          <option value="name_desc" ${state.sort === "name_desc" ? "selected" : ""}>Nombre (Z → A)</option>
          <option value="category" ${state.sort === "category" ? "selected" : ""}>Contenido / Categoría</option>
          <option value="date_desc" ${state.sort === "date_desc" ? "selected" : ""}>Más recientes</option>
          <option value="date_asc" ${state.sort === "date_asc" ? "selected" : ""}>Más antiguas</option>
          <option value="size_desc" ${state.sort === "size_desc" ? "selected" : ""}>Mayor tamaño</option>
          <option value="relevance" ${state.sort === "relevance" ? "selected" : ""}>Relevancia</option>
        </select>
      </div>
      <div class="toolbar" style="justify-content:space-between;margin-bottom:8px;">
        <div style="display:flex;gap:8px;align-items:center;flex-wrap:wrap;">
          <button id="gal-sel-vis" class="btn btn-secondary btn-xs">Seleccionar visibles</button>
          <button id="gal-sel-inv" class="btn btn-secondary btn-xs">Invertir</button>
          <button id="gal-sel-none" class="btn btn-ghost btn-xs">Deseleccionar</button>
          <label style="display:flex;gap:5px;align-items:center;font-size:12px;color:var(--text-muted);">
            <input id="gal-unanalyzed" type="checkbox" ${state.onlyUnanalyzed ? "checked" : ""} /> Solo sin analizar
          </label>
        </div>
        <span style="font-size:12px;color:var(--text-muted);">${total} resultados · Motor: ${usedEngine === "hybrid" ? "B · Híbrida CLIP" : "A · Ultraligera"}</span>
      </div>
      <div class="chips-row">
        <button class="chip ${state.category === "" ? "active" : ""}" data-cat="">Todas (${state.photos.length})</button>
        ${sortedCats.map(([c, cnt]) => `<button class="chip ${state.category === c ? "active" : ""}" data-cat="${esc(c)}">${esc(c)} (${cnt})</button>`).join("")}
      </div>
    </div>

    <div class="photo-grid" style="margin-top:14px;">
      ${pageItems.map((p) => {
        const isSel = state.selectedIds.has(p.id);
        const dupBadge = dupSet.has(p.sha256) ? `<span class="badge badge-amber">Duplicada</span>` : "";
        const scoreBadge = scoreMap.has(p.id) ? `<span class="badge badge-emerald">${Math.round(scoreMap.get(p.id) * 100)}%</span>` : "";
        return `
        <div class="photo-card ${isSel ? "selected" : ""}" data-photo-id="${p.id}">
          <div class="photo-thumb-wrap" data-open="${p.id}">
            <img src="${esc(p.thumbUrl)}" loading="lazy" alt="${esc(p.filename)}" />
            <div class="photo-check" data-chk="${p.id}">${isSel ? "✓" : ""}</div>
            <div class="photo-overlay-badges">${dupBadge}${scoreBadge}</div>
          </div>
          <div class="photo-meta">
            <div class="photo-name" title="${esc(p.relPath)}">${esc(p.filename)}</div>
            <div class="photo-sub">
              <span>${p.width}×${p.height}</span>
              <span>${formatBytes(p.sizeBytes)}</span>
            </div>
          </div>
          <div class="photo-card-footer">
            <span class="badge ${p.aiCategory ? "badge-indigo" : "badge-slate"}">${esc(p.aiCategory || "Pendiente")}</span>
            <button class="btn btn-ghost btn-xs" data-open="${p.id}">Similares</button>
          </div>
        </div>`;
      }).join("") || `<div class="empty-state" style="grid-column:1/-1;"><h3>Sin coincidencias</h3></div>`}
    </div>

    ${totalPages > 1 ? `
      <div class="pagination">
        <button id="pg-prev" class="btn btn-secondary btn-sm" ${state.page <= 0 ? "disabled" : ""}>← Anterior</button>
        <span style="font-size:12.5px;color:var(--text-muted);">Página ${state.page + 1} de ${totalPages}</span>
        <button id="pg-next" class="btn btn-secondary btn-sm" ${state.page + 1 >= totalPages ? "disabled" : ""}>Siguiente →</button>
      </div>` : ""}
  `;

  root.querySelector("#gal-analyze-btn").addEventListener("click", () => runAnalysisJob(root.querySelector("#gal-mode").value));
  const sInp = root.querySelector("#gal-search");
  const doSearch = () => {
    state.search = sInp.value.trim();
    if (state.search) state.sort = "relevance";
    else if (state.sort === "relevance") state.sort = "name_asc";
    state.page = 0;
    renderGallery();
  };
  root.querySelector("#gal-search-btn").addEventListener("click", doSearch);
  sInp.addEventListener("keydown", (e) => { if (e.key === "Enter") doSearch(); });
  root.querySelector("#gal-clear-btn").addEventListener("click", () => {
    state.search = "";
    state.sort = "name_asc";
    state.page = 0;
    renderGallery();
  });
  root.querySelector("#gal-sort").addEventListener("change", (e) => { state.sort = e.target.value; state.page = 0; renderGallery(); });
  root.querySelector("#gal-unanalyzed").addEventListener("change", (e) => { state.onlyUnanalyzed = e.target.checked; state.page = 0; renderGallery(); });
  root.querySelector("#gal-sel-vis").addEventListener("click", () => {
    const merged = new Set(state.selectedIds);
    state.visibleIds.forEach((id) => merged.add(id));
    setSelected([...merged]);
  });
  root.querySelector("#gal-sel-inv").addEventListener("click", () => {
    const next = new Set(state.selectedIds);
    state.visibleIds.forEach((id) => { if (next.has(id)) next.delete(id); else next.add(id); });
    setSelected([...next]);
  });
  root.querySelector("#gal-sel-none").addEventListener("click", () => setSelected([]));
  root.querySelectorAll(".chip[data-cat]").forEach((b) => b.addEventListener("click", () => {
    state.category = b.dataset.cat;
    state.page = 0;
    renderGallery();
  }));
  root.querySelectorAll("[data-chk]").forEach((el) => el.addEventListener("click", (e) => {
    e.stopPropagation();
    toggleSelect(Number(el.dataset.chk), e.shiftKey);
  }));
  root.querySelectorAll("[data-open]").forEach((el) => el.addEventListener("click", () => openLightbox(Number(el.dataset.open))));
  const prev = root.querySelector("#pg-prev");
  const next = root.querySelector("#pg-next");
  if (prev) prev.addEventListener("click", () => { state.page--; renderGallery(); });
  if (next) next.addEventListener("click", () => { state.page++; renderGallery(); });
}

// ---------- Tab 2: Duplicates & Similarity ----------
function renderDuplicates() {
  const root = document.getElementById("tab-duplicates");
  if (!state.photos.length) {
    root.innerHTML = `<div class="empty-state"><h3>Carga una carpeta o la galería de prueba primero</h3></div>`;
    return;
  }

  const dups = findDuplicates(state.photos, state.dupHamming);
  const archToUse = state.dupArchOverride || state.settings.active_architecture;
  const clusterRes = state.dupSubMode === "clusters"
    ? clusterSimilar(state.photos, state.dupSimThresh, archToUse)
    : { engine: archToUse, clusters: [] };

  const groups = state.dupSubMode === "exact"
    ? dups.exactGroups
    : state.dupSubMode === "near"
    ? dups.nearGroups
    : clusterRes.clusters;
  state.dupLastGroups = groups;

  root.innerHTML = `
    <div class="card">
      <div class="subtabs">
        <button class="btn btn-sm ${state.dupSubMode === "exact" ? "btn-primary" : "btn-secondary"}" data-dsub="exact">Duplicados exactos (${dups.exactGroups.length})</button>
        <button class="btn btn-sm ${state.dupSubMode === "near" ? "btn-primary" : "btn-secondary"}" data-dsub="near">Casi duplicados (${dups.nearGroups.length})</button>
        <button class="btn btn-sm ${state.dupSubMode === "clusters" ? "btn-primary" : "btn-secondary"}" data-dsub="clusters">Grupos por similitud</button>
      </div>
      <div class="toolbar" style="margin-bottom:0;">
        <div class="field ${state.dupSubMode === "clusters" ? "hidden" : ""}" style="min-width:210px;">
          <label>Sensibilidad visual (Hamming ≤ ${state.dupHamming})</label>
          <input id="dup-h" type="range" min="0" max="16" step="1" value="${state.dupHamming}" />
        </div>
        <div class="field ${state.dupSubMode !== "clusters" ? "hidden" : ""}" style="min-width:220px;">
          <label>Umbral similitud (≥ ${Math.round(state.dupSimThresh * 100)}%)</label>
          <input id="dup-s" type="range" min="0.45" max="0.97" step="0.01" value="${state.dupSimThresh}" />
        </div>
        <div class="field">
          <label>Motor</label>
          <select id="dup-arch" class="select-input">
            <option value="" ${state.dupArchOverride === "" ? "selected" : ""}>Arquitectura activa</option>
            <option value="lightweight" ${state.dupArchOverride === "lightweight" ? "selected" : ""}>A · Ultraligera</option>
            <option value="hybrid" ${state.dupArchOverride === "hybrid" ? "selected" : ""}>B · Híbrida CLIP</option>
          </select>
        </div>
        <button id="dup-sel-copies" class="btn btn-secondary btn-sm" style="margin-top:16px;">Seleccionar copias (conservar 1.ª)</button>
        <button id="dup-trash-btn" class="btn btn-danger btn-sm" style="margin-top:16px;">Enviar seleccionadas a descarte</button>
      </div>
    </div>

    <div style="margin:12px 0;font-size:12.5px;color:var(--text-muted);">
      ${state.dupSubMode === "clusters"
        ? `${groups.length} grupos por similitud · Motor usado: ${clusterRes.engine === "hybrid" ? "B · Híbrida CLIP" : "A · Ultraligera"}`
        : `${dups.exactGroups.length} grupos exactos (${dups.exactDupFiles} copias) · ${dups.nearGroups.length} grupos casi duplicados (${dups.nearDupFiles} copias)`}
    </div>

    ${groups.map((g, gi) => `
      <div class="group-card">
        <div class="group-header">
          <div>
            <strong>Grupo #${gi + 1}</strong> · ${g.count} fotos
            <span class="badge ${g.type === "exact" ? "badge-amber" : "badge-indigo"}" style="margin-left:6px;">${Math.round(g.similarity * 100)}% similitud</span>
          </div>
          <button class="btn btn-secondary btn-xs" data-sel-grp="${gi}">Seleccionar copias excepto 1.ª</button>
        </div>
        <div class="group-grid">
          ${g.photos.map((p, pi) => {
            const isSel = state.selectedIds.has(p.id);
            return `
            <div class="photo-card ${isSel ? "selected" : ""}" data-photo-id="${p.id}">
              <div class="photo-thumb-wrap" data-open="${p.id}">
                <img src="${esc(p.thumbUrl)}" alt="${esc(p.filename)}" />
                <div class="photo-check" data-chk="${p.id}">${isSel ? "✓" : ""}</div>
                ${pi === 0 ? `<div class="photo-overlay-badges"><span class="badge badge-emerald">Mejor</span></div>` : ""}
              </div>
              <div class="photo-meta">
                <div class="photo-name">${esc(p.filename)}</div>
                <div class="photo-sub"><span>${p.width}×${p.height}</span><span>${formatBytes(p.sizeBytes)}</span></div>
              </div>
            </div>`;
          }).join("")}
        </div>
      </div>
    `).join("") || `<div class="empty-state"><h3>No hay grupos con este umbral</h3><p style="margin-top:6px;">Mueve el deslizador para ajustar la sensibilidad.</p></div>`}
  `;

  root.querySelectorAll("[data-dsub]").forEach((b) => b.addEventListener("click", () => {
    state.dupSubMode = b.dataset.dsub;
    renderDuplicates();
  }));
  root.querySelector("#dup-h").addEventListener("change", (e) => { state.dupHamming = Number(e.target.value); renderDuplicates(); });
  root.querySelector("#dup-s").addEventListener("change", (e) => { state.dupSimThresh = Number(e.target.value); renderDuplicates(); });
  root.querySelector("#dup-arch").addEventListener("change", (e) => { state.dupArchOverride = e.target.value; renderDuplicates(); });
  root.querySelector("#dup-sel-copies").addEventListener("click", () => {
    const ids = [];
    state.dupLastGroups.forEach((g) => g.photos.slice(1).forEach((p) => ids.push(p.id)));
    setSelected(ids);
    toast(`${ids.length} copias seleccionadas (se conservó la mejor de cada grupo).`, "success");
  });
  root.querySelectorAll("[data-sel-grp]").forEach((b) => b.addEventListener("click", () => {
    const g = state.dupLastGroups[Number(b.dataset.selGrp)];
    const merged = new Set(state.selectedIds);
    g.photos.slice(1).forEach((p) => merged.add(p.id));
    setSelected([...merged]);
  }));
  root.querySelector("#dup-trash-btn").addEventListener("click", handleSafeTrashSelected);
  root.querySelectorAll("[data-chk]").forEach((el) => el.addEventListener("click", (e) => {
    e.stopPropagation();
    toggleSelect(Number(el.dataset.chk));
  }));
  root.querySelectorAll("[data-open]").forEach((el) => el.addEventListener("click", () => openLightbox(Number(el.dataset.open))));
}

async function handleSafeTrashSelected() {
  const photos = getSelectedPhotos();
  if (!photos.length) {
    toast("No hay fotos seleccionadas.", "warning");
    return;
  }
  if (state.mode === "input") {
    toast("Tu navegador está en modo solo lectura. Usa Chrome/Edge o la versión de escritorio Windows.", "warning");
    return;
  }
  const msg = state.mode === "fsa"
    ? `¿Mover ${photos.length} foto(s) a la subcarpeta segura .papelera_fotocatalogo? (El navegador no usa la Papelera del sistema, pero así no pierdes nada.)`
    : `¿Quitar ${photos.length} foto(s) de la galería de prueba?`;
  if (!confirm(msg)) return;

  let moved = 0;
  let failed = 0;
  for (const p of photos) {
    try {
      if (state.mode === "fsa") await movePhotoToSafeTrash(state.rootHandle, p);
      state.photos = state.photos.filter((x) => x.id !== p.id);
      moved++;
    } catch {
      failed++;
    }
  }
  state.history.unshift({
    id: Date.now(),
    type: "trash",
    createdAt: new Date().toISOString(),
    count: moved,
    failed,
    items: [],
    undone: false,
  });
  setSelected([]);
  toast(`${moved} fotos enviadas a descarte seguro (${failed} errores).`, "success");
  if (state.activeTab === "duplicates") renderDuplicates();
  else renderGallery();
}

// ---------- Tab 3: Organize Subfolders & History ----------
function buildSubfolderProposal() {
  const strategy = document.getElementById("org-strategy")?.value || "by_category";
  const includeUncat = document.getElementById("org-uncat")?.checked ?? true;
  const renameAi = document.getElementById("org-rename-ai")?.checked ?? false;
  const sourcePhotos = state.orgOnlySelected ? getSelectedPhotos() : state.photos;

  const reserved = new Set();
  const folderMap = new Map();
  const ops = [];

  sourcePhotos.forEach((p, idx) => {
    let rawCat = (p.aiCategory || "").trim();
    if (!rawCat) {
      if (!includeUncat) return;
      rawCat = "Sin clasificar";
    }
    const safeCat = sanitizeWindowsName(rawCat, 55, "Sin clasificar");
    const { year } = extractDateParts(p);
    const defaultRel = strategy === "by_year_category"
      ? `${year}/${safeCat}`
      : strategy === "by_category_year"
      ? `${safeCat}/${year}`
      : safeCat;

    const override = (state.orgCustomNames[defaultRel] || "").trim();
    const relDir = override
      ? override.split(/[\\/]+/).filter(Boolean).map((s) => sanitizeWindowsName(s, 55, "Carpeta")).join("/")
      : defaultRel;

    const { ext } = splitName(p.filename);
    const desiredName = renameAi && (p.aiSlug || p.aiTitle)
      ? `${renderPatternName(p, "{date}_{slug}", "", "", "", "", false, idx + 1)}${ext}`
      : p.filename;

    const uniq = resolveUniqueName(relDir, desiredName, reserved, p.relPath.toLowerCase());
    if (!folderMap.has(defaultRel)) {
      folderMap.set(defaultRel, { key: defaultRel, name: relDir, count: 0, samples: [] });
    }
    const fg = folderMap.get(defaultRel);
    fg.count++;
    if (fg.samples.length < 4) fg.samples.push(p.thumbUrl);

    ops.push({
      photo: p,
      folderKey: defaultRel,
      oldRel: p.relPath,
      oldDir: p.dirRel,
      oldName: p.filename,
      newDir: relDir,
      newName: uniq.name,
      newRel: uniq.fullRel,
      conflict: uniq.conflict,
      changed: uniq.fullRel.toLowerCase() !== p.relPath.toLowerCase() || uniq.name !== p.filename,
    });
  });

  state.orgProposal = {
    folders: Array.from(folderMap.values()).sort((a, b) => b.count - a.count),
    ops,
  };
}

function renderOrganize() {
  const root = document.getElementById("tab-organize");
  const propHtml = state.orgProposal ? (() => {
    const activeOps = state.orgProposal.ops.filter((o) => !state.orgUnchecked.has(o.folderKey) && o.changed);
    return `
    <div class="card" style="margin-top:14px;">
      <div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:10px;flex-wrap:wrap;gap:8px;">
        <strong>Subcarpetas propuestas (${state.orgProposal.folders.length}) · ${activeOps.length} movimientos</strong>
        <button id="org-apply-names" class="btn btn-secondary btn-xs">Aplicar nombres editados</button>
      </div>
      <div class="table-wrap" style="margin-bottom:14px;">
        <table>
          <thead><tr><th style="width:42px;">Usar</th><th>Categoría base</th><th>Subcarpeta (editable)</th><th>Fotos</th><th>Muestra</th></tr></thead>
          <tbody>
            ${state.orgProposal.folders.map((f) => `
              <tr>
                <td><input type="checkbox" class="org-fchk" data-fkey="${esc(f.key)}" ${state.orgUnchecked.has(f.key) ? "" : "checked"} /></td>
                <td style="color:var(--text-muted);">${esc(f.key)}</td>
                <td><input class="text-input org-fname" style="width:100%;" data-fkey="${esc(f.key)}" value="${esc(f.name)}" /></td>
                <td><span class="badge badge-indigo">${f.count}</span></td>
                <td><div style="display:flex;gap:4px;">${f.samples.map((u) => `<img src="${esc(u)}" style="width:32px;height:32px;object-fit:cover;border-radius:4px;" />`).join("")}</div></td>
              </tr>
            `).join("")}
          </tbody>
        </table>
      </div>
      <h4 style="margin-bottom:8px;">Vista previa de movimientos</h4>
      <div class="table-wrap" style="max-height:260px;overflow-y:auto;">
        <table>
          <thead><tr><th>Origen</th><th>Destino</th><th>Estado</th></tr></thead>
          <tbody>
            ${state.orgProposal.ops.slice(0, 60).map((o) => `
              <tr>
                <td style="font-size:11.5px;color:var(--text-muted);">${esc(o.oldRel)}</td>
                <td style="font-size:11.5px;"><strong>${esc(o.newRel)}</strong></td>
                <td>${state.orgUnchecked.has(o.folderKey) ? '<span class="badge badge-slate">Omitido</span>' : o.conflict ? '<span class="badge badge-amber">Ajustado</span>' : o.changed ? '<span class="badge badge-emerald">Mover</span>' : '<span class="badge badge-slate">Igual</span>'}</td>
              </tr>
            `).join("")}
          </tbody>
        </table>
      </div>
    </div>`;
  })() : "";

  root.innerHTML = `
    <div class="card">
      <h3 style="margin-bottom:6px;">Propuesta automática de subcarpetas</h3>
      <p style="font-size:12.5px;color:var(--text-muted);margin-bottom:14px;">
        Agrupa las imágenes por la categoría detectada (o año + categoría). En Chrome/Edge sobre carpeta real se crean las subcarpetas y se mueven los archivos en disco; en modo demo puedes probar el flujo completo sin riesgo.
      </p>
      <div class="form-grid" style="margin-bottom:12px;">
        <div class="field">
          <label>Estructura</label>
          <select id="org-strategy" class="select-input">
            <option value="by_category">Categoría/</option>
            <option value="by_year_category">Año / Categoría/</option>
            <option value="by_category_year">Categoría / Año/</option>
          </select>
        </div>
        <div class="field">
          <label>Opciones</label>
          <label style="display:flex;gap:6px;align-items:center;font-weight:400;">
            <input id="org-sel-only" type="checkbox" ${state.orgOnlySelected ? "checked" : ""} /> Solo seleccionadas (${state.selectedIds.size})
          </label>
          <label style="display:flex;gap:6px;align-items:center;font-weight:400;">
            <input id="org-uncat" type="checkbox" checked /> Incluir sin clasificar
          </label>
          <label style="display:flex;gap:6px;align-items:center;font-weight:400;">
            <input id="org-rename-ai" type="checkbox" /> Renombrar también con fecha + slug IA
          </label>
        </div>
      </div>
      <div style="display:flex;gap:8px;flex-wrap:wrap;">
        <button id="org-gen-btn" class="btn btn-primary btn-sm">Generar propuesta de subcarpetas</button>
        <button id="org-exec-btn" class="btn btn-success btn-sm" ${!state.orgProposal || state.mode === "input" ? "disabled" : ""}>
          ${state.mode === "fsa" ? "Ejecutar en disco" : state.mode === "demo" ? "Ejecutar en galería demo" : "Solo vista previa"}
        </button>
      </div>
    </div>

    ${propHtml}

    <div class="card" style="margin-top:16px;">
      <h3 style="margin-bottom:10px;">Historial y Deshacer</h3>
      ${state.history.length ? `
        <div class="table-wrap">
          <table>
            <thead><tr><th>Fecha</th><th>Acción</th><th>Resultado</th><th>Estado</th><th>Deshacer</th></tr></thead>
            <tbody>
              ${state.history.map((h) => `
                <tr>
                  <td>${esc(formatDate(h.createdAt))}</td>
                  <td><span class="badge badge-indigo">${esc(h.type)}</span></td>
                  <td>${h.count} ok · ${h.failed} err</td>
                  <td>${h.undone ? '<span class="badge badge-slate">Deshecho</span>' : h.type === "trash" ? '<span class="badge badge-amber">En descarte</span>' : '<span class="badge badge-emerald">Aplicado</span>'}</td>
                  <td>${!h.undone && h.items && h.items.length ? `<button class="btn btn-secondary btn-xs" data-undo="${h.id}">Deshacer</button>` : "—"}</td>
                </tr>
              `).join("")}
            </tbody>
          </table>
        </div>` : `<div style="color:var(--text-muted);font-size:12.5px;">Aún no hay operaciones ejecutadas en esta sesión.</div>`}
    </div>
  `;

  root.querySelector("#org-sel-only").addEventListener("change", (e) => { state.orgOnlySelected = e.target.checked; });
  root.querySelector("#org-gen-btn").addEventListener("click", () => {
    if (!state.photos.length) return toast("Abre una carpeta o la galería de prueba primero.", "warning");
    state.orgCustomNames = {};
    state.orgUnchecked.clear();
    buildSubfolderProposal();
    renderOrganize();
  });
  root.querySelectorAll(".org-fchk").forEach((c) => c.addEventListener("change", () => {
    if (c.checked) state.orgUnchecked.delete(c.dataset.fkey);
    else state.orgUnchecked.add(c.dataset.fkey);
    renderOrganize();
  }));
  const applyNames = root.querySelector("#org-apply-names");
  if (applyNames) applyNames.addEventListener("click", () => {
    root.querySelectorAll(".org-fname").forEach((inp) => { state.orgCustomNames[inp.dataset.fkey] = inp.value.trim(); });
    buildSubfolderProposal();
    renderOrganize();
  });
  root.querySelector("#org-exec-btn").addEventListener("click", async () => {
    if (!state.orgProposal) return;
    const ops = state.orgProposal.ops.filter((o) => !state.orgUnchecked.has(o.folderKey) && o.changed);
    if (!ops.length) return;
    const done = [];
    let failed = 0;
    for (const op of ops) {
      try {
        if (state.mode === "fsa") await moveDiskPhoto(state.rootHandle, op.photo, op.newDir, op.newName);
        else {
          op.photo.dirRel = op.newDir;
          op.photo.filename = op.newName;
          op.photo.relPath = op.newRel;
        }
        done.push({ photo: op.photo, oldDir: op.oldDir, oldName: op.oldName, newDir: op.newDir, newName: op.newName });
      } catch {
        failed++;
      }
    }
    if (done.length) {
      state.history.unshift({ id: Date.now(), type: "organize", createdAt: new Date().toISOString(), count: done.length, failed, items: done, undone: false });
    }
    toast(`Organizadas ${done.length} fotos en subcarpetas (${failed} errores).`, failed ? "warning" : "success");
    state.orgProposal = null;
    renderOrganize();
  });
  root.querySelectorAll("[data-undo]").forEach((b) => b.addEventListener("click", async () => {
    const entry = state.history.find((h) => h.id === Number(b.dataset.undo));
    if (!entry || entry.undone) return;
    let restored = 0;
    for (const it of [...entry.items].reverse()) {
      try {
        if (state.mode === "fsa") await moveDiskPhoto(state.rootHandle, it.photo, it.oldDir, it.oldName);
        else {
          it.photo.dirRel = it.oldDir;
          it.photo.filename = it.oldName;
          it.photo.relPath = it.oldDir ? `${it.oldDir}/${it.oldName}` : it.oldName;
        }
        restored++;
      } catch {
        // skip
      }
    }
    entry.undone = true;
    toast(`Lote deshecho: ${restored} fotos restauradas.`, "success");
    renderOrganize();
  }));
}

// ---------- Tab 4: Benchmark A vs B ----------
function renderBenchmark() {
  const root = document.getElementById("tab-benchmark");
  const hist = loadBenchmarkHistory();
  const latest = hist[0] || null;
  const maxFps = latest ? Math.max(latest.archA.fps || 0.1, latest.archB.fps || 0.1) : 1;

  root.innerHTML = `
    <div class="card">
      <h3>Hardware del navegador detectado</h3>
      <div style="font-size:12.5px;color:var(--text-muted);margin-top:6px;">
        <div><strong>Hilos CPU lógicos:</strong> ${navigator.hardwareConcurrency || "No reportado"}</div>
        <div><strong>Aceleración WebGPU / WASM:</strong> ${esc(getClipDeviceLabel())}</div>
        <div><strong>Acceso directo a carpetas (File System Access):</strong> ${supportsFileSystemAccess() ? '<span class="badge badge-emerald">Disponible (Chrome/Edge)</span>' : '<span class="badge badge-amber">Solo lectura en este navegador</span>'}</div>
      </div>
    </div>

    <div class="card" style="margin-top:14px;">
      <div style="display:flex;justify-content:space-between;align-items:center;flex-wrap:wrap;gap:10px;">
        <div>
          <h3>Comparativa A (Ultraligera) vs B (Híbrida CLIP)</h3>
          <p style="font-size:12px;color:var(--text-muted);">Mide ambas arquitecturas sobre tus fotos cargadas. La primera ejecución de B descarga el modelo CLIP.</p>
        </div>
        <div style="display:flex;gap:8px;align-items:center;">
          <select id="bm-size" class="select-input">
            <option value="8">8 fotos</option>
            <option value="16" selected>16 fotos</option>
            <option value="32">32 fotos</option>
          </select>
          <button id="bm-run" class="btn btn-primary btn-sm">Ejecutar comparativa</button>
        </div>
      </div>
    </div>

    ${latest ? `
      <div class="card" style="margin-top:14px;">
        <h3 style="margin-bottom:8px;">Última comparativa (${latest.sampleSize} fotos)</h3>
        <div class="card" style="background:var(--bg-canvas);border-color:var(--accent);margin-bottom:12px;">
          <strong>Veredicto:</strong> ${esc(latest.verdict)}
        </div>
        <div class="table-wrap">
          <table>
            <thead><tr><th>Métrica</th><th>A · Ultraligera</th><th>B · Híbrida CLIP</th></tr></thead>
            <tbody>
              <tr><td>Motor</td><td>${esc(latest.archA.provider)}</td><td>${esc(latest.archB.provider)}</td></tr>
              <tr><td>Carga del modelo</td><td>0 s</td><td>${latest.archB.loadSec !== null ? `${latest.archB.loadSec} s` : "—"}</td></tr>
              <tr><td>Procesado</td><td>${latest.archA.inferenceSec} s</td><td>${latest.archB.inferenceSec !== null ? `${latest.archB.inferenceSec} s` : "—"}</td></tr>
              <tr>
                <td>Velocidad (fotos/s)</td>
                <td>${latest.archA.fps} fotos/s<div class="bench-bar-track" style="margin-top:4px;"><div class="bench-bar-fill-a" style="width:${Math.round((latest.archA.fps / maxFps) * 100)}%"></div></div></td>
                <td>${latest.archB.fps !== null ? `${latest.archB.fps} fotos/s<div class="bench-bar-track" style="margin-top:4px;"><div class="bench-bar-fill-b" style="width:${Math.round((latest.archB.fps / maxFps) * 100)}%"></div></div>` : esc(latest.archB.message || "Error")}</td>
              </tr>
              <tr><td>Grupos similares</td><td>${latest.archA.clusters}</td><td>${latest.archB.clusters ?? "—"}</td></tr>
              <tr><td>Búsqueda visual offline</td><td><span class="badge badge-amber">No</span></td><td><span class="badge badge-emerald">Sí (0 APIs)</span></td></tr>
            </tbody>
          </table>
        </div>
      </div>` : `<div class="empty-state" style="margin-top:14px;"><h3>Sin comparativas guardadas aún</h3><p style="margin-top:6px;">Pulsa <strong>Ejecutar comparativa</strong> tras cargar una carpeta o la galería de prueba.</p></div>`}
  `;

  root.querySelector("#bm-run").addEventListener("click", async () => {
    if (!state.photos.length) return toast("Carga primero una carpeta o la galería de prueba.", "warning");
    const size = Number(root.querySelector("#bm-size").value);
    startJob(`Comparativa A vs B (${size} fotos)`, "Iniciando benchmark...");
    try {
      const run = await runBrowserBenchmark(state.photos, size, state.settings.local_device, (c, t, m) => updateJob({ current: c, total: t, message: m }));
      saveBenchmarkRun(run);
      finishJob("completed", "Comparativa completada.");
      renderBenchmark();
    } catch (err) {
      finishJob("error", err.message);
    }
  });
}

// ---------- Tab 5: Config & Free API Advisor ----------
function renderConfig() {
  const root = document.getElementById("tab-config");
  const s = state.settings;
  if (!state.workingProviders.length) {
    state.workingProviders = JSON.parse(JSON.stringify(s.providers || []));
  }
  const advMap = Object.fromEntries(PROVIDER_ADVISOR.map((a) => [a.id, a]));

  root.innerHTML = `
    <div class="card">
      <h3 style="margin-bottom:12px;">Ajustes generales (guardados solo en este navegador)</h3>
      <div class="form-grid">
        <div class="field">
          <label>Arquitectura activa</label>
          <select id="cfg-arch" class="select-input">
            <option value="lightweight" ${s.active_architecture === "lightweight" ? "selected" : ""}>A · Ultraligera (instantánea, API-first + hash/color)</option>
            <option value="hybrid" ${s.active_architecture === "hybrid" ? "selected" : ""}>B · Híbrida (CLIP WebGPU/WASM + APIs gratuitas)</option>
          </select>
        </div>
        <div class="field">
          <label>Acelerador para Arquitectura B</label>
          <select id="cfg-device" class="select-input">
            <option value="auto" ${s.local_device === "auto" ? "selected" : ""}>Automático (WebGPU si existe, si no WASM CPU)</option>
            <option value="cpu" ${s.local_device === "cpu" ? "selected" : ""}>Forzar CPU (WASM)</option>
          </select>
        </div>
        <div class="field">
          <label>Redimensión antes de enviar a API</label>
          <select id="cfg-maxpx" class="select-input">
            <option value="512" ${Number(s.max_upload_px) === 512 ? "selected" : ""}>512 px (ahorro máximo)</option>
            <option value="768" ${Number(s.max_upload_px) === 768 ? "selected" : ""}>768 px (recomendado)</option>
            <option value="1024" ${Number(s.max_upload_px) === 1024 ? "selected" : ""}>1024 px (mejor texto/documentos)</option>
          </select>
        </div>
        <div class="field">
          <label>Ritmo máximo (req/min por API)</label>
          <input id="cfg-rpm" type="number" min="1" max="120" class="text-input" value="${s.api_rpm_limit}" />
        </div>
        <div class="field">
          <label>Optimización</label>
          <label style="display:flex;gap:6px;align-items:center;font-weight:400;margin-top:6px;">
            <input id="cfg-skipdup" type="checkbox" ${s.skip_duplicate_ai_calls ? "checked" : ""} /> Reutilizar análisis en copias exactas
          </label>
        </div>
      </div>
      <div style="margin-top:14px;display:flex;gap:10px;align-items:center;flex-wrap:wrap;">
        <button id="cfg-save" class="btn btn-primary btn-sm">Guardar configuración</button>
        <span style="font-size:11.5px;color:var(--text-muted);">Las claves se guardan únicamente en el almacenamiento local de tu navegador; nunca pasan por ningún servidor nuestro.</span>
      </div>
    </div>

    <div style="margin:18px 0 10px;">
      <h3>Guía de APIs gratuitas recomendadas</h3>
      <p style="font-size:12.5px;color:var(--text-muted);">Prioridad 1 → 5 con salto automático si un proveedor devuelve cuota agotada (HTTP 429).</p>
    </div>

    ${state.workingProviders.map((p, idx) => {
      const adv = advMap[p.id] || {};
      const badgeCls = adv.badge_type === "recommended" ? "badge-emerald" : adv.badge_type === "warning" ? "badge-amber" : adv.badge_type === "local" ? "badge-indigo" : "badge-slate";
      return `
      <div class="provider-card ${p.enabled ? "enabled" : ""}" data-pid="${esc(p.id)}">
        <div class="provider-header">
          <div>
            <div style="display:flex;align-items:center;gap:8px;flex-wrap:wrap;">
              <strong>#${idx + 1} · ${esc(adv.name || p.id)}</strong>
              <span class="badge ${badgeCls}">${esc(adv.badge || "")}</span>
              ${p.api_key ? `<span class="badge badge-emerald">Clave guardada</span>` : ""}
            </div>
            <div style="font-size:12px;color:var(--text-muted);margin-top:4px;">${esc(adv.quotaNote || "")}</div>
          </div>
          <div style="display:flex;gap:6px;align-items:center;">
            <button class="btn btn-secondary btn-xs" data-up="${idx}" ${idx === 0 ? "disabled" : ""}>↑</button>
            <button class="btn btn-secondary btn-xs" data-down="${idx}" ${idx === state.workingProviders.length - 1 ? "disabled" : ""}>↓</button>
            <label style="display:flex;gap:5px;align-items:center;font-size:12px;margin-left:6px;">
              <input type="checkbox" class="p-en" ${p.enabled ? "checked" : ""} ${!adv.browserSupported ? "disabled" : ""} /> Activo
            </label>
          </div>
        </div>
        <div class="provider-pros-cons">
          <div><strong style="color:var(--emerald);">Ventajas</strong><ul>${(adv.pros || []).map((t) => `<li>${esc(t)}</li>`).join("")}</ul></div>
          <div><strong style="color:var(--amber);">Limitaciones</strong><ul>${(adv.cons || []).map((t) => `<li>${esc(t)}</li>`).join("")}</ul></div>
        </div>
        ${adv.browserSupported ? `
        <div class="form-grid">
          ${adv.requiresKey ? `
            <div class="field">
              <label>API Key ${p.api_key ? `(${esc(maskKeyPreview(p.api_key))})` : ""}</label>
              <input type="password" class="text-input p-key" placeholder="${p.api_key ? "Vacío = mantener clave actual" : "Pega tu API key"}" />
            </div>` : ""}
          ${adv.usesBaseUrl ? `
            <div class="field">
              <label>URL local Ollama</label>
              <input type="text" class="text-input p-url" value="${esc(p.base_url || "http://127.0.0.1:11434")}" />
            </div>` : ""}
          <div class="field">
            <label>Modelo</label>
            <div style="display:flex;gap:6px;">
              <input type="text" class="text-input p-model" style="flex:1;" list="dl-${esc(p.id)}" value="${esc(p.model || adv.defaultModel || "")}" />
              <datalist id="dl-${esc(p.id)}">${(adv.suggestedModels || []).map((m) => `<option value="${esc(m)}"></option>`).join("")}</datalist>
              <button class="btn btn-secondary btn-xs" data-models="${esc(p.id)}">Modelos</button>
            </div>
          </div>
        </div>
        <div style="display:flex;justify-content:space-between;align-items:center;margin-top:10px;flex-wrap:wrap;gap:8px;">
          <div style="display:flex;gap:8px;align-items:center;">
            <button class="btn btn-secondary btn-sm" data-test="${esc(p.id)}">Probar conexión</button>
            <span class="p-msg" style="font-size:12px;color:var(--text-muted);"></span>
          </div>
          <a href="${esc(adv.keyUrl || "#")}" target="_blank" rel="noopener noreferrer" class="btn btn-ghost btn-xs" style="color:#a5b4fc;text-decoration:none;">Obtener clave / más info ↗</a>
        </div>` : `<div style="font-size:12px;color:var(--amber);">Disponible al ejecutar la edición instalable de Windows incluida en el repositorio.</div>`}
      </div>`;
    }).join("")}
  `;

  function harvest() {
    root.querySelectorAll(".provider-card").forEach((card, idx) => {
      const p = state.workingProviders[idx];
      if (!p) return;
      const en = card.querySelector(".p-en");
      if (en && !en.disabled) p.enabled = en.checked;
      p.priority = idx + 1;
      const m = card.querySelector(".p-model");
      if (m) p.model = m.value.trim();
      const u = card.querySelector(".p-url");
      if (u) p.base_url = u.value.trim();
      const k = card.querySelector(".p-key");
      if (k && k.value.trim()) p.api_key = k.value.trim();
    });
  }

  root.querySelectorAll("[data-up]").forEach((b) => b.addEventListener("click", () => {
    harvest();
    const i = Number(b.dataset.up);
    if (i > 0) { [state.workingProviders[i - 1], state.workingProviders[i]] = [state.workingProviders[i], state.workingProviders[i - 1]]; renderConfig(); }
  }));
  root.querySelectorAll("[data-down]").forEach((b) => b.addEventListener("click", () => {
    harvest();
    const i = Number(b.dataset.down);
    if (i < state.workingProviders.length - 1) { [state.workingProviders[i], state.workingProviders[i + 1]] = [state.workingProviders[i + 1], state.workingProviders[i]]; renderConfig(); }
  }));
  root.querySelectorAll("[data-test]").forEach((b) => b.addEventListener("click", async () => {
    harvest();
    const pid = b.dataset.test;
    const card = b.closest(".provider-card");
    const msgEl = card.querySelector(".p-msg");
    msgEl.style.color = "var(--text-muted)";
    msgEl.textContent = "Probando...";
    const pCfg = state.workingProviders.find((x) => x.id === pid);
    const res = await testProviderConnection(pCfg);
    msgEl.style.color = res.ok ? "var(--emerald)" : "var(--crimson)";
    msgEl.textContent = res.message;
  }));
  root.querySelectorAll("[data-models]").forEach((b) => b.addEventListener("click", async () => {
    harvest();
    const pid = b.dataset.models;
    const card = b.closest(".provider-card");
    const msgEl = card.querySelector(".p-msg");
    const dl = card.querySelector(`#dl-${pid}`);
    msgEl.textContent = "Cargando modelos...";
    try {
      const list = await fetchProviderModels(state.workingProviders.find((x) => x.id === pid));
      dl.innerHTML = list.map((m) => `<option value="${esc(m.id)}">${esc(m.label)}</option>`).join("");
      msgEl.style.color = "var(--emerald)";
      msgEl.textContent = `${list.length} modelos cargados.`;
    } catch (err) {
      msgEl.style.color = "var(--crimson)";
      msgEl.textContent = err.message;
    }
  }));
  root.querySelector("#cfg-save").addEventListener("click", () => {
    harvest();
    state.settings = saveSettings({
      ...state.settings,
      active_architecture: root.querySelector("#cfg-arch").value,
      local_device: root.querySelector("#cfg-device").value,
      max_upload_px: Number(root.querySelector("#cfg-maxpx").value),
      api_rpm_limit: Number(root.querySelector("#cfg-rpm").value),
      skip_duplicate_ai_calls: root.querySelector("#cfg-skipdup").checked,
      providers: state.workingProviders,
    });
    updateTopBar();
    toast("Configuración guardada en tu navegador.", "success");
    renderConfig();
  });
}

// ---------- Bootstrap ----------
function bootstrap() {
  if (!supportsFileSystemAccess()) {
    const b = document.getElementById("compat-banner");
    document.getElementById("compat-banner-text").textContent =
      "Este navegador no permite modificar carpetas locales directamente. Para renombrar y crear subcarpetas reales usa Chrome o Edge en Windows (o la versión instalable del repositorio).";
    b.classList.remove("hidden");
  }
  document.getElementById("compat-banner-close").addEventListener("click", () => {
    document.getElementById("compat-banner").classList.add("hidden");
  });

  document.getElementById("btn-open-local-folder").addEventListener("click", handleOpenLocalFolder);
  document.getElementById("btn-load-demo").addEventListener("click", handleLoadDemo);
  document.getElementById("fallback-dir-input").addEventListener("change", async (e) => {
    if (!e.target.files?.length) return;
    const job = startJob("Escaneando carpeta (solo lectura)", "Leyendo imágenes...");
    const res = await scanFallbackFileList(
      e.target.files,
      (cur, tot, name) => updateJob({ current: cur, total: tot, message: `${cur}/${tot}: ${name}` }),
      () => job.cancelled
    );
    clearGalleryUrls();
    state.mode = res.mode;
    state.folderName = res.folderName;
    state.rootHandle = null;
    state.photos = res.photos;
    state.selectedIds.clear();
    updateTopBar();
    finishJob("completed", `Cargadas ${res.photos.length} imágenes en modo solo lectura.`);
    renderGallery();
  });

  document.querySelectorAll(".nav-tab").forEach((b) => b.addEventListener("click", () => switchTab(b.dataset.tab)));
  document.querySelectorAll(".arch-pill").forEach((b) => b.addEventListener("click", () => {
    state.settings.active_architecture = b.dataset.arch;
    saveSettings(state.settings);
    updateTopBar();
    toast(b.dataset.arch === "hybrid" ? "Arquitectura B (Híbrida CLIP) activada." : "Arquitectura A (Ultraligera) activada.", "success");
    if (state.activeTab === "gallery") renderGallery();
    if (state.activeTab === "duplicates") renderDuplicates();
  }));

  document.getElementById("btn-job-pause").addEventListener("click", () => {
    if (state.job) { state.job.paused = true; state.job.status = "paused"; renderJobBanner(); }
  });
  document.getElementById("btn-job-resume").addEventListener("click", () => {
    if (state.job) { state.job.paused = false; state.job.status = "running"; renderJobBanner(); }
  });
  document.getElementById("btn-job-cancel").addEventListener("click", () => {
    if (state.job) { state.job.cancelled = true; state.job.paused = false; state.job.status = "cancelled"; renderJobBanner(); }
  });

  document.getElementById("bulk-rename-btn").addEventListener("click", openBulkRenameModal);
  document.getElementById("bulk-organize-btn").addEventListener("click", () => {
    state.orgOnlySelected = true;
    switchTab("organize");
  });
  document.getElementById("bulk-delete-btn").addEventListener("click", handleSafeTrashSelected);
  document.getElementById("bulk-clear-btn").addEventListener("click", () => setSelected([]));

  updateTopBar();
  renderGallery();
}

bootstrap();
