/** Organizar Subcarpetas IA e Historial/Deshacer view module. */

import { api } from "./api.js";
import { state, on, emit } from "./state.js";
import { openFolderBrowser } from "./modals.js";
import { esc, formatDate, toast } from "./utils.js";

let latestProposal = null;
let customFolderNames = {};
let uncheckedFolders = new Set();
let useSelectionOnly = false;

export function initOrganize() {
  const root = document.getElementById("tab-organize");
  root.innerHTML = `
    <div class="card">
      <h3 style="margin-bottom:6px;">Propuesta automática de subcarpetas en disco</h3>
      <p style="font-size:12.5px;color:var(--text-muted);margin-bottom:14px;">
        Organiza tus fotos creando subcarpetas según la categoría detectada por la IA gratuita (o por el motor CLIP local).
        Podrás editar cualquier nombre de carpeta y revisar cada movimiento antes de tocar el disco.
      </p>
      <div class="form-grid" style="margin-bottom:12px;">
        <div class="field">
          <label>Carpeta base destino</label>
          <div style="display:flex;gap:6px;">
            <input id="org-base-dir" class="text-input" style="flex:1;" placeholder="Ej: C:\\Fotos\\Organizadas" />
            <button id="org-browse-btn" class="btn btn-secondary btn-sm">Explorar</button>
          </div>
        </div>
        <div class="field">
          <label>Estructura de subcarpetas</label>
          <select id="org-strategy" class="select-input">
            <option value="by_category">Categoría/</option>
            <option value="by_year_category">Año / Categoría/</option>
            <option value="by_category_year">Categoría / Año/</option>
          </select>
        </div>
        <div class="field">
          <label>Alcance y opciones</label>
          <label style="display:flex;align-items:center;gap:6px;font-weight:400;">
            <input id="org-only-selected" type="checkbox" /> Solo fotos seleccionadas (<span id="org-sel-num">0</span>)
          </label>
          <label style="display:flex;align-items:center;gap:6px;font-weight:400;">
            <input id="org-include-uncat" type="checkbox" checked /> Incluir sin clasificar
          </label>
          <label style="display:flex;align-items:center;gap:6px;font-weight:400;">
            <input id="org-rename-ai" type="checkbox" /> Renombrar también con fecha + slug IA
          </label>
        </div>
      </div>
      <div style="display:flex;gap:8px;flex-wrap:wrap;">
        <button id="org-propose-btn" class="btn btn-primary btn-sm">Generar propuesta de subcarpetas</button>
        <button id="org-exec-btn" class="btn btn-success btn-sm" disabled>Ejecutar organización en disco</button>
      </div>
    </div>

    <div id="org-proposal-area" style="margin-top:14px;"></div>

    <div class="card" style="margin-top:18px;">
      <div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:10px;">
        <h3>Historial de operaciones en disco y Deshacer</h3>
        <button id="org-hist-refresh" class="btn btn-secondary btn-xs">Actualizar</button>
      </div>
      <div id="org-history-wrap"></div>
    </div>
  `;

  root.querySelector("#org-browse-btn").addEventListener("click", () => {
    openFolderBrowser({
      title: "Elegir carpeta base para subcarpetas",
      confirmLabel: "Usar como base",
      onSelect: (chosen) => {
        root.querySelector("#org-base-dir").value = chosen;
      },
    });
  });

  root.querySelector("#org-only-selected").addEventListener("change", (e) => {
    useSelectionOnly = e.target.checked;
  });

  root.querySelector("#org-propose-btn").addEventListener("click", () => generateProposal());
  root.querySelector("#org-exec-btn").addEventListener("click", executeProposal);
  root.querySelector("#org-hist-refresh").addEventListener("click", refreshHistory);

  on("selectionChanged", () => {
    const el = document.getElementById("org-sel-num");
    if (el) el.textContent = String(state.selectedIds.size);
  });
  on("folderChanged", () => {
    const active = state.folders.find((f) => f.id === state.activeFolderId);
    const baseInput = document.getElementById("org-base-dir");
    if (active && baseInput && !baseInput.value) {
      baseInput.value = active.path;
    }
    refreshHistory();
  });
  on("photosMutated", () => refreshHistory());
}

export function prefillOrganizeFromSelection() {
  useSelectionOnly = state.selectedIds.size > 0;
  const chk = document.getElementById("org-only-selected");
  if (chk) chk.checked = useSelectionOnly;
  const selNum = document.getElementById("org-sel-num");
  if (selNum) selNum.textContent = String(state.selectedIds.size);
  const active = state.folders.find((f) => f.id === state.activeFolderId);
  const baseInput = document.getElementById("org-base-dir");
  if (active && baseInput && !baseInput.value) {
    baseInput.value = active.path;
  }
}

