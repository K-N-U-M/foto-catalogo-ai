# FotoCatálogo IA

> **Pruébala ahora sin instalar nada (GitHub Pages):** https://k-n-u-m.github.io/foto-catalogo-ai/
>
> La edición web (`docs/`) se ejecuta 100% en tu navegador (incluye galería de prueba instantánea, acceso a carpetas reales en Chrome/Edge, ambas arquitecturas A/B con WebGPU/WASM y llamadas directas a Gemini, OpenRouter y Groq).
>
> **Diferencias respecto a la edición local de Windows:** la versión web no envía borrados a la papelera del sistema (mueve a `.papelera_fotocatalogo`), no soporta Cloudflare Workers AI por bloqueo CORS del navegador y almacena las claves únicamente en `localStorage`. Para miles de fotos, papelera real, cifrado en disco y soporte completo de DirectML/Cloudflare, usa el instalador local de Windows descrito abajo.

Aplicación web local para **Windows** (compatible con Linux/macOS) diseñada para analizar, catalogar, deduplicar, buscar por contenido y reorganizar miles de fotografías en disco utilizando **IA gratuita**.

Incluye **dos arquitecturas seleccionables y comparables** en tu propio hardware:

| Característica | Arquitectura A — Ultraligera | Arquitectura B — Híbrida (ONNX CLIP) |
|---|---|---|
| Huellas de duplicados | SHA-256 + dHash + pHash | SHA-256 + dHash + pHash |
| Similitud visual | Histograma de color + gradiente + tags | Embeddings CLIP 512d (DirectML GPU o CPU i7) |
| Búsqueda por contenido sin API | Solo texto/nombre/etiquetas previas | Sí (búsqueda semántica texto→imagen en local) |
| Categorización offline sin API | No | Sí (clasificación zero-shot local) |
| Etiquetado detallado en español | Multi-API gratuita (Gemini, OpenRouter, Groq, Cloudflare, Ollama) | Multi-API gratuita + respaldo local |
| Consumo de disco / RAM | Mínimo | Moderado (~350–600 MB al descargar modelo CLIP la primera vez) |

---

## Instalación rápida en Windows

1. Instala **Python 3.11 o 3.12** marcando **"Add python.exe to PATH"**.
2. Ejecuta **`instalar_windows.bat`** y elige una opción:
   - **`[1]` Ultraligera**: solo APIs gratuitas + detección rápida de duplicados y similitud ligera.
   - **`[2]` Ambas (CPU i7)**: añade el motor local ONNX CLIP ejecutado en procesador.
   - **`[3]` Ambas (GPU DirectML)**: añade soporte de aceleración DirectML para gráficas AMD/Intel/NVIDIA en Windows sin instalar CUDA.
3. Ejecuta **`iniciar_windows.bat`**: abrirá automáticamente la interfaz en tu navegador (`http://127.0.0.1:8765`).

> Si quieres probar primero sin gráfica o DirectML te da problemas de drivers, elige la opción **`[2]`**.

---

## Proveedores gratuitos de IA recomendados

Configura y prueba tus claves desde la pestaña **Configuración y APIs** (se guardan cifradas en local con Fernet en `data/`):

1. **Google AI Studio (`gemini`)** — Recomendada #1. Excelente calidad en español con cuota gratuita por proyecto. Clave en https://aistudio.google.com/apikey
2. **OpenRouter (`openrouter`)** — Comodín multi-modelo con filtro de modelos `:free` de visión. Clave en https://openrouter.ai/keys
3. **GroqCloud (`groq`)** — Muy rápida para tandas cortas; útil como respaldo secundario. Clave en https://console.groq.com/keys
4. **Cloudflare Workers AI (`cloudflare`)** — Cuota diaria renovable; requiere Account ID + API Token. https://dash.cloudflare.com/
5. **Ollama Local (`ollama`)** — 100% offline, sin cuotas ni límites si instalas https://ollama.com/download (ej. `gemma3:4b`, `qwen2.5vl:3b`, `llava`).

El orquestador aplica **compresión previa** (512/768/1024 px), **límite de peticiones por minuto**, **reutilización para fotos duplicadas** y **salto automático al siguiente proveedor** si uno alcanza HTTP 429 (cuota agotada).

---

## Seguridad en disco

- **Borrado seguro**: envía siempre los archivos a la **Papelera de reciclaje** de Windows mediante `send2trash`.
- **Validación de nombres Windows**: limpia caracteres prohibidos, nombres reservados (`CON`, `PRN`, `AUX`, `NUL`, `COM1`–`COM9`, `LPT1`–`LPT9`) y resuelve colisiones (`_1`, `_2`, ...).
- **Vista previa obligatoria**: renombrado masivo, movimiento y propuesta de subcarpetas por IA muestran el diff exacto antes de tocar el disco.
- **Historial y deshacer**: cada lote queda registrado en SQLite y puede deshacerse en un clic (restaurando rutas, actualizando el índice y limpiando carpetas creadas vacías).

---

## Estructura del proyecto

- `backend/config.py`: ajustes, rutas y cifrado local de API keys.
- `backend/core/`: detección de hardware, hashing (SHA-256/dHash/pHash/vector de color), escáner incremental y operaciones seguras en disco.
- `backend/db/`: repositorio SQLite WAL + índice de texto completo FTS5.
- `backend/providers/`: clientes HTTP para las 5 APIs recomendadas + orquestador con failover.
- `backend/engines/`: Arquitectura A (`lightweight`), Arquitectura B (`hybrid`) y comparador (`benchmark`).
- `backend/jobs/`: gestor de tareas en segundo plano con pausa, reanudación y cancelación.
- `backend/api/`: endpoints FastAPI.
- `frontend/`: interfaz web modular SPA sin paso de compilación.
