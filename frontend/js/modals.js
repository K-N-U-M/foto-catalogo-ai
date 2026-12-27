/** Modals: Folder Browser, Lightbox + Similar Photos, Bulk Rename, Bulk Move. */

import { api } from "./api.js";
import { state, emit } from "./state.js";
import { esc, formatBytes, formatDate, toast } from "./utils.js";

function mountModal(html, onClose = null) {
  const root = document.getElementById("modal-root");
  root.innerHTML = `<div class="modal-backdrop" id="active-modal-backdrop">${html}</div>`;
  const backdrop = document.getElementById("active-modal-backdrop");
  const close = () => {
    root.innerHTML = "";
    if (onClose) onClose();
  };
  backdrop.addEventListener("click", (e) => {
    if (e.target === backdrop) close();
  });
  root.querySelectorAll("[data-close-modal]").forEach((btn) => btn.addEventListener("click", close));
  return { root, close };
}

export async function openFolderBrowser({ title = "Seleccionar carpeta", confirmLabel = "Usar esta carpeta", onSelect }) {
  let currentPath = "";
  const { root, close } = mountModal(`
    <div class="modal-box">
      <div class="modal-header">
        <h3>${esc(title)}</h3>
        <button class="btn btn-ghost btn-xs" data-close-modal>✕</button>
      </div>
      <div class="modal-body">
        <div class="toolbar" style="margin-bottom:8px;">
          <input id="fb-path-input" class="text-input" style="flex:1;" placeholder="Ruta de carpeta (ej: C:\\Fotos)" />
          <button id="fb-go-btn" class="btn btn-secondary btn-sm">Ir</button>
          <button id="fb-up-btn" class="btn btn-secondary btn-sm">Subir</button>
        </div>
        <div id="fb-hint" style="font-size:12px;color:var(--text-muted);margin-bottom:6px;">Cargando...</div>
        <div id="fb-list" class="folder-list"></div>
      </div>
      <div class="modal-footer">
        <button class="btn btn-secondary btn-sm" data-close-modal>Cancelar</button>
        <button id="fb-confirm-btn" class="btn btn-primary btn-sm">${esc(confirmLabel)}</button>
      </div>
    </div>
  `);

  const pathInput = root.querySelector("#fb-path-input");
  const listEl = root.querySelector("#fb-list");
  const hintEl = root.querySelector("#fb-hint");
  const upBtn = root.querySelector("#fb-up-btn");
  let parentPath = null;

  async function load(pathToLoad) {
    try {
      const data = await api.browseFolders(pathToLoad || "");
      currentPath = data.current || "";
      parentPath = data.parent;
      pathInput.value = currentPath;
      upBtn.disabled = parentPath === null || parentPath === undefined;
      hintEl.textContent = data.is_roots
        ? "Unidades disponibles en tu equipo:"
        : `${data.directories.length} subcarpetas en ${currentPath}`;
      listEl.innerHTML = data.directories
        .map(
          (d) => `
          <div class="folder-item" data-path="${esc(d.path)}">
            <span>📁 ${esc(d.name)}</span>
            <span style="font-size:11px;color:var(--text-muted);">Abrir →</span>
          </div>`
        )
        .join("") || `<div style="padding:14px;color:var(--text-muted);text-align:center;">Sin subcarpetas visibles.</div>`;
      listEl.querySelectorAll(".folder-item").forEach((el) => {
        el.addEventListener("click", () => load(el.dataset.path));
      });
    } catch (err) {
      toast(err.message, "error");
    }
  }

  root.querySelector("#fb-go-btn").addEventListener("click", () => load(pathInput.value.trim()));
  pathInput.addEventListener("keydown", (e) => {
    if (e.key === "Enter") load(pathInput.value.trim());
  });
  upBtn.addEventListener("click", () => load(parentPath));
  root.querySelector("#fb-confirm-btn").addEventListener("click", () => {
    const chosen = pathInput.value.trim() || currentPath;
    if (!chosen) {
      toast("Indica o selecciona una carpeta válida.", "warning");
      return;
    }
    close();
    onSelect(chosen);
  });

  await load("");
}

