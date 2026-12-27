/** Direct-browser free vision AI provider clients with RPM throttling and failover. */

import { resizeFileToBase64 } from "./hashing.js";
import { slugifyText } from "./utils.js";

const VISION_PROMPT = `Analiza esta fotografía y responde ÚNICAMENTE con un objeto JSON válido (sin markdown, sin texto extra) en ESPAÑOL con estas claves exactas:
{
  "category": "Una sola categoría corta (elige preferentemente entre: Familia y Personas, Viajes y Paisajes, Mascotas y Animales, Comida y Bebida, Documentos y Texto, Naturaleza y Plantas, Vehículos, Arquitectura y Ciudad, Capturas y Pantallas, Eventos y Celebraciones, Deporte, Arte y Diseño, Objetos)",
  "title": "Título descriptivo breve de 3 a 6 palabras",
  "description": "Descripción clara de 1 o 2 frases",
  "tags": ["etiqueta1", "etiqueta2", "etiqueta3", "etiqueta4"],
  "suggested_slug": "nombre-corto-en-minusculas-sin-tildes"
}`;

const lastCallTs = {};
const cooldownUntil = {};

function parseAiJson(rawText) {
  let text = String(rawText || "").trim();
  text = text.replace(/^```(?:json)?\s*/i, "").replace(/\s*```$/, "");
  let parsed = null;
  try {
    const obj = JSON.parse(text);
    if (obj && typeof obj === "object") parsed = obj;
  } catch {
    const m = text.match(/\{[\s\S]*\}/);
    if (m) {
      try {
        const obj = JSON.parse(m[0]);
        if (obj && typeof obj === "object") parsed = obj;
      } catch {
        parsed = null;
      }
    }
  }
  if (!parsed) {
    const desc = text.slice(0, 260).replace(/\n/g, " ").trim();
    return {
      category: "Sin clasificar",
      title: desc.slice(0, 42) || "Foto analizada",
      description: desc,
      tags: [],
      suggested_slug: slugifyText(desc.slice(0, 42) || "foto"),
    };
  }
  const tagsRaw = parsed.tags;
  const tags = Array.isArray(tagsRaw)
    ? tagsRaw.map((t) => String(t).trim()).filter(Boolean)
    : typeof tagsRaw === "string"
    ? tagsRaw.split(",").map((t) => t.trim()).filter(Boolean)
    : [];
  const title = String(parsed.title || "").trim().slice(0, 100);
  const category = String(parsed.category || "Sin clasificar").trim().slice(0, 60);
  return {
    category: category || "Sin clasificar",
    title,
    description: String(parsed.description || "").trim().slice(0, 500),
    tags: tags.slice(0, 12),
    suggested_slug: slugifyText(String(parsed.suggested_slug || title || category), 60),
  };
}

function makeHttpError(providerId, status, detail) {
  const err = new Error(`${providerId} (${status}): ${detail}`);
  err.status = status;
  return err;
}

