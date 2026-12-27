/** Local folder access (File System Access API + fallback + procedural Demo gallery). */

import { analyzeImageBlob } from "./hashing.js";

const SUPPORTED_RE = /\.(jpe?g|png|webp|bmp|gif|tiff?)$/i;
const TRASH_FOLDER = ".papelera_fotocatalogo";

export function supportsFileSystemAccess() {
  return typeof window.showDirectoryPicker === "function";
}

async function walkDirectoryHandle(dirHandle, relPrefix, outFiles) {
  for await (const [name, handle] of dirHandle.entries()) {
    if (name.startsWith(".") || name === TRASH_FOLDER) continue;
    const rel = relPrefix ? `${relPrefix}/${name}` : name;
    if (handle.kind === "directory") {
      await walkDirectoryHandle(handle, rel, outFiles);
    } else if (handle.kind === "file" && SUPPORTED_RE.test(name)) {
      outFiles.push({ name, relPath: rel, dirRel: relPrefix, fileHandle: handle, parentHandle: dirHandle });
    }
  }
}

export async function pickAndScanLocalFolder(onProgress, cancelCheck) {
  if (!supportsFileSystemAccess()) {
    throw new Error("Tu navegador no permite edición directa de carpetas. Usa Chrome/Edge o el selector de lectura.");
  }
  const rootHandle = await window.showDirectoryPicker({ mode: "readwrite" });
  const entries = [];
  await walkDirectoryHandle(rootHandle, "", entries);
  const photos = [];
  const total = entries.length;

  for (let i = 0; i < total; i++) {
    if (cancelCheck && cancelCheck()) break;
    const entry = entries[i];
    try {
      const file = await entry.fileHandle.getFile();
      const metrics = await analyzeImageBlob(file);
      photos.push({
        id: i + 1,
        filename: entry.name,
        relPath: entry.relPath,
        dirRel: entry.dirRel,
        sizeBytes: file.size,
        lastModified: file.lastModified,
        file,
        fileHandle: entry.fileHandle,
        parentHandle: entry.parentHandle,
        objectUrl: URL.createObjectURL(file),
        ...metrics,
        clipVec: null,
        aiCategory: "",
        aiTitle: "",
        aiDescription: "",
        aiTags: [],
        aiSlug: "",
        aiProvider: "",
      });
    } catch {
      // Skip unreadable files
    }
    if (onProgress) onProgress(i + 1, total, entry.name);
  }
  return { mode: "fsa", folderName: rootHandle.name, rootHandle, photos };
}

export async function scanFallbackFileList(fileList, onProgress, cancelCheck) {
  const files = Array.from(fileList || []).filter((f) => SUPPORTED_RE.test(f.name));
  const photos = [];
  const total = files.length;
  let folderName = "Carpeta local";
  if (files[0] && files[0].webkitRelativePath) {
    folderName = files[0].webkitRelativePath.split("/")[0] || folderName;
  }

  for (let i = 0; i < total; i++) {
    if (cancelCheck && cancelCheck()) break;
    const file = files[i];
    const fullRel = file.webkitRelativePath || file.name;
    const parts = fullRel.split("/");
    parts.shift(); // remove top root folder name
    const relPath = parts.join("/") || file.name;
    const dirRel = parts.length > 1 ? parts.slice(0, -1).join("/") : "";
    try {
      const metrics = await analyzeImageBlob(file);
      photos.push({
        id: i + 1,
        filename: file.name,
        relPath,
        dirRel,
        sizeBytes: file.size,
        lastModified: file.lastModified,
        file,
        fileHandle: null,
        parentHandle: null,
        objectUrl: URL.createObjectURL(file),
        ...metrics,
        clipVec: null,
        aiCategory: "",
        aiTitle: "",
        aiDescription: "",
        aiTags: [],
        aiSlug: "",
        aiProvider: "",
      });
    } catch {
      // Skip unreadable image
    }
    if (onProgress) onProgress(i + 1, total, file.name);
  }
  return { mode: "input", folderName, rootHandle: null, photos };
}

async function ensureDirHandle(rootHandle, relDir) {
  const parts = String(relDir || "").split("/").filter(Boolean);
  let cur = rootHandle;
  for (const part of parts) {
    cur = await cur.getDirectoryHandle(part, { create: true });
  }
  return cur;
}