export async function openPhotoLightbox(photoId) {
  let photo;
  try {
    photo = await api.getPhoto(photoId);
  } catch (err) {
    toast(err.message, "error");
    return;
  }

  const tags = (photo.ai_tags_list || [])
    .map((t) => `<span class="badge badge-indigo">${esc(t)}</span>`)
    .join(" ");

  const { root } = mountModal(`
    <div class="modal-box wide">
      <div class="modal-header">
        <h3 style="overflow:hidden;text-overflow:ellipsis;white-space:nowrap;max-width:780px;">${esc(photo.filename)}</h3>
        <button class="btn btn-ghost btn-xs" data-close-modal>✕</button>
      </div>
      <div class="modal-body">
        <div class="lightbox-grid">
          <div>
            <img class="lightbox-img" src="/api/photos/${photo.id}/file" alt="${esc(photo.filename)}" />
            <div style="margin-top:8px;font-size:11.5px;color:var(--text-muted);word-break:break-all;">
              ${esc(photo.path)}
            </div>
          </div>
          <div style="display:flex;flex-direction:column;gap:12px;">
            <div class="card" style="padding:12px;background:var(--bg-canvas);">
              <div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:6px;">
                <strong>Análisis IA</strong>
                <span class="badge ${photo.ai_provider ? "badge-emerald" : "badge-slate"}">${esc(photo.ai_provider || "Sin analizar")}</span>
              </div>
              <div style="font-size:12px;color:var(--text-muted);margin-bottom:4px;">Categoría: <strong style="color:var(--text);">${esc(photo.ai_category || "Sin analizar")}</strong></div>
              ${photo.ai_title ? `<div style="font-weight:600;margin-bottom:4px;">${esc(photo.ai_title)}</div>` : ""}
              <div style="font-size:12.5px;color:var(--text-muted);margin-bottom:8px;">${esc(photo.ai_description || "Aún sin descripción de contenido.")}</div>
              <div style="display:flex;flex-wrap:wrap;gap:4px;">${tags || ""}</div>
            </div>
            <div class="card" style="padding:12px;background:var(--bg-canvas);font-size:12px;">
              <div><strong>Resolución:</strong> ${photo.width} × ${photo.height} px</div>
              <div><strong>Tamaño:</strong> ${formatBytes(photo.size_bytes)}</div>
              <div><strong>Fecha EXIF:</strong> ${esc(formatDate(photo.exif_date))}</div>
              <div><strong>Vector local CLIP:</strong> ${photo.has_clip_vec ? "Sí" : "No"}</div>
              <div><strong>SHA-256:</strong> <span style="color:var(--text-muted);">${esc((photo.sha256 || "").slice(0, 16))}...</span></div>
            </div>
            <button id="lb-similar-btn" class="btn btn-primary btn-sm">Buscar fotos similares</button>
          </div>
        </div>
        <div id="lb-similar-area" class="hidden" style="margin-top:16px;">
          <h4 style="margin-bottom:8px;">Fotos más similares</h4>
          <div id="lb-similar-grid" class="group-grid"></div>
        </div>
      </div>
    </div>
  `);

  root.querySelector("#lb-similar-btn").addEventListener("click", async () => {
    const area = root.querySelector("#lb-similar-area");
    const grid = root.querySelector("#lb-similar-grid");
    area.classList.remove("hidden");
    grid.innerHTML = `<div style="color:var(--text-muted);">Comparando...</div>`;
    try {
      const res = await api.getSimilar(photo.id, 24, 0.55);
      if (!res.items.length) {
        grid.innerHTML = `<div style="color:var(--text-muted);">No se encontraron fotos similares por encima del umbral.</div>`;
        return;
      }
      grid.innerHTML = res.items
        .map(
          (item) => `
          <div class="photo-card" data-open-id="${item.id}">
            <div class="photo-thumb-wrap" style="aspect-ratio:1/1;">
              <img src="/api/photos/${item.id}/thumb" loading="lazy" alt="${esc(item.filename)}" />
              <div class="photo-overlay-badges">
                <span class="badge badge-indigo">${Math.round(item.similarity_score * 100)}%</span>
              </div>
            </div>
            <div class="photo-meta">
              <div class="photo-name">${esc(item.filename)}</div>
            </div>
          </div>`
        )
        .join("");
      grid.querySelectorAll("[data-open-id]").forEach((el) => {
        el.addEventListener("click", () => openPhotoLightbox(Number(el.dataset.openId)));
      });
    } catch (err) {
      grid.innerHTML = `<div style="color:var(--crimson);">${esc(err.message)}</div>`;
    }
  });
}

