/** Main SPA bootstrap wiring navigation, top bar, bulk bar, and live job polling. */

import { api } from "./api.js";
import { state, on, emit, clearSelection } from "./state.js";
import {
  openFolderBrowser,
  openBulkRenameModal,
  openBulkMoveModal,
} from "./modals.js";
import { initGallery, refreshGallery } from "./gallery.js";
import { initDuplicates, refreshDuplicates } from "./duplicates.js";
import {
  initOrganize,
  prefillOrganizeFromSelection,
  refreshHistory,
} from "./organize.js";
import { initBenchmark, refreshBenchmark } from "./benchmark.js";
import { initConfig, refreshConfig } from "./config.js";
import { esc, toast } from "./utils.js";

let jobPollTimer = null;
let lastJobStatus = "";

function switchTab(tabName) {
  state.activeTab = tabName;
  document.querySelectorAll(".nav-tab").forEach((btn) => {
    btn.classList.toggle("active", btn.dataset.tab === tabName);
  });
  document.querySelectorAll(".tab-panel").forEach((panel) => {
    panel.classList.toggle("active", panel.id === `tab-${tabName}`);
  });
  if (tabName === "gallery") refreshGallery();
  if (tabName === "duplicates") refreshDuplicates();
  if (tabName === "organize") {
    prefillOrganizeFromSelection();
    refreshHistory();
  }
  if (tabName === "benchmark") refreshBenchmark();
  if (tabName === "config") refreshConfig();
}

function updateArchPills() {
  const active = (state.config && state.config.active_architecture) || "lightweight";
  document.querySelectorAll(".arch-pill").forEach((btn) => {
    btn.classList.toggle("active", btn.dataset.arch === active);
  });
}

async function loadFolders(selectId = null) {
  try {
    state.folders = await api.listFolders();
    const sel = document.getElementById("global-folder-select");
    if (!state.folders.length) {
      sel.innerHTML = `<option value="">Sin carpetas escaneadas aún...</option>`;
      state.activeFolderId = null;
      return;
    }
    sel.innerHTML = state.folders
      .map(
        (f) =>
          `<option value="${f.id}">${esc(f.path)} (${f.photo_count} fotos · ${f.analyzed_count || 0} IA)</option>`
      )
      .join("");
    const targetId = selectId || state.activeFolderId || state.folders[0].id;
    if (state.folders.some((f) => f.id === targetId)) {
      state.activeFolderId = targetId;
    } else {
      state.activeFolderId = state.folders[0].id;
    }
    sel.value = String(state.activeFolderId);
  } catch (err) {
    toast(err.message, "error");
  }
}

function renderJobBanner(job) {
  const banner = document.getElementById("job-banner");
  if (!job) {
    banner.classList.add("hidden");
    return;
  }
  banner.classList.remove("hidden");
  document.getElementById("job-title").textContent = job.title;
  document.getElementById("job-message").textContent = job.message;
  document.getElementById("job-percent").textContent = `${Math.round(job.percent || 0)}%`;
  document.getElementById("job-progress-fill").style.width = `${job.percent || 0}%`;

  const dot = document.getElementById("job-status-dot");
  dot.className = `status-dot ${job.status}`;

  const pauseBtn = document.getElementById("btn-job-pause");
  const resumeBtn = document.getElementById("btn-job-resume");
  const cancelBtn = document.getElementById("btn-job-cancel");

  const isRunning = job.status === "running";
  const isPaused = job.status === "paused" || job.status === "paused_quota";
  pauseBtn.classList.toggle("hidden", !isRunning);
  resumeBtn.classList.toggle("hidden", !isPaused);
  cancelBtn.classList.toggle("hidden", !(isRunning || isPaused));
}

async function pollJobs() {
  try {
    const list = await api.activeJobs();
    const job = list[0] || null;
    if (!job) {
      state.activeJob = null;
      renderJobBanner(null);
      return;
    }

    const prevId = state.activeJob && state.activeJob.id;
    state.activeJob = job;
    const activeStates = ["running", "paused", "paused_quota"];
    if (activeStates.includes(job.status)) {
      renderJobBanner(job);
    } else {
      // Briefly show finished job state if it just transitioned
      renderJobBanner(job);
      if (prevId === job.id && activeStates.includes(lastJobStatus)) {
        toast(job.message, job.status === "error" ? "error" : "success");
        await loadFolders(job.stats && job.stats.folder_id ? job.stats.folder_id : null);
        emit("photosMutated");
        emit("jobFinished", job);
        setTimeout(() => {
          if (state.activeJob && state.activeJob.id === job.id && !activeStates.includes(state.activeJob.status)) {
            renderJobBanner(null);
          }
        }, 4500);
      }
    }
    lastJobStatus = job.status;
  } catch {
    // Ignore momentary poll hiccups
  }
}

