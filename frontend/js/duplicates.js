/** Duplicados y Similitud view module. */

import { api } from "./api.js";
import { state, on, emit, setSelected, toggleSelected } from "./state.js";
import { openPhotoLightbox } from "./modals.js";
import { esc, formatBytes, toast } from "./utils.js";

let subMode = "exact"; // exact | near | clusters
let hammingThresh = 6;
let simThresh = 0.82;
let archOverride = ""; // "" = active, "lightweight", "hybrid"
let lastData = null;

export function initDuplicates() {
  const root = document.getElementById("tab-duplicates");
  root.innerHTML = `
    <div class="card">
      <div class="subtabs">
        <button class="btn btn-sm btn-primary" data-sub="exact">Duplicados exactos</button>
        <button class="btn btn-sm btn-secondary" data-sub="near">Casi duplicados (visuales)</button>
        <button class="btn btn-sm btn-secondary" data-sub="clusters">Grupos por similitud</button>
      </div>
      <div class="toolbar" style="margin-bottom:0;">
        <div class="field" id="dup-hamming-wrap" style="min-width:220px;">
          <label>Sensibilidad visual (Hamming ≤ <span id="dup-hamming-val">6</span>)</label>
          <input id="dup-hamming-slider" type="range" min="0" max="16" step="1" value="6" />
        </div>
        <div class="field hidden" id="dup-sim-wrap" style="min-width:240px;">
          <label>Umbral de similitud (≥ <span id="dup-sim-val">82%</span>)</label>
          <input id="dup-sim-slider" type="range" min="0.50" max="0.97" step="0.01" value="0.82" />
        </div>
        <div class="field">
          <label>Motor para comparar</label>
          <select id="dup-arch-select" class="select-input">
            <option value="">Arquitectura activa</option>
            <option value="lightweight">A · Ultraligera (color + hash)</option>
            <option value="hybrid">B · Híbrida (ONNX CLIP)</option>
          </select>
        </div>
        <button id="dup-refresh-btn" class="btn btn-primary btn-sm" style="margin-top:16px;">Recalcular</button>
        <button id="dup-auto-select-btn" class="btn btn-secondary btn-sm" style="margin-top:16px;">
          Seleccionar copias (conservar mejor)
        </button>
        <button id="dup-delete-selected-btn" class="btn btn-danger btn-sm" style="margin-top:16px;">
          Borrar seleccionadas a papelera
        </button>
      </div>
    </div>

    <div id="dup-summary" style="margin:12px 0;font-size:13px;color:var(--text-muted);"></div>
    <div id="dup-results"></div>
  `;

  root.querySelectorAll("[data-sub]").forEach((btn) => {
    btn.addEventListener("click", () => {
      subMode = btn.dataset.sub;
      root.querySelectorAll("[data-sub]").forEach((b) => {
        b.classList.toggle("btn-primary", b.dataset.sub === subMode);
        b.classList.toggle("btn-secondary", b.dataset.sub !== subMode);
      });
      root.querySelector("#dup-hamming-wrap").classList.toggle("hidden", subMode === "clusters");
      root.querySelector("#dup-sim-wrap").classList.toggle("hidden", subMode !== "clusters");
      refreshDuplicates();
    });
  });

  const hSlider = root.querySelector("#dup-hamming-slider");
  hSlider.addEventListener("input", () => {
    hammingThresh = Number(hSlider.value);
    root.querySelector("#dup-hamming-val").textContent = String(hammingThresh);
  });

  const sSlider = root.querySelector("#dup-sim-slider");
  sSlider.addEventListener("input", () => {
    simThresh = Number(sSlider.value);
    root.querySelector("#dup-sim-val").textContent = `${Math.round(simThresh * 100)}%`;
  });

  root.querySelector("#dup-arch-select").addEventListener("change", (e) => {
    archOverride = e.target.value;
    refreshDuplicates();
  });

  root.querySelector("#dup-refresh-btn").addEventListener("click", refreshDuplicates);

  root.querySelector("#dup-auto-select-btn").addEventListener("click", () => {
    const groups = getActiveGroups();
    if (!groups.length) {
      toast("No hay grupos visibles para seleccionar.", "info");
      return;
    }
    const toSelect = [];
    groups.forEach((g) => {
      // Photos are already sorted with highest resolution/size first
      g.photos.slice(1).forEach((p) => toSelect.push(p.id));
    });
    setSelected(toSelect);
    toast(`${toSelect.length} copias seleccionadas (se conservó la mejor de cada grupo).`, "success");
  });

  root.querySelector("#dup-delete-selected-btn").addEventListener("click", async () => {
    const ids = [...state.selectedIds];
    if (!ids.length) {
      toast("Primero selecciona las copias que quieres enviar a la papelera.", "warning");
      return;
    }
    if (!confirm(`¿Enviar ${ids.length} foto(s) seleccionada(s) a la Papelera de reciclaje?`)) {
      return;
    }
    try {
      const res = await api.deletePhotos(ids);
      toast(`Enviadas ${res.deleted} fotos a la papelera (${res.failed} errores).`, "success");
      setSelected([]);
      emit("photosMutated");
      refreshDuplicates();
    } catch (err) {
      toast(err.message, "error");
    }
  });

  on("folderChanged", () => {
    if (state.activeTab === "duplicates") refreshDuplicates();
  });
  on("photosMutated", () => {
    if (state.activeTab === "duplicates") refreshDuplicates();
  });
  on("selectionChanged", syncDupChecks);
}