export function openBulkRenameModal(photoIds) {
  let latestOps = [];
  const { root, close } = mountModal(`
    <div class="modal-box wide">
      <div class="modal-header">
        <h3>Renombrado masivo (${photoIds.length} fotos)</h3>
        <button class="btn btn-ghost btn-xs" data-close-modal>✕</button>
      </div>
      <div class="modal-body">
        <div class="form-grid" style="margin-bottom:12px;">
          <div class="field">
            <label>Plantilla de nombre</label>
            <input id="rn-pattern" class="text-input" value="{date}_{slug}_{index:03d}" />
            <span style="font-size:11px;color:var(--text-muted);">Tokens: {name}, {category}, {slug}, {title}, {date}, {year}, {index:03d}</span>
          </div>
          <div class="field">
            <label>Prefijo / Sufijo</label>
            <div style="display:flex;gap:6px;">
              <input id="rn-prefix" class="text-input" placeholder="Prefijo" style="width:50%;" />
              <input id="rn-suffix" class="text-input" placeholder="Sufijo" style="width:50%;" />
            </div>
          </div>
          <div class="field">
            <label>Buscar y reemplazar texto</label>
            <div style="display:flex;gap:6px;">
              <input id="rn-find" class="text-input" placeholder="Buscar" style="width:50%;" />
              <input id="rn-replace" class="text-input" placeholder="Reemplazar" style="width:50%;" />
            </div>
          </div>
          <div class="field">
            <label>Opciones</label>
            <label style="display:flex;align-items:center;gap:6px;font-weight:400;margin-top:6px;">
              <input id="rn-slugify" type="checkbox" /> Normalizar sin espacios/tildes
            </label>
          </div>
        </div>
        <div style="display:flex;gap:8px;margin-bottom:12px;align-items:center;">
          <button id="rn-preview-btn" class="btn btn-secondary btn-sm">Actualizar vista previa</button>
          <span id="rn-summary" style="font-size:12px;color:var(--text-muted);"></span>
        </div>
        <div class="table-wrap" style="max-height:320px;overflow-y:auto;">
          <table>
            <thead>
              <tr><th>Nombre actual</th><th>Nuevo nombre (Windows seguro)</th><th>Estado</th></tr>
            </thead>
            <tbody id="rn-preview-body">
              <tr><td colspan="3" style="color:var(--text-muted);text-align:center;">Pulsa vista previa para calcular los nombres.</td></tr>
            </tbody>
          </table>
        </div>
      </div>
      <div class="modal-footer">
        <button class="btn btn-secondary btn-sm" data-close-modal>Cancelar</button>
        <button id="rn-execute-btn" class="btn btn-primary btn-sm" disabled>Aplicar renombrado en disco</button>
      </div>
    </div>
  `);

  const tbody = root.querySelector("#rn-preview-body");
  const summaryEl = root.querySelector("#rn-summary");
  const execBtn = root.querySelector("#rn-execute-btn");

  async function refreshPreview() {
    try {
      const res = await api.renamePreview({
        photo_ids: photoIds,
        pattern: root.querySelector("#rn-pattern").value,
        prefix: root.querySelector("#rn-prefix").value,
        suffix: root.querySelector("#rn-suffix").value,
        find_text: root.querySelector("#rn-find").value,
        replace_text: root.querySelector("#rn-replace").value,
        slugify: root.querySelector("#rn-slugify").checked,
      });
      latestOps = res.items.filter((i) => i.changed);
      summaryEl.textContent = `${res.changed_count} cambios · ${res.conflict_count} colisiones resueltas automáticamente`;
      execBtn.disabled = latestOps.length === 0;
      tbody.innerHTML = res.items
        .map(
          (i) => `
          <tr>
            <td>${esc(i.old_name)}</td>
            <td><strong>${esc(i.new_name)}</strong></td>
            <td>${
              i.conflict
                ? '<span class="badge badge-amber">Ajustado</span>'
                : i.changed
                ? '<span class="badge badge-emerald">Cambiar</span>'
                : '<span class="badge badge-slate">Igual</span>'
            }</td>
          </tr>`
        )
        .join("");
    } catch (err) {
      toast(err.message, "error");
    }
  }

  root.querySelector("#rn-preview-btn").addEventListener("click", refreshPreview);
  execBtn.addEventListener("click", async () => {
    if (!latestOps.length) return;
    execBtn.disabled = true;
    try {
      const res = await api.renameExecute(
        latestOps.map((o) => ({ photo_id: o.photo_id, old_path: o.old_path, new_path: o.new_path }))
      );
      toast(`Renombradas ${res.succeeded} fotos (${res.failed} errores).`, res.failed ? "warning" : "success");
      close();
      emit("photosMutated");
    } catch (err) {
      toast(err.message, "error");
      execBtn.disabled = false;
    }
  });

  refreshPreview();
}