async function callGemini(cfg, b64, mime) {
  const model = cfg.model || "gemini-2.5-flash";
  const url = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:generateContent`;
  const resp = await fetch(url, {
    method: "POST",
    headers: { "Content-Type": "application/json", "x-goog-api-key": cfg.api_key },
    body: JSON.stringify({
      contents: [{ parts: [{ text: VISION_PROMPT }, { inline_data: { mime_type: mime, data: b64 } }] }],
      generationConfig: { temperature: 0.2, maxOutputTokens: 512, responseMimeType: "application/json" },
    }),
  });
  if (!resp.ok) throw makeHttpError("gemini", resp.status, (await resp.text()).slice(0, 180));
  const data = await resp.json();
  const parts = data.candidates?.[0]?.content?.parts || [];
  return parseAiJson(parts.map((p) => p.text || "").join(""));
}

async function callOpenAICompat(cfg, b64, mime, baseUrl) {
  const headers = {
    Authorization: `Bearer ${cfg.api_key}`,
    "Content-Type": "application/json",
  };
  if (cfg.id === "openrouter") {
    headers["X-Title"] = "FotoCatalogo IA Web";
  }
  const resp = await fetch(`${baseUrl}/chat/completions`, {
    method: "POST",
    headers,
    body: JSON.stringify({
      model: cfg.model || (cfg.id === "openrouter" ? "openrouter/free" : "meta-llama/llama-4-scout-17b-16e-instruct"),
      temperature: 0.2,
      max_tokens: 512,
      messages: [
        {
          role: "user",
          content: [
            { type: "text", text: VISION_PROMPT },
            { type: "image_url", image_url: { url: `data:${mime};base64,${b64}` } },
          ],
        },
      ],
    }),
  });
  if (!resp.ok) throw makeHttpError(cfg.id, resp.status, (await resp.text()).slice(0, 180));
  const data = await resp.json();
  const content = data.choices?.[0]?.message?.content;
  const text = Array.isArray(content) ? content.map((p) => p.text || "").join("") : String(content || "");
  return parseAiJson(text);
}

async function callOllama(cfg, b64) {
  const base = (cfg.base_url || "http://127.0.0.1:11434").replace(/\/+$/g, "");
  const resp = await fetch(`${base}/api/chat`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      model: cfg.model || "llava",
      stream: false,
      format: "json",
      options: { temperature: 0.2 },
      messages: [{ role: "user", content: VISION_PROMPT, images: [b64] }],
    }),
  });
  if (!resp.ok) throw makeHttpError("ollama", resp.status, (await resp.text()).slice(0, 180));
  const data = await resp.json();
  return parseAiJson(data.message?.content || "");
}

export function getUsableProviders(settings) {
  return (settings.providers || [])
    .filter((p) => p.enabled)
    .sort((a, b) => Number(a.priority || 99) - Number(b.priority || 99))
    .filter((p) => {
      if (p.id === "cloudflare") return false; // Blocked by CORS in pure browser
      if (p.id === "ollama") return Boolean((p.base_url || "").trim());
      return Boolean((p.api_key || "").trim());
    });
}

function sleep(ms) {
  return new Promise((r) => setTimeout(r, ms));
}

export async function analyzeWithProviders(fileOrBlob, settings) {
  const usable = getUsableProviders(settings);
  if (!usable.length) {
    const err = new Error("No hay ninguna API gratuita activa con clave en 'Configuración y APIs'.");
    err.code = "NO_PROVIDER";
    throw err;
  }

  const maxPx = Number(settings.max_upload_px || 768);
  const rpm = Math.max(1, Number(settings.api_rpm_limit || 12));
  const minGapMs = 60000 / rpm;
  const { b64, mime } = await resizeFileToBase64(fileOrBlob, maxPx, 0.8);
  const now = Date.now();
  const errors = [];

  for (const cfg of usable) {
    const coolEnd = cooldownUntil[cfg.id] || 0;
    if (coolEnd > now) {
      errors.push(`${cfg.id}: en pausa (${Math.ceil((coolEnd - now) / 1000)}s)`);
      continue;
    }
    if (cfg.id !== "ollama") {
      const wait = minGapMs - (Date.now() - (lastCallTs[cfg.id] || 0));
      if (wait > 0) await sleep(wait);
    }
    try {
      lastCallTs[cfg.id] = Date.now();
      let meta;
      if (cfg.id === "gemini") meta = await callGemini(cfg, b64, mime);
      else if (cfg.id === "openrouter") meta = await callOpenAICompat(cfg, b64, mime, "https://openrouter.ai/api/v1");
      else if (cfg.id === "groq") meta = await callOpenAICompat(cfg, b64, mime, "https://api.groq.com/openai/v1");
      else if (cfg.id === "ollama") meta = await callOllama(cfg, b64);
      else continue;
      return { meta, provider: cfg.id };
    } catch (err) {
      if (err.status === 429) {
        cooldownUntil[cfg.id] = Date.now() + 65000;
        errors.push(`${cfg.id}: cuota agotada (429)`);
      } else if (err.status === 401 || err.status === 403) {
        cooldownUntil[cfg.id] = Date.now() + 600000;
        errors.push(`${cfg.id}: clave inválida (${err.status})`);
      } else {
        cooldownUntil[cfg.id] = Date.now() + 15000;
        errors.push(`${cfg.id}: ${err.message}`);
      }
    }
  }

  const outErr = new Error(`Todos los proveedores fallaron o están en pausa. ${errors.join(" | ")}`);
  outErr.code = "ALL_RATE_LIMITED";
  throw outErr;
}

export async function testProviderConnection(cfg) {
  if (cfg.id === "cloudflare") {
    return { ok: false, message: "Cloudflare bloquea CORS directo en navegador. Úsalo en la versión instalable de Windows." };
  }
  try {
    if (cfg.id === "gemini") {
      if (!cfg.api_key) return { ok: false, message: "Introduce una API key de Google AI Studio." };
      const resp = await fetch("https://generativelanguage.googleapis.com/v1beta/models?pageSize=50", {
        headers: { "x-goog-api-key": cfg.api_key },
      });
      if (!resp.ok) return { ok: false, message: `Google AI Studio rechazó la clave (${resp.status}).` };
      const data = await resp.json();
      return { ok: true, message: `Conexión correcta (${(data.models || []).length} modelos disponibles).` };
    }
    if (cfg.id === "openrouter" || cfg.id === "groq") {
      if (!cfg.api_key) return { ok: false, message: `Introduce una API key de ${cfg.id}.` };
      const base = cfg.id === "openrouter" ? "https://openrouter.ai/api/v1" : "https://api.groq.com/openai/v1";
      const resp = await fetch(`${base}/models`, {
        headers: { Authorization: `Bearer ${cfg.api_key}` },
      });
      if (!resp.ok) return { ok: false, message: `Clave rechazada (${resp.status}).` };
      const data = await resp.json();
      return { ok: true, message: `Conexión correcta (${(data.data || []).length} modelos listados).` };
    }
    if (cfg.id === "ollama") {
      const base = (cfg.base_url || "http://127.0.0.1:11434").replace(/\/+$/g, "");
      const resp = await fetch(`${base}/api/tags`);
      if (!resp.ok) return { ok: false, message: `Ollama respondió HTTP ${resp.status}.` };
      const data = await resp.json();
      const names = (data.models || []).map((m) => m.name);
      return { ok: true, message: `Ollama conectado (${names.length} modelos: ${names.slice(0, 3).join(", ")}).` };
    }
    return { ok: false, message: "Proveedor no soportado en modo navegador." };
  } catch (err) {
    return { ok: false, message: `Error de red o CORS: ${err.message}` };
  }
}

export async function fetchProviderModels(cfg) {
  if (cfg.id === "openrouter") {
    const resp = await fetch("https://openrouter.ai/api/v1/models", {
      headers: cfg.api_key ? { Authorization: `Bearer ${cfg.api_key}` } : {},
    });
    if (!resp.ok) throw new Error(`HTTP ${resp.status}`);
    const data = await resp.json();
    const out = [{ id: "openrouter/free", label: "openrouter/free (Router automático)" }];
    (data.data || []).forEach((m) => {
      const mid = String(m.id || "");
      const isFree = mid.endsWith(":free") || (String(m.pricing?.prompt) === "0" && String(m.pricing?.completion) === "0");
      const mods = m.architecture?.input_modalities || [];
      const modStr = String(m.architecture?.modality || "");
      if (isFree && (mods.includes("image") || modStr.includes("image"))) {
        out.push({ id: mid, label: `${m.name || mid} [GRATIS]` });
      }
    });
    return out.slice(0, 50);
  }
  if (cfg.id === "gemini") {
    if (!cfg.api_key) throw new Error("Guarda primero tu API key de Gemini.");
    const resp = await fetch("https://generativelanguage.googleapis.com/v1beta/models?pageSize=100", {
      headers: { "x-goog-api-key": cfg.api_key },
    });
    if (!resp.ok) throw new Error(`HTTP ${resp.status}`);
    const data = await resp.json();
    return (data.models || [])
      .filter((m) => (m.supportedGenerationMethods || []).includes("generateContent"))
      .map((m) => ({ id: String(m.name || "").replace("models/", ""), label: m.displayName || m.name }))
      .filter((m) => /gemini|gemma/i.test(m.id))
      .slice(0, 40);
  }
  if (cfg.id === "groq") {
    if (!cfg.api_key) throw new Error("Guarda primero tu API key de Groq.");
    const resp = await fetch("https://api.groq.com/openai/v1/models", {
      headers: { Authorization: `Bearer ${cfg.api_key}` },
    });
    if (!resp.ok) throw new Error(`HTTP ${resp.status}`);
    const data = await resp.json();
    return (data.data || []).map((m) => ({ id: m.id, label: m.id })).slice(0, 40);
  }
  if (cfg.id === "ollama") {
    const base = (cfg.base_url || "http://127.0.0.1:11434").replace(/\/+$/g, "");
    const resp = await fetch(`${base}/api/tags`);
    if (!resp.ok) throw new Error(`HTTP ${resp.status}`);
    const data = await resp.json();
    return (data.models || []).map((m) => ({ id: m.name, label: m.name }));
  }
  return [];
}