async function generateProposal(keepOverrides = false) {
  const baseDir = document.getElementById("org-base-dir").value.trim();
  if (!baseDir) {
    toast("Indica una carpeta base destino.", "warning");
    return;
  }
  if (!useSelectionOnly && !state.activeFolderId) {
    toast("Selecciona una carpeta activa o marca 'Solo fotos seleccionadas'.", "warning");
    return;
  }
  if (useSelectionOnly && !state.selectedIds.size) {
    toast("No hay fotos seleccionadas.", "warning");
    return;
  }
  if (!keepOverrides) {
    customFolderNames = {};
    uncheckedFolders.clear();
  }

  try {
    latestProposal = await api.organizePropose({
      folder_id: useSelectionOnly ? null : state.activeFolderId,
      photo_ids: useSelectionOnly ? [...state.selectedIds] : null,
      base_dir: baseDir,
      strategy: document.getElementById("org-strategy").value,
      include_uncategorized: document.getElementById("org-include-uncat").checked,
      rename_with_ai: document.getElementById("org-rename-ai").checked,
      custom_folder_names: customFolderNames,
    });
    renderProposal();
  } catch (err) {
    toast(err.message, "error");
  }
}

function renderProposal() {
  const area = document.getElementById("org-proposal-area");
  const execBtn = document.getElementById("org-exec-btn");
  if (!latestProposal || !latestProposal.folders.length) {
    area.innerHTML = `<div class="empty-state"><h3>No hay archivos que reorganizar</h3></div>`;
    execBtn.disabled = true;
    return;
  }

  const activeOps = latestProposal.operations.filter(
    (op) => !uncheckedFolders.has(op.folder_key) && op.changed
  );
  execBtn.disabled = activeOps.length === 0;

  area.innerHTML = `
    <div class="card">
      <div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:10px;flex-wrap:wrap;gap:8px;">
        <div>
          <strong>Subcarpetas propuestas (${latestProposal.total_folders})</strong> ·
          <span style="color:var(--text-muted);">${activeOps.length} fotos listas para mover</span>
        </div>
        <button id="org-recalc-names" class="btn btn-secondary btn-xs">Aplicar nombres editados</button>
      </div>
      <div class="table-wrap" style="margin-bottom:14px;">
        <table>
          <thead>
            <tr>
              <th style="width:42px;">Usar</th>
              <th>Categoría base</th>
              <th>Nombre de subcarpeta (editable)</th>
              <th>Fotos</th>
              <th>Muestra</th>
            </tr>
          </thead>
          <tbody>
            ${latestProposal.folders
              .map(
                (f) => `
              <tr>
                <td><input type="checkbox" class="org-folder-chk" data-fkey="${esc(f.folder_key)}" ${
                  uncheckedFolders.has(f.folder_key) ? "" : "checked"
                } /></td>
                <td style="color:var(--text-muted);">${esc(f.folder_key)}</td>
                <td><input class="text-input org-folder-name" style="width:100%;" data-fkey="${esc(f.folder_key)}" value="${esc(f.folder_name)}" /></td>
                <td><span class="badge badge-indigo">${f.photo_count}</span></td>
                <td>
                  <div style="display:flex;gap:4px;">
                    ${f.sample_ids
                      .map(
                        (sid) =>
                          `<img src="/api/photos/${sid}/thumb" style="width:34px;height:34px;object-fit:cover;border-radius:4px;" />`
                      )
                      .join("")}
                  </div>
                </td>
              </tr>`
              )
              .join("")}
          </tbody>
        </table>
      </div>

      <h4 style="margin-bottom:8px;">Vista previa de movimientos (primeros 60)</h4>
      <div class="table-wrap" style="max-height:280px;overflow-y:auto;">
        <table>
          <thead><tr><th>Origen</th><th>Destino exacto</th><th>Estado</th></tr></thead>
          <tbody>
            ${latestProposal.operations
              .slice(0, 60)
              .map(
                (op) => `
              <tr>
                <td style="font-size:11.5px;color:var(--text-muted);">${esc(op.old_path)}</td>
                <td style="font-size:11.5px;"><strong>${esc(op.new_path)}</strong></td>
                <td>${
                  uncheckedFolders.has(op.folder_key)
                    ? '<span class="badge badge-slate">Omitido</span>'
                    : op.conflict
                    ? '<span class="badge badge-amber">Ajustado</span>'
                    : op.will_create_dir
                    ? '<span class="badge badge-indigo">Crea carpeta</span>'
                    : '<span class="badge badge-emerald">Mover</span>'
                }</td>
              </tr>`
              )
              .join("")}
          </tbody>
        </table>
      </div>
    </div>
  `;

  area.querySelectorAll(".org-folder-chk").forEach((chk) => {
    chk.addEventListener("change", () => {
      const key = chk.dataset.fkey;
      if (chk.checked) uncheckedFolders.delete(key);
      else uncheckedFolders.add(key);
      renderProposal();
    });
  });

  area.querySelector("#org-recalc-names").addEventListener("click", () => {
    area.querySelectorAll(".org-folder-name").forEach((inp) => {
      customFolderNames[inp.dataset.fkey] = inp.value.trim();
    });
    generateProposal(true);
  });
}

