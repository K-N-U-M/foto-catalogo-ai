/** Galería y Búsqueda view module. */

import { api } from "./api.js";
import {
  state,
  on,
  emit,
  setSelected,
  toggleSelected,
  clearSelection,
  selectRange,
} from "./state.js";
import { openPhotoLightbox } from "./modals.js";
import { esc, formatBytes, toast } from "./utils.js";

const PAGE_SIZE = 120;
let currentPage = 0;
let currentCategory = "";
let currentSearch = "";
let currentSort = "name_asc";
let onlyUnanalyzed = false;
let currentItems = [];

export function initGallery() {
  const root = document.getElementById("tab-gallery");
  root.innerHTML = `
    <div class="card">
      <div class="toolbar">
        <button id="gal-scan-btn" class="btn btn-secondary btn-sm">Reescanear carpeta</button>
        <div style="display:flex;gap:6px;align-items:center;">
          <select id="gal-analyze-mode" class="select-input" title="Modo de análisis IA">
            <option value="both">Análisis completo (local + API gratuita)</option>
            <option value="api_only">Solo API gratuita (etiquetas/descripción)</option>
            <option value="embeddings_only">Solo vectores CLIP locales</option>
            <option value="zero_shot_local">Categorizar en local sin API (CLIP)</option>
          </select>
          <button id="gal-analyze-btn" class="btn btn-primary btn-sm">Analizar con IA</button>
        </div>
        <div class="toolbar-search">
          <input id="gal-search-input" class="text-input" placeholder="Buscar por contenido o nombre (ej: perro playa, factura, atardecer)..." />
          <button id="gal-search-btn" class="btn btn-primary btn-sm">Buscar</button>
          <button id="gal-search-clear" class="btn btn-ghost btn-sm">Limpiar</button>
        </div>
        <select id="gal-sort-select" class="select-input">
          <option value="name_asc">Nombre (A → Z)</option>
          <option value="name_desc">Nombre (Z → A)</option>
          <option value="category">Contenido / Categoría</option>
          <option value="date_desc">Más recientes</option>
          <option value="date_asc">Más antiguas</option>
          <option value="size_desc">Mayor tamaño</option>
          <option value="relevance">Relevancia semántica</option>
        </select>
      </div>
      <div class="toolbar" style="margin-bottom:8px;justify-content:space-between;">
        <div style="display:flex;gap:8px;align-items:center;flex-wrap:wrap;">
          <button id="gal-sel-visible" class="btn btn-secondary btn-xs">Seleccionar visibles</button>
          <button id="gal-sel-invert" class="btn btn-secondary btn-xs">Invertir selección</button>
          <button id="gal-sel-clear" class="btn btn-ghost btn-xs">Deseleccionar</button>
          <label style="display:flex;align-items:center;gap:5px;font-size:12px;color:var(--text-muted);margin-left:6px;">
            <input id="gal-only-unanalyzed" type="checkbox" /> Solo sin analizar
          </label>
        </div>
        <div id="gal-stats" style="font-size:12px;color:var(--text-muted);"></div>
      </div>
      <div id="gal-chips" class="chips-row"></div>
    </div>

    <div id="gal-grid-container" style="margin-top:14px;"></div>
    <div id="gal-pagination" class="pagination hidden"></div>
  `;

  root.querySelector("#gal-scan-btn").addEventListener("click", async () => {
    const folder = state.folders.find((f) => f.id === state.activeFolderId);
    if (!folder) {
      toast("Primero selecciona una carpeta con 'Explorar carpeta'.", "warning");
      return;
    }
    try {
      const job = await api.scanFolder(folder.path, true);
      emit("jobStarted", job);
      toast("Reescaneo incremental iniciado.", "info");
    } catch (err) {
      toast(err.message, "error");
    }
  });

  root.querySelector("#gal-analyze-btn").addEventListener("click", async () => {
    if (!state.activeFolderId) {
      toast("Selecciona primero una carpeta escaneada.", "warning");
      return;
    }
    const mode = root.querySelector("#gal-analyze-mode").value;
    try {
      const job = await api.analyzeFolder({ folder_id: state.activeFolderId, mode });
      emit("jobStarted", job);
      toast("Análisis IA iniciado en segundo plano.", "info");
    } catch (err) {
      toast(err.message, "error");
    }
  });

  const searchInput = root.querySelector("#gal-search-input");
  const triggerSearch = () => {
    currentSearch = searchInput.value.trim();
    if (currentSearch) {
      currentSort = "relevance";
      root.querySelector("#gal-sort-select").value = "relevance";
    } else if (currentSort === "relevance") {
      currentSort = "name_asc";
      root.querySelector("#gal-sort-select").value = "name_asc";
    }
    currentPage = 0;
    refreshGallery();
  };
  root.querySelector("#gal-search-btn").addEventListener("click", triggerSearch);
  searchInput.addEventListener("keydown", (e) => {
    if (e.key === "Enter") triggerSearch();
  });
  root.querySelector("#gal-search-clear").addEventListener("click", () => {
    searchInput.value = "";
    currentSearch = "";
    if (currentSort === "relevance") {
      currentSort = "name_asc";
      root.querySelector("#gal-sort-select").value = "name_asc";
    }
    currentPage = 0;
    refreshGallery();
  });

  root.querySelector("#gal-sort-select").addEventListener("change", (e) => {
    currentSort = e.target.value;
    currentPage = 0;
    refreshGallery();
  });

  root.querySelector("#gal-only-unanalyzed").addEventListener("change", (e) => {
    onlyUnanalyzed = e.target.checked;
    currentPage = 0;
    refreshGallery();
  });

  root.querySelector("#gal-sel-visible").addEventListener("click", () => {
    const merged = new Set(state.selectedIds);
    state.visiblePhotoIds.forEach((id) => merged.add(id));
    setSelected([...merged]);
  });

  root.querySelector("#gal-sel-invert").addEventListener("click", () => {
    const next = new Set(state.selectedIds);
    state.visiblePhotoIds.forEach((id) => {
      if (next.has(id)) next.delete(id);
      else next.add(id);
    });
    setSelected([...next]);
  });

  root.querySelector("#gal-sel-clear").addEventListener("click", clearSelection);

  on("folderChanged", () => {
    currentPage = 0;
    currentCategory = "";
    refreshGallery();
  });
  on("photosMutated", () => refreshGallery());
  on("configChanged", () => refreshGallery());
  on("selectionChanged", syncCardSelectionVisuals);
}

