/** Browser localStorage persistence and curated free vision provider advisor. */

const SETTINGS_KEY = "fotocatalogo_web_settings_v1";
const BENCHMARKS_KEY = "fotocatalogo_web_benchmarks_v1";

export const PROVIDER_ADVISOR = [
  {
    id: "gemini",
    name: "Google AI Studio (Gemini / Gemma)",
    badge: "Recomendada #1 · Directa en navegador",
    badge_type: "recommended",
    browserSupported: true,
    requiresKey: true,
    usesBaseUrl: false,
    defaultModel: "gemini-2.5-flash",
    suggestedModels: ["gemini-2.5-flash", "gemini-2.5-flash-lite", "gemini-2.0-flash"],
    keyUrl: "https://aistudio.google.com/apikey",
    quotaNote: "Cuota gratuita por proyecto consultable en AI Studio. Funciona directo desde el navegador sin servidor.",
    pros: [
      "Mejor equilibrio entre precisión visual y español natural.",
      "Compatible directamente con llamadas desde el navegador.",
      "Sin tarjeta necesaria para empezar.",
    ],
    cons: [
      "Los límites gratuitos por minuto/día pueden cambiar sin aviso.",
      "Tu clave se guarda solo en el almacenamiento local de este navegador.",
    ],
  },
  {
    id: "openrouter",
    name: "OpenRouter (Modelos :free con visión)",
    badge: "Comodín multi-modelo",
    badge_type: "info",
    browserSupported: true,
    requiresKey: true,
    usesBaseUrl: false,
    defaultModel: "openrouter/free",
    suggestedModels: ["openrouter/free"],
    keyUrl: "https://openrouter.ai/keys",
    quotaNote: "Cuota diaria gratuita limitada (≈50 req/día sin saldo previo). Incluye carga en vivo de modelos :free con visión.",
    pros: [
      "Una sola clave para rotar modelos abiertos gratuitos.",
      "Gran respaldo automático cuando Gemini devuelve HTTP 429.",
    ],
    cons: [
      "Velocidad variable según qué modelo gratuito responda.",
      "Los modelos gratuitos disponibles cambian con frecuencia.",
    ],
  },
  {
    id: "groq",
    name: "GroqCloud (Visión ultrarrápida)",
    badge: "Apoyo rápido",
    badge_type: "warning",
    browserSupported: true,
    requiresKey: true,
    usesBaseUrl: false,
    defaultModel: "meta-llama/llama-4-scout-17b-16e-instruct",
    suggestedModels: ["meta-llama/llama-4-scout-17b-16e-instruct"],
    keyUrl: "https://console.groq.com/keys",
    quotaNote: "Muy rápido para tandas cortas, pero con cuota diaria gratuita recortada recientemente.",
    pros: [
      "Respuestas casi instantáneas.",
      "Ideal como segundo o tercer respaldo.",
    ],
    cons: [
      "Tope diario estricto para analizar miles de fotos seguidas.",
    ],
  },
  {
    id: "ollama",
    name: "Ollama Local (Sin cuotas / Privado)",
    badge: "Local en tu PC",
    badge_type: "local",
    browserSupported: true,
    requiresKey: false,
    usesBaseUrl: true,
    defaultModel: "llava",
    suggestedModels: ["gemma3:4b", "qwen2.5vl:3b", "llava"],
    keyUrl: "https://ollama.com/download",
    quotaNote: "Para llamarlo desde GitHub Pages necesitas iniciar Ollama con permiso CORS (OLLAMA_ORIGINS=*).",
    pros: [
      "Cero cuotas y privacidad total: ninguna foto sale de tu PC.",
    ],
    cons: [
      "Desde la web pública requiere configurar CORS en Ollama y usar http/localhost si el navegador bloquea contenido mixto.",
    ],
  },
  {
    id: "cloudflare",
    name: "Cloudflare Workers AI",
    badge: "Solo edición Windows local",
    badge_type: "warning",
    browserSupported: false,
    requiresKey: true,
    usesBaseUrl: false,
    defaultModel: "@cf/meta/llama-3.2-11b-vision-instruct",
    suggestedModels: ["@cf/meta/llama-3.2-11b-vision-instruct"],
    keyUrl: "https://dash.cloudflare.com/",
    quotaNote: "Cloudflare bloquea peticiones CORS directas desde navegadores. Disponible en la versión Python instalable de Windows incluida en el repo.",
    pros: [
      "Buen respaldo diario en la versión de escritorio Windows.",
    ],
    cons: [
      "No utilizable directamente desde una página estática en GitHub Pages.",
    ],
  },
];

export function defaultSettings() {
  return {
    active_architecture: "lightweight",
    local_device: "auto",
    max_upload_px: 768,
    api_rpm_limit: 12,
    skip_duplicate_ai_calls: true,
    similarity_threshold: 0.78,
    duplicate_hamming_threshold: 6,
    providers: [
      { id: "gemini", enabled: true, priority: 1, model: "gemini-2.5-flash", api_key: "", base_url: "" },
      { id: "openrouter", enabled: false, priority: 2, model: "openrouter/free", api_key: "", base_url: "" },
      { id: "groq", enabled: false, priority: 3, model: "meta-llama/llama-4-scout-17b-16e-instruct", api_key: "", base_url: "" },
      { id: "ollama", enabled: false, priority: 4, model: "llava", api_key: "", base_url: "http://127.0.0.1:11434" },
      { id: "cloudflare", enabled: false, priority: 5, model: "@cf/meta/llama-3.2-11b-vision-instruct", api_key: "", base_url: "" },
    ],
  };
}

export function loadSettings() {
  const def = defaultSettings();
  try {
    const raw = localStorage.getItem(SETTINGS_KEY);
    if (!raw) return def;
    const parsed = JSON.parse(raw);
    const merged = { ...def, ...parsed };
    const existingById = Object.fromEntries((parsed.providers || []).map((p) => [p.id, p]));
    const list = def.providers.map((dp) => ({ ...dp, ...(existingById[dp.id] || {}) }));
    list.sort((a, b) => Number(a.priority || 99) - Number(b.priority || 99));
    list.forEach((p, idx) => { p.priority = idx + 1; });
    merged.providers = list;
    return merged;
  } catch {
    return def;
  }
}

export function saveSettings(settings) {
  localStorage.setItem(SETTINGS_KEY, JSON.stringify(settings));
  return settings;
}

export function loadBenchmarkHistory() {
  try {
    const raw = localStorage.getItem(BENCHMARKS_KEY);
    return raw ? JSON.parse(raw) : [];
  } catch {
    return [];
  }
}

export function saveBenchmarkRun(run) {
  const hist = loadBenchmarkHistory();
  hist.unshift(run);
  localStorage.setItem(BENCHMARKS_KEY, JSON.stringify(hist.slice(0, 15)));
  return hist;
}

export function maskKeyPreview(key) {
  const k = String(key || "").trim();
  if (!k) return "";
  if (k.length <= 8) return "•".repeat(k.length);
  return `${k.slice(0, 4)}••••${k.slice(-4)}`;
}
