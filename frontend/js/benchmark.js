/** Comparar Arquitecturas (A vs B) benchmark view module. */

import { api } from "./api.js";
import { state, on, emit } from "./state.js";
import { esc, formatDate, toast } from "./utils.js";

export function initBenchmark() {
  const root = document.getElementById("tab-benchmark");
  root.innerHTML = `
    <div id="bench-hw-card" class="card"></div>

    <div class="card">
      <div style="display:flex;justify-content:space-between;align-items:center;flex-wrap:wrap;gap:12px;">
        <div>
          <h3>Comparativa directa: Arquitectura A vs Arquitectura B</h3>
          <p style="font-size:12.5px;color:var(--text-muted);margin-top:4px;">
            Ejecuta ambas arquitecturas sobre una muestra real de tu carpeta activa para medir velocidad, RAM, aceleración y calidad en tu equipo.
          </p>
        </div>
        <div style="display:flex;gap:8px;align-items:center;">
          <label style="font-size:12px;color:var(--text-muted);">Muestra:</label>
          <select id="bench-sample-size" class="select-input">
            <option value="10">10 fotos</option>
            <option value="25" selected>25 fotos</option>
            <option value="50">50 fotos</option>
            <option value="100">100 fotos</option>
          </select>
          <button id="bench-run-btn" class="btn btn-primary btn-sm">Ejecutar comparativa</button>
        </div>
      </div>
    </div>

    <div id="bench-latest-card" style="margin-top:14px;"></div>

    <div class="card" style="margin-top:14px;">
      <h3 style="margin-bottom:10px;">Historial de comparativas</h3>
      <div id="bench-history"></div>
    </div>
  `;

  root.querySelector("#bench-run-btn").addEventListener("click", async () => {
    if (!state.activeFolderId) {
      toast("Escanea y selecciona una carpeta antes de ejecutar la comparativa.", "warning");
      return;
    }
    const sampleSize = Number(root.querySelector("#bench-sample-size").value);
    try {
      const job = await api.runBenchmark(state.activeFolderId, sampleSize);
      emit("jobStarted", job);
      toast("Comparativa A vs B iniciada en segundo plano.", "info");
    } catch (err) {
      toast(err.message, "error");
    }
  });

  on("jobFinished", (job) => {
    if (job.job_type === "benchmark") {
      refreshBenchmark();
    }
  });
}