export function openBulkMoveModal(photoIds) {
  let latestOps = [];
  const { root, close } = mountModal(`
    <div class="modal-box wide">
      <div class="modal-header">
        <h3>Mover ${photoIds.length} fotos a otra carpeta</h3>
        <button class="btn btn-ghost btn-xs" data-close-modal>✕</button>
      </div>
      <div class="modal-body">
        <div class="toolbar">
          <input id="mv-target-input" class="text-input" style="flex:1;" placeholder="Carpeta destino en disco" />
          <button id="mv-browse-btn" class="btn btn-secondary btn-sm">Explorar...</button>
          <button id="mv-preview-btn" class="btn btn-secondary btn-sm">Previsualizar</button>
        </div>
        <div id="mv-summary" style="font-size:12px;color:var(--text-muted);margin-bottom:8px;"></div>
        <div class="table-wrap" style="max-height:300px;overflow-y:auto;">
          <table>
            <thead><tr><th>Origen</th><th>Destino</th><th>Estado</th></tr></thead>
            <tbody id="mv-body"><tr><td colspan="3" style="text-align:center;color:var(--text-muted);">Elige una carpeta destino y pulsa Previsualizar.</td></tr></tbody>
          </table>
        </div>
      </div>
      <div class="modal-footer">
        <button class="btn btn-secondary btn-sm" data-close-modal>Cancelar</button>
        <button id="mv-exec-btn" class="btn btn-primary btn-sm" disabled>Mover en disco</button>
      </div>
    </div>
  `);

  const targetInput = root.querySelector("#mv-target-input");
  const bodyEl = root.querySelector("#mv-body");
  const summaryEl = root.querySelector("#mv-summary");
  const execBtn = root.querySelector("#mv-exec-btn");

  const activeFolder = state.folders.find((f) => f.id === state.activeFolderId);
  if (activeFolder) targetInput.value = activeFolder.path;

  root.querySelector("#mv-browse-btn").addEventListener("click", () => {
    openFolderBrowser({
      title: "Elegir carpeta destino",
      confirmLabel: "Elegir",
      onSelect: (chosen) => {
        targetInput.value = chosen;
        doPreview();
      },
    });
  });

  async function doPreview() {
    const dest = targetInput.value.trim();
    if (!dest) return;
    try {
      const res = await api.movePreview({ photo_ids: photoIds, target_dir: dest });
      latestOps = res.items.filter((i) => i.changed);
      summaryEl.textContent = `${res.changed_count} archivos se moverán · ${res.conflict_count} colisiones resueltas`;
      execBtn.disabled = latestOps.length === 0;
      bodyEl.innerHTML = res.items
        .map(
          (i) => `
          <tr>
            <td style="font-size:11.5px;color:var(--text-muted);">${esc(i.old_path)}</td>
            <td style="font-size:11.5px;"><strong>${esc(i.new_path)}</strong></td>
            <td>${i.conflict ? '<span class="badge badge-amber">Renombrado</span>' : '<span class="badge badge-emerald">Mover</span>'}</td>
          </tr>`
        )
        .join("");
    } catch (err) {
      toast(err.message, "error");
    }
  }

  root.querySelector("#mv-preview-btn").addEventListener("click", doPreview);
  execBtn.addEventListener("click", async () => {
    execBtn.disabled = true;
    try {
      const res = await api.moveExecute(
        latestOps.map((o) => ({ photo_id: o.photo_id, old_path: o.old_path, new_path: o.new_path }))
      );
      toast(`Movidas ${res.succeeded} fotos (${res.failed} errores).`, res.failed ? "warning" : "success");
      close();
      emit("photosMutated");
    } catch (err) {
      toast(err.message, "error");
      execBtn.disabled = false;
    }
  });
}