async function getExistingDirHandle(rootHandle, relDir) {
  const parts = String(relDir || "").split("/").filter(Boolean);
  let cur = rootHandle;
  for (const part of parts) {
    cur = await cur.getDirectoryHandle(part, { create: false });
  }
  return cur;
}

export async function moveDiskPhoto(rootHandle, photo, destDirRel, newName) {
  const destDirHandle = await ensureDirHandle(rootHandle, destDirRel);
  const oldName = photo.filename;
  const oldParent = photo.parentHandle || (await getExistingDirHandle(rootHandle, photo.dirRel));

  // Prefer native FileSystemFileHandle.move when available (Chromium)
  if (typeof photo.fileHandle.move === "function") {
    await photo.fileHandle.move(destDirHandle, newName);
  } else {
    const file = await photo.fileHandle.getFile();
    const newHandle = await destDirHandle.getFileHandle(newName, { create: true });
    const writable = await newHandle.createWritable();
    await writable.write(await file.arrayBuffer());
    await writable.close();
    await oldParent.removeEntry(oldName);
    photo.fileHandle = newHandle;
  }

  photo.parentHandle = destDirHandle;
  photo.dirRel = destDirRel;
  photo.filename = newName;
  photo.relPath = destDirRel ? `${destDirRel}/${newName}` : newName;
  photo.file = await photo.fileHandle.getFile();
  return photo.relPath;
}

export async function movePhotoToSafeTrash(rootHandle, photo) {
  const trashName = `${photo.id}_${photo.filename}`;
  return moveDiskPhoto(rootHandle, photo, TRASH_FOLDER, trashName);
}

// ---------- Procedural Built-In Demo Gallery ----------