function syncCardSelectionVisuals() {
  document.querySelectorAll("#gal-grid-container .photo-card").forEach((card) => {
    const id = Number(card.dataset.photoId);
    const sel = state.selectedIds.has(id);
    card.classList.toggle("selected", sel);
    const chk = card.querySelector(".photo-check");
    if (chk) chk.textContent = sel ? "✓" : "";
  });
}

export async function refreshGallery() {
  const gridContainer = document.getElementById("gal-grid-container");
  const chipsEl = document.getElementById("gal-chips");
  const statsEl = document.getElementById("gal-stats");
  const pagEl = document.getElementById("gal-pagination");
  if (!gridContainer) return;

  if (!state.activeFolderId) {
    chipsEl.innerHTML = "";
    statsEl.textContent = "";
    pagEl.classList.add("hidden");
    gridContainer.innerHTML = `
      <div class="empty-state">
        <h3>Aún no has escaneado ninguna carpeta</h3>
        <p style="margin-top:6px;">Pulsa <strong>Explorar carpeta</strong> en la barra superior para elegir tus fotos en Windows y empezar.</p>
      </div>`;
    return;
  }

  try {
    const [cats, res] = await Promise.all([
      api.categories(state.activeFolderId),
      api.listPhotos({
        folder_id: state.activeFolderId,
        category: currentCategory,
        search: currentSearch,
        only_unanalyzed: onlyUnanalyzed ? "true" : "",
        sort: currentSort,
        limit: PAGE_SIZE,
        offset: currentPage * PAGE_SIZE,
      }),
    ]);

    currentItems = res.items || [];
    state.visiblePhotoIds = currentItems.map((i) => Number(i.id));

    chipsEl.innerHTML = [
      `<button class="chip ${currentCategory === "" ? "active" : ""}" data-cat="">Todas</button>`,
      ...cats.map(
        (c) => `
        <button class="chip ${currentCategory === c.category ? "active" : ""}" data-cat="${esc(c.category)}">
          ${esc(c.category)} <span style="opacity:0.7;">(${c.count})</span>
        </button>`
      ),
    ].join("");
    chipsEl.querySelectorAll(".chip").forEach((btn) => {
      btn.addEventListener("click", () => {
        currentCategory = btn.dataset.cat;
        currentPage = 0;
        refreshGallery();
      });
    });

    const engineLabel = res.engine === "hybrid" ? "Híbrida CLIP" : "Ultraligera";
    statsEl.textContent = `${res.total} resultados · Motor: ${engineLabel}`;

    if (!currentItems.length) {
      gridContainer.innerHTML = `
        <div class="empty-state">
          <h3>Sin fotos que mostrar con estos filtros</h3>
          <p style="margin-top:6px;">Prueba a limpiar la búsqueda o escanea de nuevo la carpeta.</p>
        </div>`;
      pagEl.classList.add("hidden");
      return;
    }

    gridContainer.innerHTML = `<div class="photo-grid">${currentItems
      .map((p) => {
        const isSel = state.selectedIds.has(Number(p.id));
        const catBadge = p.ai_category
          ? `<span class="badge badge-indigo">${esc(p.ai_category)}</span>`
          : `<span class="badge badge-slate">Pendiente</span>`;
        const dupBadge = p.is_exact_duplicate
          ? `<span class="badge badge-amber">Duplicada</span>`
          : "";
        const scoreBadge =
          p.search_score !== undefined
            ? `<span class="badge badge-emerald">${Math.round(p.search_score * 100)}%</span>`
            : "";
        return `
        <div class="photo-card ${isSel ? "selected" : ""}" data-photo-id="${p.id}">
          <div class="photo-thumb-wrap" data-open-id="${p.id}">
            <img src="/api/photos/${p.id}/thumb" loading="lazy" alt="${esc(p.filename)}" />
            <div class="photo-check" data-check-id="${p.id}" title="Seleccionar (Shift+clic para rango)">${isSel ? "✓" : ""}</div>
            <div class="photo-overlay-badges">${dupBadge}${scoreBadge}</div>
          </div>
          <div class="photo-meta">
            <div class="photo-name" title="${esc(p.filename)}">${esc(p.filename)}</div>
            <div class="photo-sub">
              <span>${p.width}×${p.height}</span>
              <span>${formatBytes(p.size_bytes)}</span>
            </div>
          </div>
          <div class="photo-card-footer">
            ${catBadge}
            <button class="btn btn-ghost btn-xs" data-detail-id="${p.id}" title="Ver detalle y similares">Similares</button>
          </div>
        </div>`;
      })
      .join("")}</div>`;

    gridContainer.querySelectorAll("[data-check-id]").forEach((el) => {
      el.addEventListener("click", (e) => {
        e.stopPropagation();
        const id = Number(el.dataset.checkId);
        if (e.shiftKey) selectRange(id);
        else {
          toggleSelected(id);
          state.lastClickedId = id;
        }
      });
    });

    gridContainer.querySelectorAll("[data-open-id]").forEach((el) => {
      el.addEventListener("click", () => openPhotoLightbox(Number(el.dataset.openId)));
    });
    gridContainer.querySelectorAll("[data-detail-id]").forEach((el) => {
      el.addEventListener("click", () => openPhotoLightbox(Number(el.dataset.detailId)));
    });

    const totalPages = Math.max(1, Math.ceil(res.total / PAGE_SIZE));
    if (totalPages > 1) {
      pagEl.classList.remove("hidden");
      pagEl.innerHTML = `
        <button class="btn btn-secondary btn-sm" id="pg-prev" ${currentPage <= 0 ? "disabled" : ""}>← Anterior</button>
        <span style="font-size:12.5px;color:var(--text-muted);">Página ${currentPage + 1} de ${totalPages}</span>
        <button class="btn btn-secondary btn-sm" id="pg-next" ${currentPage + 1 >= totalPages ? "disabled" : ""}>Siguiente →</button>
      `;
      pagEl.querySelector("#pg-prev").addEventListener("click", () => {
        if (currentPage > 0) {
          currentPage--;
          refreshGallery();
        }
      });
      pagEl.querySelector("#pg-next").addEventListener("click", () => {
        if (currentPage + 1 < totalPages) {
          currentPage++;
          refreshGallery();
        }
      });
    } else {
      pagEl.classList.add("hidden");
    }
  } catch (err) {
    toast(err.message, "error");
  }
}