export async function refreshBenchmark() {
  const hwCard = document.getElementById("bench-hw-card");
  const latestEl = document.getElementById("bench-latest-card");
  const histEl = document.getElementById("bench-history");
  if (!hwCard) return;

  try {
    const [hw, runs] = await Promise.all([api.hardware(), api.benchmarkHistory()]);
    state.hardware = hw;

    hwCard.innerHTML = `
      <div style="display:flex;justify-content:space-between;align-items:flex-start;flex-wrap:wrap;gap:12px;">
        <div>
          <h3>Hardware detectado</h3>
          <div style="font-size:12.5px;color:var(--text-muted);margin-top:6px;">
            <div><strong>Sistema:</strong> ${esc(hw.os)}</div>
            <div><strong>CPU:</strong> ${esc(hw.cpu_info)} (${hw.cpu_cores_physical} núcleos físicos / ${hw.cpu_cores_logical} hilos)</div>
            <div><strong>RAM:</strong> ${hw.ram_available_gb} GB libres de ${hw.ram_total_gb} GB totales</div>
            <div><strong>Motor Híbrido (ONNX CLIP):</strong> ${
              hw.hybrid_engine_installed
                ? `<span class="badge badge-emerald">Instalado</span> (${esc(hw.active_execution_provider)})`
                : `<span class="badge badge-amber">No instalado</span>`
            }</div>
          </div>
        </div>
        <div class="card" style="background:var(--bg-canvas);max-width:420px;padding:12px;">
          <div style="font-size:11px;color:var(--text-muted);font-weight:700;text-transform:uppercase;margin-bottom:4px;">Diagnóstico inicial</div>
          <div style="font-size:12.5px;">${esc(hw.recommendation)}</div>
        </div>
      </div>
    `;

    if (!runs.length) {
      latestEl.innerHTML = `<div class="empty-state"><h3>Aún no hay comparativas guardadas</h3><p style="margin-top:6px;">Pulsa <strong>Ejecutar comparativa</strong> para medir A vs B sobre tus propias fotos.</p></div>`;
      histEl.innerHTML = `<div style="color:var(--text-muted);font-size:12.5px;">Sin ejecuciones previas.</div>`;
      return;
    }

    const r = runs[0];
    const a = r.arch_a;
    const b = r.arch_b;
    const maxFps = Math.max(Number(a.photos_per_sec || 0.1), Number(b.photos_per_sec || 0.1));

    latestEl.innerHTML = `
      <div class="card">
        <div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:12px;flex-wrap:wrap;gap:8px;">
          <h3>Última comparativa (${r.sample_size} fotos)</h3>
          <span style="font-size:12px;color:var(--text-muted);">${esc(formatDate(r.created_at))}</span>
        </div>

        <div class="card" style="background:var(--bg-canvas);border-color:var(--accent);margin-bottom:14px;">
          <strong>Veredicto:</strong> ${esc(r.recommendation)}
        </div>

        <div class="table-wrap">
          <table>
            <thead>
              <tr>
                <th>Métrica</th>
                <th>A · Ultraligera</th>
                <th>B · Híbrida (ONNX CLIP)</th>
              </tr>
            </thead>
            <tbody>
              <tr>
                <td>Estado / Motor</td>
                <td>${esc(a.execution_provider)}</td>
                <td>${
                  b.status === "ok"
                    ? esc(b.execution_provider)
                    : `<span class="badge badge-amber">${esc(b.status)}</span> ${esc(b.message || "")}`
                }</td>
              </tr>
              <tr>
                <td>Tiempo de carga de modelo</td>
                <td>0.0 s</td>
                <td>${b.model_load_sec !== null ? `${b.model_load_sec} s` : "—"}</td>
              </tr>
              <tr>
                <td>Tiempo de procesado</td>
                <td><strong>${a.inference_sec} s</strong></td>
                <td><strong>${b.inference_sec !== null ? `${b.inference_sec} s` : "—"}</strong></td>
              </tr>
              <tr>
                <td>Velocidad (fotos/s)</td>
                <td>
                  ${a.photos_per_sec} fotos/s
                  <div class="bench-bar-track" style="margin-top:4px;"><div class="bench-bar-fill-a" style="width:${Math.round((a.photos_per_sec / maxFps) * 100)}%"></div></div>
                </td>
                <td>
                  ${b.photos_per_sec !== null ? `${b.photos_per_sec} fotos/s` : "—"}
                  ${
                    b.photos_per_sec !== null
                      ? `<div class="bench-bar-track" style="margin-top:4px;"><div class="bench-bar-fill-b" style="width:${Math.round((b.photos_per_sec / maxFps) * 100)}%"></div></div>`
                      : ""
                  }
                </td>
              </tr>
              <tr>
                <td>Delta RAM aprox.</td>
                <td>${a.ram_delta_mb} MB</td>
                <td>${b.ram_delta_mb !== null ? `${b.ram_delta_mb} MB` : "—"}</td>
              </tr>
              <tr>
                <td>Grupos por similitud detectados</td>
                <td>${a.similarity_clusters}</td>
                <td>${b.similarity_clusters !== null ? b.similarity_clusters : "—"}</td>
              </tr>
              <tr>
                <td>Búsqueda semántica offline</td>
                <td><span class="badge badge-amber">No (solo texto/API)</span></td>
                <td><span class="badge badge-emerald">Sí (0 llamadas API)</span></td>
              </tr>
            </tbody>
          </table>
        </div>
      </div>
    `;

    histEl.innerHTML = `
      <div class="table-wrap">
        <table>
          <thead><tr><th>Fecha</th><th>Muestra</th><th>A (fotos/s)</th><th>B (fotos/s)</th><th>Veredicto</th></tr></thead>
          <tbody>
            ${runs
              .map(
                (run) => `
              <tr>
                <td>${esc(formatDate(run.created_at))}</td>
                <td>${run.sample_size}</td>
                <td>${run.arch_a.photos_per_sec}</td>
                <td>${run.arch_b.photos_per_sec !== null ? run.arch_b.photos_per_sec : run.arch_b.status}</td>
                <td style="font-size:12px;color:var(--text-muted);">${esc(run.recommendation)}</td>
              </tr>`
              )
              .join("")}
          </tbody>
        </table>
      </div>
    `;
  } catch (err) {
    toast(err.message, "error");
  }
}