function drawSceneCanvas(scene, variant = "normal") {
  const w = 640;
  const h = 480;
  const canvas = document.createElement("canvas");
  canvas.width = w;
  canvas.height = h;
  const ctx = canvas.getContext("2d");

  const scenes = {
    beach: () => {
      const sky = ctx.createLinearGradient(0, 0, 0, 290);
      sky.addColorStop(0, "#fb7185");
      sky.addColorStop(0.5, "#fdba74");
      sky.addColorStop(1, "#fef08a");
      ctx.fillStyle = sky;
      ctx.fillRect(0, 0, w, 290);
      ctx.fillStyle = "#fff7ed";
      ctx.beginPath(); ctx.arc(320, 210, 56, 0, Math.PI * 2); ctx.fill();
      ctx.fillStyle = "#0284c7"; ctx.fillRect(0, 270, w, 110);
      ctx.fillStyle = "#eab308"; ctx.fillRect(0, 365, w, 115);
      ctx.fillStyle = "rgba(255,255,255,0.45)";
      ctx.fillRect(265, 290, 110, 12); ctx.fillRect(285, 315, 70, 8);
    },
    mountain: () => {
      const sky = ctx.createLinearGradient(0, 0, 0, 320);
      sky.addColorStop(0, "#1d4ed8"); sky.addColorStop(1, "#93c5fd");
      ctx.fillStyle = sky; ctx.fillRect(0, 0, w, h);
      ctx.fillStyle = "#334155";
      ctx.beginPath(); ctx.moveTo(0, 420); ctx.lineTo(180, 130); ctx.lineTo(360, 420); ctx.fill();
      ctx.fillStyle = "#475569";
      ctx.beginPath(); ctx.moveTo(220, 420); ctx.lineTo(440, 100); ctx.lineTo(640, 420); ctx.fill();
      ctx.fillStyle = "#f8fafc";
      ctx.beginPath(); ctx.moveTo(180, 130); ctx.lineTo(135, 205); ctx.lineTo(225, 205); ctx.fill();
      ctx.beginPath(); ctx.moveTo(440, 100); ctx.lineTo(385, 190); ctx.lineTo(495, 190); ctx.fill();
      ctx.fillStyle = "#166534"; ctx.fillRect(0, 395, w, 85);
    },
    dog: () => {
      ctx.fillStyle = "#86efac"; ctx.fillRect(0, 0, w, h);
      ctx.fillStyle = "#22c55e"; ctx.fillRect(0, 290, w, 190);
      ctx.fillStyle = "#92400e";
      ctx.beginPath(); ctx.ellipse(320, 285, 110, 75, 0, 0, Math.PI * 2); ctx.fill();
      ctx.fillStyle = "#b45309";
      ctx.beginPath(); ctx.arc(320, 185, 76, 0, Math.PI * 2); ctx.fill();
      ctx.fillStyle = "#78350f";
      ctx.beginPath(); ctx.ellipse(245, 185, 24, 52, 0.2, 0, Math.PI * 2); ctx.fill();
      ctx.beginPath(); ctx.ellipse(395, 185, 24, 52, -0.2, 0, Math.PI * 2); ctx.fill();
      ctx.fillStyle = "#111827";
      ctx.beginPath(); ctx.arc(294, 175, 9, 0, Math.PI * 2); ctx.arc(346, 175, 9, 0, Math.PI * 2); ctx.fill();
      ctx.beginPath(); ctx.ellipse(320, 208, 16, 11, 0, 0, Math.PI * 2); ctx.fill();
      ctx.fillStyle = "#f43f5e"; ctx.fillRect(310, 224, 20, 22);
    },
    cat: () => {
      ctx.fillStyle = "#fef3c7"; ctx.fillRect(0, 0, w, h);
      ctx.fillStyle = "#f59e0b";
      ctx.beginPath(); ctx.moveTo(235, 160); ctx.lineTo(255, 85); ctx.lineTo(300, 145); ctx.fill();
      ctx.beginPath(); ctx.moveTo(405, 160); ctx.lineTo(385, 85); ctx.lineTo(340, 145); ctx.fill();
      ctx.beginPath(); ctx.arc(320, 215, 92, 0, Math.PI * 2); ctx.fill();
      ctx.fillStyle = "#10b981";
      ctx.beginPath(); ctx.ellipse(285, 205, 14, 18, 0, 0, Math.PI * 2); ctx.ellipse(355, 205, 14, 18, 0, 0, Math.PI * 2); ctx.fill();
      ctx.fillStyle = "#111827";
      ctx.fillRect(282, 192, 6, 26); ctx.fillRect(352, 192, 6, 26);
      ctx.strokeStyle = "#451a03"; ctx.lineWidth = 3;
      ctx.beginPath(); ctx.moveTo(260, 240); ctx.lineTo(185, 225); ctx.moveTo(260, 250); ctx.lineTo(185, 255);
      ctx.moveTo(380, 240); ctx.lineTo(455, 225); ctx.moveTo(380, 250); ctx.lineTo(455, 255); ctx.stroke();
    },
    pizza: () => {
      ctx.fillStyle = "#7c2d12"; ctx.fillRect(0, 0, w, h);
      ctx.fillStyle = "#f59e0b";
      ctx.beginPath(); ctx.arc(320, 240, 165, 0, Math.PI * 2); ctx.fill();
      ctx.fillStyle = "#dc2626";
      ctx.beginPath(); ctx.arc(320, 240, 140, 0, Math.PI * 2); ctx.fill();
      ctx.fillStyle = "#fef08a";
      ctx.beginPath(); ctx.arc(320, 240, 128, 0, Math.PI * 2); ctx.fill();
      ctx.fillStyle = "#b91c1c";
      [[270,190],[360,180],[310,255],[255,280],[380,275],[320,165]].forEach(([x,y]) => {
        ctx.beginPath(); ctx.arc(x, y, 20, 0, Math.PI * 2); ctx.fill();
      });
    },
    coffee: () => {
      ctx.fillStyle = "#451a03"; ctx.fillRect(0, 0, w, h);
      ctx.fillStyle = "#e5e7eb";
      ctx.beginPath(); ctx.ellipse(320, 325, 145, 36, 0, 0, Math.PI * 2); ctx.fill();
      ctx.fillStyle = "#f9fafb"; ctx.fillRect(235, 180, 170, 145);
      ctx.beginPath(); ctx.ellipse(320, 180, 85, 22, 0, 0, Math.PI * 2); ctx.fill();
      ctx.fillStyle = "#78350f";
      ctx.beginPath(); ctx.ellipse(320, 180, 74, 16, 0, 0, Math.PI * 2); ctx.fill();
      ctx.strokeStyle = "#f9fafb"; ctx.lineWidth = 14;
      ctx.beginPath(); ctx.arc(415, 250, 34, -1.2, 1.2); ctx.stroke();
    },
    invoice: () => {
      ctx.fillStyle = "#e2e8f0"; ctx.fillRect(0, 0, w, h);
      ctx.fillStyle = "#ffffff"; ctx.fillRect(120, 36, 400, 408);
      ctx.fillStyle = "#1e293b"; ctx.font = "bold 28px sans-serif";
      ctx.fillText("FACTURA #2026-014", 155, 92);
      ctx.fillStyle = "#64748b"; ctx.font = "16px sans-serif";
      ctx.fillText("Fecha: 2026-10-12", 155, 128);
      ctx.fillText("Concepto: Hosting y servicios", 155, 180);
      ctx.fillText("Subtotal: 42,00 EUR", 155, 228);
      ctx.fillText("IVA (21%): 8,82 EUR", 155, 260);
      ctx.fillStyle = "#0f172a"; ctx.font = "bold 24px sans-serif";
      ctx.fillText("TOTAL: 50,82 EUR", 155, 330);
      ctx.fillStyle = "#94a3b8";
      ctx.fillRect(155, 145, 330, 3); ctx.fillRect(155, 290, 330, 3);
    },
    receipt: () => {
      ctx.fillStyle = "#cbd5e1"; ctx.fillRect(0, 0, w, h);
      ctx.fillStyle = "#f8fafc"; ctx.fillRect(195, 28, 250, 424);
      ctx.fillStyle = "#111827"; ctx.font = "bold 20px monospace";
      ctx.fillText("TICKET COMPRA", 230, 82);
      ctx.font = "15px monospace";
      ctx.fillText("Cafe....... 2.40", 220, 145);
      ctx.fillText("Pan........ 1.20", 220, 178);
      ctx.fillText("Fruta...... 6.80", 220, 211);
      ctx.fillText("TOTAL..... 10.40", 220, 275);
      ctx.fillStyle = "#334155";
      for (let i = 0; i < 18; i++) ctx.fillRect(225 + i * 10, 340, i % 3 === 0 ? 5 : 2, 62);
    },
    city: () => {
      ctx.fillStyle = "#0f172a"; ctx.fillRect(0, 0, w, h);
      ctx.fillStyle = "#fef08a";
      ctx.beginPath(); ctx.arc(520, 85, 34, 0, Math.PI * 2); ctx.fill();
      const blds = [[30,200,90,280],[135,140,110,340],[260,185,95,295],[370,110,120,370],[505,195,105,285]];
      blds.forEach(([x,y,bw,bh]) => {
        ctx.fillStyle = "#1e293b"; ctx.fillRect(x, y, bw, bh);
        ctx.fillStyle = "#facc15";
        for (let wy = y + 18; wy < h - 30; wy += 32) {
          for (let wx = x + 14; wx < x + bw - 18; wx += 24) {
            if ((wx + wy) % 3 !== 0) ctx.fillRect(wx, wy, 10, 14);
          }
        }
      });
    },
    car: () => {
      ctx.fillStyle = "#bae6fd"; ctx.fillRect(0, 0, w, 300);
      ctx.fillStyle = "#475569"; ctx.fillRect(0, 300, w, 180);
      ctx.fillStyle = "#dc2626";
      ctx.fillRect(110, 250, 420, 88);
      ctx.beginPath(); ctx.moveTo(190, 250); ctx.lineTo(255, 175); ctx.lineTo(410, 175); ctx.lineTo(465, 250); ctx.fill();
      ctx.fillStyle = "#e0f2fe";
      ctx.beginPath(); ctx.moveTo(212, 244); ctx.lineTo(264, 188); ctx.lineTo(395, 188); ctx.lineTo(442, 244); ctx.fill();
      ctx.fillStyle = "#111827";
      ctx.beginPath(); ctx.arc(205, 342, 46, 0, Math.PI * 2); ctx.arc(435, 342, 46, 0, Math.PI * 2); ctx.fill();
      ctx.fillStyle = "#cbd5e1";
      ctx.beginPath(); ctx.arc(205, 342, 20, 0, Math.PI * 2); ctx.arc(435, 342, 20, 0, Math.PI * 2); ctx.fill();
    },
    cake: () => {
      ctx.fillStyle = "#3b0764"; ctx.fillRect(0, 0, w, h);
      ctx.fillStyle = "#fbcfe8"; ctx.fillRect(180, 240, 280, 140);
      ctx.fillStyle = "#f472b6"; ctx.fillRect(180, 232, 280, 32);
      ctx.fillStyle = "#ffffff"; ctx.fillRect(260, 170, 16, 65); ctx.fillRect(312, 160, 16, 75); ctx.fillRect(364, 170, 16, 65);
      ctx.fillStyle = "#fde047";
      [268, 320, 372].forEach((cx, i) => {
        ctx.beginPath(); ctx.ellipse(cx, i === 1 ? 142 : 152, 9, 18, 0, 0, Math.PI * 2); ctx.fill();
      });
    },
    forest: () => {
      ctx.fillStyle = "#bbf7d0"; ctx.fillRect(0, 0, w, h);
      ctx.fillStyle = "#15803d"; ctx.fillRect(0, 360, w, 120);
      [[100,150],[220,120],[340,145],[460,115],[560,165]].forEach(([x,y]) => {
        ctx.fillStyle = "#713f12"; ctx.fillRect(x - 14, y + 120, 28, 120);
        ctx.fillStyle = "#166534";
        ctx.beginPath(); ctx.moveTo(x, y); ctx.lineTo(x - 75, y + 150); ctx.lineTo(x + 75, y + 150); ctx.fill();
      });
    },
  };

  (scenes[scene] || scenes.beach)();

  if (variant === "bright") {
    ctx.fillStyle = "rgba(255,255,255,0.12)";
    ctx.fillRect(0, 0, w, h);
  } else if (variant === "warm") {
    ctx.fillStyle = "rgba(251,146,60,0.14)";
    ctx.fillRect(0, 0, w, h);
  }

  return canvas;
}