async function executeProposal() {
  if (!latestProposal) return;
  const ops = latestProposal.operations
    .filter((op) => !uncheckedFolders.has(op.folder_key) && op.changed)
    .map((op) => ({ photo_id: op.photo_id, old_path: op.old_path, new_path: op.new_path }));
  if (!ops.length) return;
  if (!confirm(`¿Mover físicamente ${ops.length} foto(s) a las subcarpetas propuestas? Podrás deshacerlo desde el Historial.`)) {
    return;
  }
  const btn = document.getElementById("org-exec-btn");
  btn.disabled = true;
  try {
    const res = await api.organizeExecute(ops);
    toast(
      `Organización completada: ${res.succeeded} movidas (${res.created_dirs.length} subcarpetas nuevas, ${res.failed} errores).`,
      res.failed ? "warning" : "success"
    );
    latestProposal = null;
    document.getElementById("org-proposal-area").innerHTML = "";
    emit("photosMutated");
    refreshHistory();
  } catch (err) {
    toast(err.message, "error");
    btn.disabled = false;
  }
}

export async function refreshHistory() {
  const wrap = document.getElementById("org-history-wrap");
  if (!wrap) return;
  try {
    const batches = await api.actionHistory();
    if (!batches.length) {
      wrap.innerHTML = `<div style="color:var(--text-muted);font-size:12.5px;">Todavía no hay operaciones registradas en disco.</div>`;
      return;
    }
    const labels = {
      rename: "Renombrado",
      move: "Movimiento",
      organize: "Subcarpetas IA",
      delete: "Borrado (papelera)",
    };
    wrap.innerHTML = `
      <div class="table-wrap">
        <table>
          <thead>
            <tr><th>Fecha</th><th>Tipo</th><th>Éxito / Fallos</th><th>Carpetas creadas</th><th>Estado</th><th>Acción</th></tr>
          </thead>
          <tbody>
            ${batches
              .map(
                (b) => `
              <tr>
                <td>${esc(formatDate(b.created_at))}</td>
                <td><span class="badge badge-indigo">${esc(labels[b.op_type] || b.op_type)}</span></td>
                <td>${b.succeeded_items} ok · ${b.failed_items} err</td>
                <td>${(b.created_dirs || []).length}</td>
                <td>${
                  b.undone
                    ? '<span class="badge badge-slate">Deshecho</span>'
                    : b.op_type === "delete"
                    ? '<span class="badge badge-amber">En papelera</span>'
                    : '<span class="badge badge-emerald">Aplicado</span>'
                }</td>
                <td>${
                  !b.undone && b.op_type !== "delete" && b.succeeded_items > 0
                    ? `<button class="btn btn-secondary btn-xs" data-undo-id="${b.id}">Deshacer lote</button>`
                    : "—"
                }</td>
              </tr>`
              )
              .join("")}
          </tbody>
        </table>
      </div>
    `;
    wrap.querySelectorAll("[data-undo-id]").forEach((btn) => {
      btn.addEventListener("click", async () => {
        const bid = Number(btn.dataset.undoId);
        try {
          const res = await api.undoBatch(bid);
          toast(`Lote deshecho: ${res.restored} fotos restauradas.`, "success");
          emit("photosMutated");
          refreshHistory();
        } catch (err) {
          toast(err.message, "error");
        }
      });
    });
  } catch (err) {
    wrap.innerHTML = `<div style="color:var(--crimson);">${esc(err.message)}</div>`;
  }
}
