/** Utility helpers for FotoCatálogo IA Web. */

const INVALID_WIN_CHARS = /[<>:"/\\|?*\x00-\x1f]/g;
const WINDOWS_RESERVED = new Set([
  "CON", "PRN", "AUX", "NUL",
  ...Array.from({ length: 9 }, (_, i) => `COM${i + 1}`),
  ...Array.from({ length: 9 }, (_, i) => `LPT${i + 1}`),
]);

export function esc(str) {
  return String(str ?? "")
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#39;");
}

export function formatBytes(bytes) {
  const b = Number(bytes || 0);
  if (b < 1024) return `${b} B`;
  if (b < 1024 * 1024) return `${(b / 1024).toFixed(1)} KB`;
  if (b < 1024 * 1024 * 1024) return `${(b / (1024 * 1024)).toFixed(2)} MB`;
  return `${(b / (1024 * 1024 * 1024)).toFixed(2)} GB`;
}

export function formatDate(msOrIso) {
  if (!msOrIso) return "—";
  const d = typeof msOrIso === "number" ? new Date(msOrIso) : new Date(msOrIso);
  if (Number.isNaN(d.getTime())) return String(msOrIso);
  return d.toISOString().replace("T", " ").slice(0, 19);
}

export function extractDateParts(item) {
  const d = item.lastModified ? new Date(item.lastModified) : new Date();
  if (Number.isNaN(d.getTime())) return { date: "sin-fecha", year: "Sin-año" };
  const yyyy = String(d.getFullYear());
  const mm = String(d.getMonth() + 1).padStart(2, "0");
  const dd = String(d.getDate()).padStart(2, "0");
  return { date: `${yyyy}-${mm}-${dd}`, year: yyyy };
}

export function slugifyText(text, maxLen = 80) {
  const cleaned = String(text || "")
    .normalize("NFKD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/[^a-zA-Z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .toLowerCase();
  return cleaned.slice(0, maxLen).replace(/-+$/g, "") || "foto";
}

export function sanitizeWindowsName(name, maxLen = 110, fallback = "archivo") {
  let cleaned = String(name || "")
    .trim()
    .replace(INVALID_WIN_CHARS, "_")
    .replace(/\s+/g, " ")
    .replace(/^[ .]+|[ .]+$/g, "");
  if (!cleaned) cleaned = fallback;
  if (WINDOWS_RESERVED.has(cleaned.toUpperCase())) cleaned = `_${cleaned}`;
  if (cleaned.length > maxLen) cleaned = cleaned.slice(0, maxLen).replace(/[ .]+$/g, "");
  return cleaned || fallback;
}

export function splitName(filename) {
  const idx = filename.lastIndexOf(".");
  if (idx <= 0) return { stem: filename, ext: "" };
  return { stem: filename.slice(0, idx), ext: filename.slice(idx) };
}

export function resolveUniqueName(dirRel, desiredName, reservedSetLower, selfPathLower = "") {
  const { stem, ext } = splitName(desiredName);
  const normDir = dirRel ? `${dirRel.replace(/\/+$/g, "")}/` : "";
  let candidate = desiredName;
  let counter = 1;
  let conflict = false;
  while (true) {
    const fullLower = `${normDir}${candidate}`.toLowerCase();
    const taken = reservedSetLower.has(fullLower) && fullLower !== selfPathLower;
    if (!taken) {
      reservedSetLower.add(fullLower);
      return { name: candidate, fullRel: `${normDir}${candidate}`, conflict };
    }
    conflict = true;
    const suffix = `_${counter}`;
    const maxStem = Math.max(1, 110 - suffix.length);
    candidate = `${stem.slice(0, maxStem)}${suffix}${ext}`;
    counter++;
  }
}

export function toast(message, type = "info", timeoutMs = 4200) {
  const container = document.getElementById("toast-container");
  if (!container) return;
  const el = document.createElement("div");
  el.className = `toast ${type}`;
  el.textContent = message;
  container.appendChild(el);
  setTimeout(() => el.remove(), timeoutMs);
}