function getActiveGroups() {
  if (!lastData) return [];
  if (subMode === "exact") return lastData.exact_groups || [];
  if (subMode === "near") return lastData.near_groups || [];
  return lastData.clusters || [];
}

function syncDupChecks() {
  document.querySelectorAll("#dup-results .photo-card").forEach((card) => {
    const id = Number(card.dataset.photoId);
    const sel = state.selectedIds.has(id);
    card.classList.toggle("selected", sel);
    const chk = card.querySelector(".photo-check");
    if (chk) chk.textContent = sel ? "✓" : "";
  });
}

export async function refreshDuplicates() {
  const summaryEl = document.getElementById("dup-summary");
  const resultsEl = document.getElementById("dup-results");
  if (!resultsEl) return;

  if (!state.activeFolderId) {
    summaryEl.textContent = "";
    resultsEl.innerHTML = `<div class="empty-state"><h3>Selecciona una carpeta primero</h3></div>`;
    return;
  }

  resultsEl.innerHTML = `<div class="card" style="color:var(--text-muted);">Analizando grupos...</div>`;
  try {
    if (subMode === "clusters") {
      lastData = await api.getSimilarClusters(state.activeFolderId, simThresh, archOverride);
      summaryEl.textContent = `${lastData.cluster_count} grupos por similitud · Motor: ${
        lastData.engine === "hybrid" ? "Híbrida CLIP" : "Ultraligera"
      } (${lastData.embedded_count}/${lastData.total_photos} con vector CLIP)`;
    } else {
      lastData = await api.getDuplicates(state.activeFolderId, hammingThresh, archOverride);
      summaryEl.textContent = `${lastData.exact_group_count} grupos exactos (${lastData.exact_duplicate_files} copias) · ${lastData.near_group_count} grupos casi duplicados (${lastData.near_duplicate_files} copias)`;
    }

    const groups = getActiveGroups();
    if (!groups.length) {
      resultsEl.innerHTML = `
        <div class="empty-state">
          <h3>Sin grupos encontrados con este nivel de sensibilidad</h3>
          <p style="margin-top:6px;">Prueba a ajustar el deslizador y pulsar Recalcular.</p>
        </div>`;
      return;
    }

    resultsEl.innerHTML = groups
      .map(
        (g, idx) => `
        <div class="group-card">
          <div class="group-header">
            <div>
              <strong>Grupo #${idx + 1}</strong> · ${g.count} fotos
              <span class="badge ${g.type === "exact" ? "badge-amber" : "badge-indigo"}" style="margin-left:6px;">
                ${Math.round((g.similarity || 1) * 100)}% similitud
              </span>
            </div>
            <button class="btn btn-secondary btn-xs" data-select-rest="${idx}">Seleccionar copias excepto 1.ª</button>
          </div>
          <div class="group-grid">
            ${g.photos
              .map((p, pIdx) => {
                const isSel = state.selectedIds.has(Number(p.id));
                return `
                <div class="photo-card ${isSel ? "selected" : ""}" data-photo-id="${p.id}">
                  <div class="photo-thumb-wrap" style="aspect-ratio:4/3;" data-open-id="${p.id}">
                    <img src="/api/photos/${p.id}/thumb" loading="lazy" alt="${esc(p.filename)}" />
                    <div class="photo-check" data-check-id="${p.id}">${isSel ? "✓" : ""}</div>
                    ${pIdx === 0 ? `<div class="photo-overlay-badges"><span class="badge badge-emerald">Mejor</span></div>` : ""}
                  </div>
                  <div class="photo-meta">
                    <div class="photo-name" title="${esc(p.path)}">${esc(p.filename)}</div>
                    <div class="photo-sub">
                      <span>${p.width}×${p.height}</span>
                      <span>${formatBytes(p.size_bytes)}</span>
                    </div>
                  </div>
                </div>`;
              })
              .join("")}
          </div>
        </div>`
      )
      .join("");

    resultsEl.querySelectorAll("[data-select-rest]").forEach((btn) => {
      btn.addEventListener("click", () => {
        const g = groups[Number(btn.dataset.selectRest)];
        const merged = new Set(state.selectedIds);
        g.photos.slice(1).forEach((p) => merged.add(Number(p.id)));
        setSelected([...merged]);
      });
    });

    resultsEl.querySelectorAll("[data-check-id]").forEach((el) => {
      el.addEventListener("click", (e) => {
        e.stopPropagation();
        toggleSelected(Number(el.dataset.checkId));
      });
    });

    resultsEl.querySelectorAll("[data-open-id]").forEach((el) => {
      el.addEventListener("click", () => openPhotoLightbox(Number(el.dataset.openId)));
    });
  } catch (err) {
    resultsEl.innerHTML = `<div class="card" style="color:var(--crimson);">${esc(err.message)}</div>`;
  }
}