async function bootstrap() {
  initGallery();
  initDuplicates();
  initOrganize();
  initBenchmark();
  initConfig();

  document.querySelectorAll(".nav-tab").forEach((btn) => {
    btn.addEventListener("click", () => switchTab(btn.dataset.tab));
  });

  document.getElementById("global-folder-select").addEventListener("change", (e) => {
    state.activeFolderId = e.target.value ? Number(e.target.value) : null;
    clearSelection();
    emit("folderChanged", state.activeFolderId);
  });

  document.getElementById("btn-open-folder-browser").addEventListener("click", () => {
    openFolderBrowser({
      title: "Elegir carpeta de imágenes para analizar",
      confirmLabel: "Escanear esta carpeta",
      onSelect: async (chosenPath) => {
        try {
          const job = await api.scanFolder(chosenPath, true);
          emit("jobStarted", job);
          toast(`Escaneando ${chosenPath}...`, "info");
        } catch (err) {
          toast(err.message, "error");
        }
      },
    });
  });

  document.querySelectorAll(".arch-pill").forEach((btn) => {
    btn.addEventListener("click", async () => {
      const arch = btn.dataset.arch;
      try {
        if (arch === "hybrid" && state.hardware && !state.hardware.hybrid_engine_installed) {
          toast(
            "El motor Híbrido (ONNX CLIP) no está instalado. Ejecuta instalar_windows.bat opción [2] o [3].",
            "warning",
            5500
          );
          return;
        }
        state.config = await api.saveConfig({ active_architecture: arch });
        updateArchPills();
        emit("configChanged", state.config);
        toast(
          arch === "hybrid"
            ? "Arquitectura B (Híbrida ONNX CLIP) activada."
            : "Arquitectura A (Ultraligera) activada.",
          "success"
        );
      } catch (err) {
        toast(err.message, "error");
      }
    });
  });

  // Job banner buttons
  document.getElementById("btn-job-pause").addEventListener("click", async () => {
    if (state.activeJob) renderJobBanner(await api.pauseJob(state.activeJob.id));
  });
  document.getElementById("btn-job-resume").addEventListener("click", async () => {
    if (state.activeJob) renderJobBanner(await api.resumeJob(state.activeJob.id));
  });
  document.getElementById("btn-job-cancel").addEventListener("click", async () => {
    if (state.activeJob) renderJobBanner(await api.cancelJob(state.activeJob.id));
  });

  // Bulk bar actions
  on("selectionChanged", (sel) => {
    const bar = document.getElementById("bulk-bar");
    document.getElementById("bulk-selected-count").textContent = String(sel.size);
    bar.classList.toggle("hidden", sel.size === 0);
  });

  document.getElementById("bulk-rename-btn").addEventListener("click", () => {
    if (state.selectedIds.size) openBulkRenameModal([...state.selectedIds]);
  });
  document.getElementById("bulk-move-btn").addEventListener("click", () => {
    if (state.selectedIds.size) openBulkMoveModal([...state.selectedIds]);
  });
  document.getElementById("bulk-organize-btn").addEventListener("click", () => {
    switchTab("organize");
  });
  document.getElementById("bulk-delete-btn").addEventListener("click", async () => {
    const ids = [...state.selectedIds];
    if (!ids.length) return;
    if (!confirm(`¿Enviar ${ids.length} foto(s) seleccionada(s) a la Papelera de reciclaje?`)) {
      return;
    }
    try {
      const res = await api.deletePhotos(ids);
      toast(`Enviadas ${res.deleted} fotos a la papelera (${res.failed} errores).`, "success");
      clearSelection();
      emit("photosMutated");
    } catch (err) {
      toast(err.message, "error");
    }
  });
  document.getElementById("bulk-clear-btn").addEventListener("click", clearSelection);

  on("jobStarted", (job) => {
    state.activeJob = job;
    lastJobStatus = job.status;
    renderJobBanner(job);
  });
  on("configChanged", updateArchPills);

  try {
    const [cfg, hw] = await Promise.all([api.getConfig(), api.hardware()]);
    state.config = cfg;
    state.hardware = hw;
    updateArchPills();
  } catch (err) {
    toast(`Error inicializando: ${err.message}`, "error");
  }

  await loadFolders();
  refreshGallery();
  jobPollTimer = setInterval(pollJobs, 1500);
}

bootstrap();