function canvasToBlob(canvas, quality = 0.88) {
  return new Promise((resolve) => canvas.toBlob(resolve, "image/jpeg", quality));
}

export async function generateDemoGallery() {
  const specs = [
    { name: "IMG_4021_atardecer_playa.jpg", scene: "beach", variant: "normal", cat: "Viajes y Paisajes", title: "Atardecer en la playa", desc: "Sol poniéndose sobre el mar con tonos naranjas y arena dorada.", tags: ["playa", "atardecer", "mar", "verano"], slug: "atardecer-en-la-playa", date: "2026-07-18" },
    { name: "IMG_4021_copia_exacta.jpg", scene: "beach", variant: "normal", dupOf: 0, cat: "Viajes y Paisajes", title: "Atardecer en la playa", desc: "Sol poniéndose sobre el mar con tonos naranjas y arena dorada.", tags: ["playa", "atardecer", "mar", "verano"], slug: "atardecer-en-la-playa", date: "2026-07-18" },
    { name: "IMG_4022_atardecer_editada.jpg", scene: "beach", variant: "bright", cat: "Viajes y Paisajes", title: "Atardecer en la playa (brillo)", desc: "Versión ligeramente más luminosa del mismo atardecer en la costa.", tags: ["playa", "atardecer", "mar"], slug: "atardecer-playa-brillo", date: "2026-07-18" },
    { name: "DSC_1102_montana.jpg", scene: "mountain", variant: "normal", cat: "Viajes y Paisajes", title: "Picos nevados de montaña", desc: "Cordillera alpina con cumbres nevadas bajo cielo azul despejado.", tags: ["montaña", "nieve", "paisaje", "naturaleza"], slug: "picos-nevados-montana", date: "2026-01-22" },
    { name: "PXL_8820_perro_parque.jpg", scene: "dog", variant: "normal", cat: "Mascotas y Animales", title: "Perro marrón en el parque", desc: "Perro simpático sentado sobre el césped verde.", tags: ["perro", "mascota", "parque", "animal"], slug: "perro-marron-parque", date: "2026-05-10" },
    { name: "PXL_8821_perro_cercano.jpg", scene: "dog", variant: "warm", cat: "Mascotas y Animales", title: "Perro en la hierba (toma cálida)", desc: "Toma muy parecida del mismo perro con tono cálido.", tags: ["perro", "mascota", "animal"], slug: "perro-toma-calida", date: "2026-05-10" },
    { name: "IMG_9012_gato_naranja.jpg", scene: "cat", variant: "normal", cat: "Mascotas y Animales", title: "Retrato de gato naranja", desc: "Gato de pelo naranja con ojos verdes mirando de frente.", tags: ["gato", "mascota", "felino", "animal"], slug: "gato-naranja-retrato", date: "2026-06-03" },
    { name: "IMG_9012_whatsapp_dup.jpg", scene: "cat", variant: "normal", dupOf: 6, cat: "Mascotas y Animales", title: "Retrato de gato naranja", desc: "Gato de pelo naranja con ojos verdes mirando de frente.", tags: ["gato", "mascota", "felino", "animal"], slug: "gato-naranja-retrato", date: "2026-06-03" },
    { name: "cena_pizza_viernes.jpg", scene: "pizza", variant: "normal", cat: "Comida y Bebida", title: "Pizza artesanal recién hecha", desc: "Pizza redonda con queso, tomate y rodajas de pepperoni.", tags: ["pizza", "comida", "cena"], slug: "pizza-artesanal-cena", date: "2026-09-14" },
    { name: "desayuno_cafe.jpg", scene: "coffee", variant: "normal", cat: "Comida y Bebida", title: "Taza de café en mesa", desc: "Café caliente en taza blanca sobre plato y superficie de madera.", tags: ["cafe", "desayuno", "bebida"], slug: "taza-cafe-mesa", date: "2026-09-15" },
    { name: "factura_hosting_2026.jpg", scene: "invoice", variant: "normal", cat: "Documentos y Texto", title: "Factura de hosting 2026", desc: "Documento impreso con factura #2026-014 por importe de 50,82 EUR.", tags: ["factura", "documento", "texto", "recibo"], slug: "factura-hosting-2026", date: "2026-10-12" },
    { name: "ticket_supermercado.jpg", scene: "receipt", variant: "normal", cat: "Documentos y Texto", title: "Ticket de compra con código", desc: "Recibo de supermercado con café, pan y fruta por 10,40.", tags: ["ticket", "recibo", "compra", "documento"], slug: "ticket-compra-supermercado", date: "2026-11-02" },
    { name: "ciudad_nocturna.jpg", scene: "city", variant: "normal", cat: "Arquitectura y Ciudad", title: "Edificios iluminados de noche", desc: "Horizonte urbano nocturno con ventanas iluminadas y luna llena.", tags: ["ciudad", "noche", "edificios", "arquitectura"], slug: "ciudad-nocturna-edificios", date: "2026-08-19" },
    { name: "coche_rojo_calle.jpg", scene: "car", variant: "normal", cat: "Vehículos", title: "Coche rojo aparcado", desc: "Automóvil rojo de perfil sobre carretera asfaltada.", tags: ["coche", "rojo", "vehiculo", "auto"], slug: "coche-rojo-carretera", date: "2026-04-27" },
    { name: "cumpleanos_tarta.jpg", scene: "cake", variant: "normal", cat: "Eventos y Celebraciones", title: "Tarta de cumpleaños con velas", desc: "Pastel rosa con tres velas encendidas en ambiente de fiesta.", tags: ["cumpleanos", "tarta", "fiesta", "celebracion"], slug: "tarta-cumpleanos-velas", date: "2026-03-08" },
    { name: "bosque_verde_pinos.jpg", scene: "forest", variant: "normal", cat: "Naturaleza y Plantas", title: "Bosque de pinos verdes", desc: "Conjunto de árboles altos y pradera verde bajo luz diurna.", tags: ["bosque", "arboles", "naturaleza", "verde"], slug: "bosque-pinos-verdes", date: "2026-02-14" },
  ];

  const blobCache = [];
  const photos = [];
  for (let i = 0; i < specs.length; i++) {
    const sp = specs[i];
    let blob;
    if (sp.dupOf !== undefined && blobCache[sp.dupOf]) {
      blob = blobCache[sp.dupOf];
    } else {
      const canvas = drawSceneCanvas(sp.scene, sp.variant);
      blob = await canvasToBlob(canvas, 0.88);
    }
    blobCache.push(blob);
    const file = new File([blob], sp.name, { type: "image/jpeg", lastModified: new Date(sp.date).getTime() });
    const metrics = await analyzeImageBlob(file);
    photos.push({
      id: i + 1,
      filename: sp.name,
      relPath: sp.name,
      dirRel: "",
      sizeBytes: file.size,
      lastModified: file.lastModified,
      file,
      fileHandle: null,
      parentHandle: null,
      objectUrl: URL.createObjectURL(file),
      ...metrics,
      clipVec: null,
      aiCategory: sp.cat,
      aiTitle: sp.title,
      aiDescription: sp.desc,
      aiTags: sp.tags,
      aiSlug: sp.slug,
      aiProvider: "demo-sintetica",
    });
  }
  return { mode: "demo", folderName: "Galería de prueba (16 fotos)", rootHandle: null, photos };
}
