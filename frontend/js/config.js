/** Configuración y APIs Gratuitas Recomendadas view module. */

import { api } from "./api.js";
import { state, emit } from "./state.js";
import { esc, toast } from "./utils.js";

let workingProviders = [];

export function initConfig() {
  const root = document.getElementById("tab-config");
  root.innerHTML = `<div id="cfg-wrap"></div>`;
}

export async function refreshConfig() {
  const wrap = document.getElementById("cfg-wrap");
  if (!wrap) return;
  try {
    const [cfg, advisor, hw] = await Promise.all([
      api.getConfig(),
      api.advisor(),
      api.hardware(),
    ]);
    state.config = cfg;
    state.advisor = advisor;
    state.hardware = hw;
    workingProviders = JSON.parse(JSON.stringify(cfg.providers || []));
    renderConfig();
  } catch (err) {
    toast(err.message, "error");
  }
}

function renderConfig() {
  const wrap = document.getElementById("cfg-wrap");
  const cfg = state.config;
  const hw = state.hardware;
  const advMap = Object.fromEntries((state.advisor || []).map((a) => [a.id, a]));

  wrap.innerHTML = `
    <div class="card">
      <h3 style="margin-bottom:12px;">Ajustes generales y de rendimiento</h3>
      <div class="form-grid">
        <div class="field">
          <label>Arquitectura activa</label>
          <select id="cfg-arch" class="select-input">
            <option value="lightweight" ${cfg.active_architecture === "lightweight" ? "selected" : ""}>A · Ultraligera (rápida, API-first + hash/color)</option>
            <option value="hybrid" ${cfg.active_architecture === "hybrid" ? "selected" : ""}>B · Híbrida (ONNX CLIP local + APIs gratuitas)</option>
          </select>
          ${
            !hw.hybrid_engine_installed
              ? `<span style="font-size:11px;color:var(--amber);">Nota: motor B no instalado en este entorno; puedes probarlo tras instalar con opción [2] o [3].</span>`
              : ""
          }
        </div>
        <div class="field">
          <label>Dispositivo para motor local (Arquitectura B)</label>
          <select id="cfg-device" class="select-input">
            <option value="auto" ${cfg.local_device === "auto" ? "selected" : ""}>Automático (DirectML/CUDA si existe, si no CPU)</option>
            <option value="gpu" ${cfg.local_device === "gpu" ? "selected" : ""}>Preferir GPU (DirectML / CUDA)</option>
            <option value="cpu" ${cfg.local_device === "cpu" ? "selected" : ""}>Solo CPU (i7)</option>
          </select>
        </div>
        <div class="field">
          <label>Redimensión antes de enviar a API</label>
          <select id="cfg-max-px" class="select-input">
            <option value="512" ${Number(cfg.max_upload_px) === 512 ? "selected" : ""}>512 px (más rápido y menos tokens)</option>
            <option value="768" ${Number(cfg.max_upload_px) === 768 ? "selected" : ""}>768 px (equilibrio recomendado)</option>
            <option value="1024" ${Number(cfg.max_upload_px) === 1024 ? "selected" : ""}>1024 px (mejor lectura de documentos/texto)</option>
          </select>
        </div>
        <div class="field">
          <label>Límite de ritmo (peticiones/minuto por API)</label>
          <input id="cfg-rpm" type="number" min="1" max="120" class="text-input" value="${cfg.api_rpm_limit}" />
        </div>
        <div class="field">
          <label>Ahorro de cuota</label>
          <label style="display:flex;align-items:center;gap:6px;font-weight:400;margin-top:6px;">
            <input id="cfg-skip-dups" type="checkbox" ${cfg.skip_duplicate_ai_calls ? "checked" : ""} />
            Reutilizar análisis en copias exactas (SHA-256)
          </label>
        </div>
      </div>
      <div style="margin-top:14px;display:flex;gap:10px;align-items:center;">
        <button id="cfg-save-btn" class="btn btn-primary btn-sm">Guardar toda la configuración</button>
        <span style="font-size:11.5px;color:var(--text-muted);">Las API keys se guardan cifradas en local con Fernet y nunca se devuelven en texto plano.</span>
      </div>
    </div>

    <div style="margin-top:18px;margin-bottom:10px;">
      <h3>Guía y configuración de APIs gratuitas recomendadas</h3>
      <p style="font-size:12.5px;color:var(--text-muted);margin-top:4px;">
        El orquestador respeta el orden de prioridad (1 → 5). Si un proveedor agota su cuota gratuita (HTTP 429), salta automáticamente al siguiente activo.
      </p>
    </div>

    <div id="cfg-providers-list">
      ${workingProviders
        .map((p, idx) => {
          const adv = advMap[p.id] || {};
          const badgeClass =
            adv.badge_type === "recommended"
              ? "badge-emerald"
              : adv.badge_type === "warning"
              ? "badge-amber"
              : adv.badge_type === "local"
              ? "badge-indigo"
              : "badge-slate";
          return `
          <div class="provider-card ${p.enabled ? "enabled" : ""}" data-pid="${esc(p.id)}">
            <div class="provider-header">
              <div>
                <div style="display:flex;align-items:center;gap:8px;flex-wrap:wrap;">
                  <strong>#${idx + 1} · ${esc(adv.name || p.id)}</strong>
                  <span class="badge ${badgeClass}">${esc(adv.badge || "")}</span>
                  ${p.has_key ? `<span class="badge badge-emerald">Clave guardada</span>` : ""}
                </div>
                <div style="font-size:12px;color:var(--text-muted);margin-top:4px;">${esc(adv.quota_note || "")}</div>
              </div>
              <div style="display:flex;align-items:center;gap:6px;flex-wrap:wrap;">
                <button class="btn btn-secondary btn-xs" data-move-up="${idx}" ${idx === 0 ? "disabled" : ""}>↑ Prioridad</button>
                <button class="btn btn-secondary btn-xs" data-move-down="${idx}" ${idx === workingProviders.length - 1 ? "disabled" : ""}>↓</button>
                <label style="display:flex;align-items:center;gap:5px;font-size:12px;margin-left:6px;cursor:pointer;">
                  <input type="checkbox" class="prov-enabled" ${p.enabled ? "checked" : ""} /> Activo
                </label>
              </div>
            </div>

            <div class="provider-pros-cons">
              <div>
                <strong style="color:var(--emerald);">Ventajas</strong>
                <ul>${(adv.pros || []).map((t) => `<li>${esc(t)}</li>`).join("")}</ul>
              </div>
              <div>
                <strong style="color:var(--amber);">Limitaciones</strong>
                <ul>${(adv.cons || []).map((t) => `<li>${esc(t)}</li>`).join("")}</ul>
              </div>
            </div>

            <div class="form-grid">
              ${
                adv.requires_key
                  ? `
                <div class="field">
                  <label>API Key ${p.key_preview ? `(actual: ${esc(p.key_preview)})` : ""}</label>
                  <input type="password" class="text-input prov-key" placeholder="${
                    p.has_key ? "Dejar vacío para conservar la clave actual" : "Pega tu API key aquí"
                  }" />
                  ${
                    p.has_key
                      ? `<label style="font-size:11px;font-weight:400;display:flex;gap:4px;align-items:center;"><input type="checkbox" class="prov-clear-key" /> Borrar clave guardada</label>`
                      : ""
                  }
                </div>`
                  : ""
              }
              ${
                adv.requires_account_id
                  ? `
                <div class="field">
                  <label>Cloudflare Account ID</label>
                  <input type="text" class="text-input prov-account" value="${esc(p.account_id || "")}" placeholder="Tu Account ID de Cloudflare" />
                </div>`
                  : ""
              }
              ${
                adv.uses_base_url
                  ? `
                <div class="field">
                  <label>URL local de Ollama</label>
                  <input type="text" class="text-input prov-url" value="${esc(p.base_url || "http://127.0.0.1:11434")}" />
                </div>`
                  : ""
              }
              <div class="field">
                <label>Modelo</label>
                <div style="display:flex;gap:6px;">
                  <input type="text" class="text-input prov-model" style="flex:1;" list="models-${esc(p.id)}" value="${esc(p.model || adv.default_model || "")}" />
                  <datalist id="models-${esc(p.id)}">
                    ${(adv.suggested_models || []).map((m) => `<option value="${esc(m)}"></option>`).join("")}
                  </datalist>
                  <button class="btn btn-secondary btn-xs" data-fetch-models="${esc(p.id)}">Cargar modelos</button>
                </div>
              </div>
            </div>

            <div style="display:flex;justify-content:space-between;align-items:center;margin-top:12px;flex-wrap:wrap;gap:8px;">
              <div style="display:flex;gap:8px;align-items:center;">
                <button class="btn btn-secondary btn-sm" data-test-prov="${esc(p.id)}">Probar conexión</button>
                <span class="prov-test-result" style="font-size:12px;color:var(--text-muted);"></span>
              </div>
              <a href="${esc(adv.key_url || "#")}" target="_blank" rel="noopener noreferrer" class="btn btn-ghost btn-xs" style="color:#a5b4fc;text-decoration:none;">
                Conseguir clave / descargar ↗
              </a>
            </div>
          </div>`;
        })
        .join("")}
    </div>
  `;

  function harvestFormIntoWorking() {
    wrap.querySelectorAll(".provider-card").forEach((card, idx) => {
      const p = workingProviders[idx];
      if (!p) return;
      p.enabled = card.querySelector(".prov-enabled").checked;
      p.priority = idx + 1;
      const modelInp = card.querySelector(".prov-model");
      if (modelInp) p.model = modelInp.value.trim();
      const accInp = card.querySelector(".prov-account");
      if (accInp) p.account_id = accInp.value.trim();
      const urlInp = card.querySelector(".prov-url");
      if (urlInp) p.base_url = urlInp.value.trim();
      const keyInp = card.querySelector(".prov-key");
      if (keyInp && keyInp.value.trim()) p.api_key = keyInp.value.trim();
      const clrChk = card.querySelector(".prov-clear-key");
      p.clear_key = Boolean(clrChk && clrChk.checked);
    });
  }

  wrap.querySelectorAll("[data-move-up]").forEach((btn) => {
    btn.addEventListener("click", () => {
      harvestFormIntoWorking();
      const idx = Number(btn.dataset.moveUp);
      if (idx > 0) {
        [workingProviders[idx - 1], workingProviders[idx]] = [
          workingProviders[idx],
          workingProviders[idx - 1],
        ];
        renderConfig();
      }
    });
  });

  wrap.querySelectorAll("[data-move-down]").forEach((btn) => {
    btn.addEventListener("click", () => {
      harvestFormIntoWorking();
      const idx = Number(btn.dataset.moveDown);
      if (idx < workingProviders.length - 1) {
        [workingProviders[idx], workingProviders[idx + 1]] = [
          workingProviders[idx + 1],
          workingProviders[idx],
        ];
        renderConfig();
      }
    });
  });

  wrap.querySelectorAll("[data-test-prov]").forEach((btn) => {
    btn.addEventListener("click", async () => {
      const pid = btn.dataset.testProv;
      const card = btn.closest(".provider-card");
      const outEl = card.querySelector(".prov-test-result");
      outEl.style.color = "var(--text-muted)";
      outEl.textContent = "Probando...";
      const keyInp = card.querySelector(".prov-key");
      const accInp = card.querySelector(".prov-account");
      const urlInp = card.querySelector(".prov-url");
      const modelInp = card.querySelector(".prov-model");
      try {
        const res = await api.testProvider(pid, {
          api_key: keyInp ? keyInp.value.trim() : undefined,
          account_id: accInp ? accInp.value.trim() : undefined,
          base_url: urlInp ? urlInp.value.trim() : undefined,
          model: modelInp ? modelInp.value.trim() : undefined,
        });
        outEl.style.color = res.ok ? "var(--emerald)" : "var(--crimson)";
        outEl.textContent = res.message;
      } catch (err) {
        outEl.style.color = "var(--crimson)";
        outEl.textContent = err.message;
      }
    });
  });

  wrap.querySelectorAll("[data-fetch-models]").forEach((btn) => {
    btn.addEventListener("click", async () => {
      const pid = btn.dataset.fetchModels;
      const card = btn.closest(".provider-card");
      const datalist = card.querySelector(`#models-${pid}`);
      const outEl = card.querySelector(".prov-test-result");
      outEl.style.color = "var(--text-muted)";
      outEl.textContent = "Consultando modelos...";
      try {
        const res = await api.listProviderModels(pid);
        if (datalist && res.models) {
          datalist.innerHTML = res.models
            .map((m) => `<option value="${esc(m.id)}">${esc(m.label || m.id)}</option>`)
            .join("");
        }
        outEl.style.color = res.ok ? "var(--emerald)" : "var(--amber)";
        outEl.textContent = res.ok
          ? `${(res.models || []).length} modelos cargados en el selector.`
          : res.message || "Usando lista sugerida.";
      } catch (err) {
        outEl.style.color = "var(--crimson)";
        outEl.textContent = err.message;
      }
    });
  });

  wrap.querySelector("#cfg-save-btn").addEventListener("click", async () => {
    harvestFormIntoWorking();
    try {
      const saved = await api.saveConfig({
        active_architecture: wrap.querySelector("#cfg-arch").value,
        local_device: wrap.querySelector("#cfg-device").value,
        max_upload_px: Number(wrap.querySelector("#cfg-max-px").value),
        api_rpm_limit: Number(wrap.querySelector("#cfg-rpm").value),
        skip_duplicate_ai_calls: wrap.querySelector("#cfg-skip-dups").checked,
        providers: workingProviders.map((p, idx) => ({
          id: p.id,
          enabled: p.enabled,
          priority: idx + 1,
          model: p.model,
          api_key: p.api_key || undefined,
          clear_key: Boolean(p.clear_key),
          account_id: p.account_id,
          base_url: p.base_url,
        })),
      });
      state.config = saved;
      workingProviders = JSON.parse(JSON.stringify(saved.providers || []));
      toast("Configuración guardada correctamente.", "success");
      emit("configChanged", saved);
      renderConfig();
    } catch (err) {
      toast(err.message, "error");
    }
  });
}
