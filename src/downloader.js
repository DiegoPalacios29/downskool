// downskool - procesa una cola de descargas.
// Para cada elemento: encuentra la fuente del video (pidiéndole a la pestaña de
// Skool que lea la lección), elige la calidad, baja los fragmentos HLS en
// paralelo y entrega el archivo en el formato pedido (MP4, M4A, MP3 o WAV).
// Junto al video se guardan, si se pidió, el texto de la lección (.md), sus
// archivos adjuntos y las imágenes del texto; cada lección puede ir en su carpeta.
// Lo que el navegador no puede bajar (YouTube) se junta en comandos de yt-dlp.
// Se bajan varias lecciones a la vez, y la cola se puede pausar o cancelar.
// Si se pidió, lo que ya está descargado no se vuelve a bajar.

const $ = (id) => document.getElementById(id);
const status = (t) => {
  touch();
  return ($("status").textContent = t);
};
const CONCURRENCY = 6; // fragmentos de un mismo video que se bajan a la vez
const WRITE_CHUNK = 4 * 1048576; // tamaño mínimo de cada escritura a disco
const FORMAT_LABEL = { mp4: "MP4", m4a: "M4A", mp3: "MP3", wav: "WAV" };
const AUDIO_ONLY = new Set(["m4a", "mp3", "wav"]);
const MARKDOWN = "text/markdown;charset=utf-8";

let converterModule = null;
const loadConverter = () => (converterModule ||= import("./convert.mjs"));

// `title`: es el título de una página (acaba en "- Skool"); una comunidad puede llamarse así.
// Nombres que Windows reserva para dispositivos (CON, NUL, COM1...).
const RESERVED_NAME = /^(con|prn|aux|nul|com\d|lpt\d)(\.|$)/i;

function safeName(name, title = true) {
  const clean = cleanName(name, title);
  return RESERVED_NAME.test(clean) ? `_${clean}` : clean;
}

function cleanName(name, title) {
  return String(name || "video")
    // Caracteres invisibles o que cambian el sentido del texto.
    // (El "unidor" U+200D se conserva: forma parte de los emojis compuestos.)
    .replace(/[\u007f-\u009f\u200b\u200e\u200f\u202a-\u202e\u2060-\u2069\ufeff]/g, "")
    .replace(title ? /\s*[|·-]\s*Skool\s*$/i : /^$/, "")
    .replace(/[\\/:*?"<>|\u0000-\u001f~%]+/g, " ")
    // Sin "$" ni "`": yt-dlp sustituye "$NOMBRE" por variables del sistema y una
    // terminal sustituye "$(...)" y "`...`". Así el nombre es el mismo lo guarde
    // downskool o yt-dlp, y es seguro en la línea que se copia y pega.
    .replace(/[$`]+/g, "")
    .replace(/\s+/g, " ")
    .replace(/^[.\s]+/, "")
    .slice(0, 100)
    .replace(/[.\s]+$/, "") || "video"; // tras acortar: una carpeta no puede acabar en punto o espacio
}

const mb = (bytes) => `${(bytes / 1048576).toFixed(1)} MB`;
const pad2 = (n) => String(n).padStart(2, "0");

// Ruta relativa (sin extensión) de una lección: Curso/01 - Módulo/01 - Lección.
// Si el título ya empieza con su número ("04 — Demo"), no se repite.
// Con `lessonFolders`, cada lección va en su propia carpeta, con su video, su
// texto y sus adjuntos: Curso/01 - Módulo/01 - Lección/01 - Lección.mp4.
// Un video suelto (modo lección) no lleva carpeta.
let lessonFolders = false; // se fija al leer el trabajo

function lessonPath(item, folder) {
  const sectionDir = item.section ? `${pad2(item.sectionNumber || 1)} - ${safeName(item.section)}/` : "";
  const number = item.section ? item.numberInSection : item.number;
  const ownNumber = /^\d{1,3}\s*[-—–.:)]/.test((item.title || "").trim());
  const name = (number && !ownNumber ? `${pad2(number)} - ` : "") + safeName(item.title);
  return folder + sectionDir + (lessonFolders && item.kind !== "url" ? `${name}/` : "") + name;
}

// ---------- pausa y cancelación ----------

const control = {
  aborter: new AbortController(), // corta las peticiones de red al cancelar
  waiting: null,                  // promesa pendiente mientras la cola está en pausa
  resume: null,
};
const activeDownloads = new Set(); // ids de chrome.downloads en curso
let finishing = false; // escribiendo el índice al final: no cortar por cancelación

const cancelled = () => control.aborter.signal.aborted;

function cancelError() {
  const err = new Error("cancelado");
  err.cancelled = true;
  return err;
}

// Punto de control: espera mientras la cola esté en pausa y corta si se canceló.
async function checkpoint() {
  while (control.waiting && !cancelled()) await control.waiting;
  if (cancelled() && !finishing) throw cancelError();
}

function setPaused(on) {
  if (on === !!control.waiting || cancelled()) return;
  if (on) {
    control.waiting = new Promise((resolve) => (control.resume = resolve));
  } else {
    const { resume } = control;
    control.waiting = control.resume = null;
    resume();
  }
  for (const id of activeDownloads) {
    (on ? chrome.downloads.pause(id) : chrome.downloads.resume(id)).catch(() => {});
  }
}

function cancelAll() {
  if (cancelled()) return;
  control.aborter.abort();
  if (control.resume) control.resume(); // soltar lo que esperaba en pausa
  control.waiting = control.resume = null;
  for (const id of activeDownloads) chrome.downloads.cancel(id).catch(() => {});
}

// ---------- red ----------

/**
 * Las direcciones que vienen de un curso o de un servicio de video solo se piden si
 * son https y de un servidor público: nada de la red local, del propio equipo ni
 * direcciones numéricas.
 */
function publicHost(host) {
  const name = String(host || "").toLowerCase().replace(/\.$/, "");
  if (!name.includes(".") || /^[\d.]+$/.test(name) || name.includes(":") || name.startsWith("[")) return false;
  return !/(^|\.)(localhost|local|internal|intranet|lan|home|corp|test|invalid|example|home\.arpa)$/.test(name);
}

function webUrl(url) {
  let parsed;
  try {
    parsed = new URL(String(url));
  } catch {
    throw new Error("dirección no válida");
  }
  if (parsed.protocol !== "https:" || !publicHost(parsed.hostname)) throw new Error(`dirección no admitida (${parsed.hostname || parsed.protocol})`);
  return parsed.href;
}

// ---------- tiempos máximos ----------
// Ninguna espera es infinita: una pestaña en reposo o una conexión colgada no pueden
// dejar la cola parada. (Las pruebas de extremo a extremo los acortan con DOWNSKOOL_TIMING.)
const TIMING = {
  ask: 60000,     // respuesta de la pestaña de Skool
  ping: 5000,     // respuesta a "¿sigues ahí?"
  reload: 45000,  // recarga de la pestaña de Skool
  fetch: 120000,  // una petición corta entera, o las cabeceras de una larga
  idle: 120000,   // sin recibir datos en una descarga larga
  stall: 180000,  // sin ningún avance: se avisa en la página
  awake: 240000,  // cada cuánto se renueva el "no dormirse" de la pestaña de Skool
  ...(self.DOWNSKOOL_TIMING || {}),
};

const after = (ms, value) => new Promise((resolve) => setTimeout(() => resolve(value), ms));

// Cede el paso al navegador en mitad de un trabajo largo, para que la página no se
// quede "sin responder". (No con un temporizador: en segundo plano el navegador los retrasa.)
const breathe = () => new Promise((resolve) => {
  const channel = new MessageChannel();
  channel.port1.onmessage = () => resolve();
  channel.port2.postMessage(0);
});

// Señal que corta una petición si se cancela la cola o si pasa `ms` sin terminar.
function limited(ms) {
  const timeout = new AbortController();
  const timer = setTimeout(() => timeout.abort(), ms);
  const signal = AbortSignal.any ? AbortSignal.any([control.aborter.signal, timeout.signal]) : control.aborter.signal;
  return { signal, expired: () => !!AbortSignal.any && timeout.signal.aborted, done: () => clearTimeout(timer) };
}

// Lee el siguiente trozo de una descarga; si pasan TIMING.idle sin datos, se da por cortada.
const IDLE = Symbol("sin datos");
async function readStep(reader, host) {
  let timer;
  const idle = new Promise((resolve) => {
    timer = setTimeout(() => resolve(IDLE), TIMING.idle);
  });
  try {
    const reading = reader.read();
    let step = await Promise.race([reading, idle]);
    // Si el equipo o la pestaña estuvieron suspendidos, al volver el reloj salta antes de
    // que se entreguen los datos que ya esperaban: un margen corto antes de darla por cortada.
    if (step === IDLE) step = await Promise.race([reading, after(Math.min(3000, TIMING.idle), IDLE)]);
    if (step === IDLE) throw new Error(`se cortó la descarga de ${host} (sin datos durante ${Math.round(TIMING.idle / 1000)} s)`);
    touch();
    return step;
  } finally {
    clearTimeout(timer);
  }
}

// Lee entero el cuerpo de una respuesta, vigilando que no deje de llegar.
async function readBody(res, host) {
  if (!res.body) return new Uint8Array(await res.arrayBuffer());
  const reader = res.body.getReader();
  const parts = [];
  let size = 0;
  try {
    for (;;) {
      const { done, value } = await readStep(reader, host);
      if (done) break;
      parts.push(value);
      size += value.byteLength;
    }
  } catch (err) {
    reader.cancel().catch(() => {}); // no dejar la conexión abierta
    throw err;
  }
  if (parts.length === 1) return parts[0];
  const all = new Uint8Array(size);
  let at = 0;
  for (const part of parts) {
    all.set(part, at);
    at += part.byteLength;
  }
  return all;
}

function fatalHttp(url, res) {
  // 403: casi siempre, no tienes acceso a esa lección (curso bloqueado). Un token
  // caducado suele dar 401/410, aunque Skool a veces también responde 403.
  const reason = res.status === 403
    ? "no tienes acceso a esta lección (si el curso está bloqueado, desbloquéalo en Skool), o el enlace caducó: vuelve a intentarlo"
    : "el enlace pudo caducar: vuelve a abrir el curso e inténtalo de nuevo";
  const err = new Error(`${new URL(url).hostname} rechazó la descarga (HTTP ${res.status}); ${reason}`);
  err.fatal = true;
  return err;
}

async function fetchWithRetry(url, { range, as = "bytes", init = {} } = {}, tries = 4) {
  const headers = { ...(init.headers || {}), ...(range ? { Range: `bytes=${range.start}-${range.end}` } : {}) };
  webUrl(url);
  for (let attempt = 1; ; attempt++) {
    await checkpoint();
    let limit = null;
    try {
      // (`credentials` va al final: nada de lo que se pase en `init` puede cambiarlo.)
      limit = limited(TIMING.fetch);
      const res = await fetch(url, { ...init, headers, signal: limit.signal, credentials: "omit" });
      // Con las cabeceras recibidas ese tiempo deja de contar: con una conexión lenta el
      // cuerpo puede tardar más, y solo se corta si deja de llegar (readBody).
      limit.done();
      if (res.url) webUrl(res.url); // también el destino de una redirección
      if ([401, 403, 410].includes(res.status)) throw fatalHttp(url, res);
      if (!res.ok) {
        if (res.body) res.body.cancel().catch(() => {});
        throw new Error(`HTTP ${res.status}`);
      }
      const bytes = await readBody(res, new URL(url).hostname);
      if (as === "text") return new TextDecoder().decode(bytes);
      if (as === "json") return JSON.parse(new TextDecoder().decode(bytes));
      return bytes;
    } catch (err) {
      if (cancelled()) throw cancelError();
      if (err.fatal) throw err;
      const why = limit && limit.expired() ? `sin respuesta en ${Math.round(TIMING.fetch / 1000)} s` : err.message;
      if (attempt >= tries) throw new Error(`no se pudo descargar ${new URL(url).hostname}: ${why}`);
      await new Promise((r) => setTimeout(r, 600 * attempt));
    } finally {
      if (limit) limit.done();
    }
  }
}

// Baja un archivo completo a memoria, con progreso (para convertirlo después).
// Abre una descarga larga: las cabeceras tienen que llegar en TIMING.fetch; después, la
// lectura se vigila trozo a trozo (readStep). Devuelve la respuesta.
// Si no llegan a tiempo se prueba una vez más; si tampoco, el error lleva `timeout`
// (no es lo mismo que un servidor que no deja leer: ese falla al momento).
async function fetchHead(url) {
  for (let attempt = 1; ; attempt++) {
    const limit = limited(TIMING.fetch);
    try {
      return await fetch(url, { credentials: "omit", signal: limit.signal });
    } catch (err) {
      if (!limit.expired() || cancelled()) throw err;
      if (attempt >= 2) {
        throw Object.assign(new Error(`${new URL(url).hostname} no respondió en ${Math.round(TIMING.fetch / 1000)} s; vuelve a intentarlo`), { timeout: true });
      }
    } finally {
      // Con las cabeceras ya recibidas, el tiempo máximo deja de contar (el cuerpo puede tardar lo que haga falta).
      limit.done();
    }
  }
}

async function fetchBlob(url, onProgress) {
  webUrl(url);
  await checkpoint();
  try {
    const res = await fetchHead(url);
    if ([401, 403, 410].includes(res.status)) throw fatalHttp(url, res);
    if (!res.ok) throw new Error(`no se pudo descargar ${new URL(url).hostname}: HTTP ${res.status}`);
    const total = Number(res.headers.get("content-length")) || 0;
    const reader = res.body.getReader();
    const parts = [];
    let got = 0;
    for (;;) {
      await checkpoint();
      let step;
      try {
        step = await readStep(reader, new URL(url).hostname);
      } catch (err) {
        reader.cancel().catch(() => {});
        throw err;
      }
      const { done, value } = step;
      if (done) break;
      parts.push(value);
      got += value.byteLength;
      onProgress(total ? got / total : 0, `${mb(got)}${total ? ` de ${mb(total)}` : ""}`);
    }
    return new Blob(parts);
  } catch (err) {
    throw cancelled() ? cancelError() : err;
  }
}

// ---------- resolver la fuente de un video ----------

// ¿Es un enlace de YouTube? Se mira el servidor de la dirección, no si el texto lo nombra.
const isYouTube = (link) => {
  try {
    const host = new URL(String(link || "")).hostname.toLowerCase();
    return ["youtube.com", "youtu.be", "youtube-nocookie.com"].some((site) => host === site || host.endsWith(`.${site}`));
  } catch {
    return false;
  }
};

async function fromLoom(link) {
  const id = (link.match(/loom\.com\/(?:share|embed)\/([a-f0-9]{16,})/i) || [])[1];
  if (!id) throw new Error("enlace de Loom no reconocido");
  for (const kind of ["transcoded-url", "raw-url"]) {
    try {
      const r = await fetchWithRetry(`https://www.loom.com/api/campaigns/sessions/${id}/${kind}`, {
        as: "json",
        init: { method: "POST", headers: { "Content-Type": "application/json" }, body: "{}" },
      }, 2);
      if (r && r.url) return { url: r.url, type: /\.m3u8/i.test(r.url) ? "hls" : "mp4" };
    } catch { /* probar la siguiente */ }
  }
  throw new Error("Loom no entregó el video (puede ser privado)");
}

async function fromVimeo(link, job) {
  const id = (link.match(/vimeo\.com\/(?:video\/)?(\d+)/) || [])[1];
  if (!id) throw new Error("enlace de Vimeo no reconocido");
  const hash = (link.match(/[?&]h=([a-z0-9]+)/i) || link.match(/vimeo\.com\/\d+\/([a-z0-9]+)/i) || [])[1];
  // La regla de background.js manda Referer de Skool: los videos restringidos al dominio lo exigen.
  const cfg = await fetchWithRetry(`https://player.vimeo.com/video/${id}/config${hash ? `?h=${hash}` : ""}`, { as: "json" }, 2);
  const files = (cfg.request && cfg.request.files) || {};
  const hls = files.hls && files.hls.cdns && (files.hls.cdns[files.hls.default_cdn] || Object.values(files.hls.cdns)[0]);
  const progressive = (files.progressive || []).filter((p) => p.url).sort((a, b) => b.height - a.height);
  const max = job.quality === "best" ? Infinity : Number(job.quality);
  const prog = progressive.find((p) => p.height <= max) || progressive[progressive.length - 1];

  // Para solo audio conviene HLS (el audio viene aparte y pesa poco).
  if (AUDIO_ONLY.has(job.format) && hls && hls.url) return { url: hls.url, type: "hls" };
  if (prog) return { url: prog.url, type: "mp4" };
  if (hls && hls.url) return { url: hls.url, type: "hls" };
  throw new Error("Vimeo no entregó el video (puede ser privado)");
}

async function fromWistia(link, job) {
  const id = DownskoolWistia.wistiaId(link);
  if (!id) throw new Error("enlace de Wistia no reconocido");
  const cfg = await fetchWithRetry(DownskoolWistia.WISTIA_JSON(id), { as: "json" }, 2);
  const asset = DownskoolWistia.pickWistiaAsset(cfg && cfg.media, {
    quality: job.quality, audioOnly: AUDIO_ONLY.has(job.format),
  });
  if (!asset) throw new Error("Wistia no entregó el video (puede ser privado)");
  return { url: asset.url, type: "mp4" };
}

async function fromLink(link, job) {
  if (isYouTube(link)) return { type: "external", url: link, why: "YouTube" };
  if (/loom\.com/i.test(link)) return fromLoom(link);
  if (/vimeo\.com/i.test(link)) return fromVimeo(link, job);
  if (/wistia\.(com|net)/i.test(link)) return fromWistia(link, job);
  throw new Error(`fuente no soportada en el navegador: ${new URL(link).hostname}`);
}

// Dirección del curso de una lección: la suya o la del mapa del curso. Con ella la
// pestaña de Skool puede pedir la lección aunque tenga abierta otra página.
function lessonCourseUrl(job, item) {
  const outline = job.outlines && job.outlines[item.course || job.course || ""];
  return item.courseUrl || (outline && outline.url) || undefined;
}

// ---------- la pestaña de Skool ----------

const NO_ANSWER = Symbol("sin respuesta");
let waking = null;      // recuperación en curso (una sola aunque fallen varias lecciones a la vez)
let deaf = 0;           // preguntas seguidas que no contestó ni después de despertarla
let lastWake = 0;       // cuándo se intentó despertarla por última vez
let awakeId = "";       // con qué nombre pide esta página el "no dormirse"
let canSwitch = false;  // ¿sirve otra pestaña de Skool si la del trabajo se cerró?
let skoolLost = false;  // ya se puso la cola en pausa porque no contesta
let pauseForSkool = null; // pone la cola en pausa con un aviso (lo fija main cuando hay botones)

// Espera a `promise` como mucho `ms`. Devuelve su valor, o NO_ANSWER si falla, no llega
// a tiempo o se cancela la cola. (No deja nada pendiente: ni reloj ni escucha.)
function within(promise, ms) {
  return new Promise((resolve) => {
    let timer = 0;
    const finish = (value) => {
      clearTimeout(timer);
      control.aborter.signal.removeEventListener("abort", stop);
      resolve(value);
    };
    function stop() {
      finish(NO_ANSWER);
    }
    timer = setTimeout(stop, ms);
    control.aborter.signal.addEventListener("abort", stop);
    if (cancelled()) stop();
    Promise.resolve(promise).then(finish, stop);
  });
}

const tellSkool = (job, message) => chrome.tabs.sendMessage(job.tabId, message)
  .then((value) => (value === undefined ? NO_ANSWER : value), () => NO_ANSWER);

/**
 * La pestaña de Skool no contesta a nada: el navegador la puso en reposo, se recargó la
 * extensión o se cerró. Si es la misma pestaña, se recarga (eso la despierta y vuelve a
 * cargar en ella el código de la extensión). Si se cerró y hay otra de Skool abierta, se
 * usa esa tal cual, sin recargarla: puede tener algo a medio escribir.
 */
function wakeSkool(job) {
  waking ||= (async () => {
    try {
      const found = canSwitch ? await skoolTab(job.tabId) : job.tabId;
      if (found !== job.tabId) {
        job.tabId = found;
      } else {
        const loaded = new Promise((resolve) => {
          const listener = (id, info) => {
            if (id !== job.tabId || info.status !== "complete") return;
            chrome.tabs.onUpdated.removeListener(listener);
            resolve();
          };
          chrome.tabs.onUpdated.addListener(listener);
          setTimeout(() => chrome.tabs.onUpdated.removeListener(listener), TIMING.reload + 1000);
        });
        await chrome.tabs.reload(job.tabId);
        await Promise.race([loaded, after(TIMING.reload)]);
        await after(1200); // el código de la extensión entra cuando la página termina de cargar
      }
      chrome.tabs.sendMessage(job.tabId, { type: "keep-awake", on: true, id: awakeId }).catch(() => {});
    } catch { /* no hay pestaña que recargar: el siguiente intento dirá que no responde */ } finally {
      lastWake = Date.now();
      waking = null;
    }
  })();
  return waking;
}

/**
 * Pregunta algo a la pestaña de Skool. Devuelve la respuesta, o null si no la hay.
 *
 * Si no contesta a tiempo, primero se mira si sigue ahí. Si sigue (solo va lenta), se
 * le da más tiempo a la misma pregunta. Si no contesta a nada, se la despierta y se
 * pregunta otra vez; y si ni así, la cola se pone en pausa con un aviso (una vez) para
 * poder abrir Skool de nuevo y seguir, en vez de marcar con error todo lo que falta.
 * @param {object} job
 * @param {object} message
 * @param {number} [wait]  tiempo máximo de espera, en milisegundos.
 */
async function askSkool(job, message, wait = TIMING.ask) {
  for (let round = 1; ; round++) {
    await checkpoint();
    if (waking) await within(waking, TIMING.reload + 5000); // otra lección ya la está despertando
    // Si ya se intentó despertarla hace poco y siguió sin contestar, no se repite por
    // cada lección ni se espera tanto: se pregunta, y si contesta todo vuelve a lo normal.
    const hopeless = deaf >= 6 && Date.now() - lastWake < TIMING.ask * 5;
    const asked = tellSkool(job, message);
    let answer = await within(asked, hopeless ? Math.min(wait, TIMING.ask / 4) : wait);
    let there = false;
    if (answer === NO_ANSWER && !hopeless && !cancelled()) {
      there = (await within(tellSkool(job, { type: "keep-awake", on: true, id: awakeId }), TIMING.ping)) !== NO_ANSWER;
      if (there) {
        answer = await within(asked, wait * 2);
      } else if (!cancelled()) {
        await within(wakeSkool(job), TIMING.reload + 5000);
        if (!cancelled()) answer = await within(tellSkool(job, message), wait);
      }
    }
    if (cancelled() && !finishing) throw cancelError();
    if (answer !== NO_ANSWER) {
      deaf = 0;
      skoolLost = false;
      touch();
      return answer;
    }
    // Está ahí pero no contestó esta pregunta: falla esta lección, no la pestaña.
    if (there || cancelled()) return null;
    deaf++;
    if (round >= 2 || finishing || !pauseForSkool) return null;
    if (!control.waiting) {
      if (skoolLost) return null; // ya se avisó, y al reanudar siguió igual
      skoolLost = true;
      pauseForSkool();
    }
    await checkpoint(); // hasta que se pulse «Reanudar»
    if (canSwitch) job.tabId = await skoolTab(job.tabId);
  }
}

// Pide a la pestaña de Skool los datos frescos de una lección: video y texto.
async function fetchLesson(job, item) {
  const res = await askSkool(job, {
    type: "resolve-lesson", lessonId: item.lessonId, courseUrl: lessonCourseUrl(job, item),
  });
  if (!res) {
    throw Object.assign(new Error("la pestaña de Skool no responde (se cerró, o el navegador la tiene en reposo); vuelve a abrir el curso e inténtalo de nuevo"), { unreachable: true });
  }
  if (!res.ok) throw new Error(res.error);
  return res;
}

// ---------- aviso si la cola no avanza ----------
let lastProgress = Date.now();
let working = false; // hay descargas en marcha (entre que empiezan y que terminan)
let sleepAgain = async () => {}; // deshace stayAwake (también si la página termina con error)

// Algo avanzó: llegaron datos, contestó Skool o cambió el estado.
function touch() {
  lastProgress = Date.now();
}

// Aviso bajo la cola. `kind` dice de qué es, para quitar solo el que toca.
function notice(kind, text) {
  $("notice").dataset.kind = text ? kind : "";
  $("notice").textContent = text || "";
  $("notice").hidden = !text;
}
const noticeKind = () => ($("notice").hidden ? "" : $("notice").dataset.kind || "");

/**
 * Vigila que la cola avance. Si pasa un rato sin ningún cambio (y no está en pausa),
 * lo dice en la página en vez de quedarse muda; y si el navegador llegó a pausar
 * esta pestaña, lo cuenta al volver.
 */
function watchProgress() {
  let seenBytes = -1;
  setInterval(async () => {
    if (!working || cancelled()) return;
    // Lo que baja el propio navegador (a Descargas) también es avance.
    if (activeDownloads.size) {
      const items = await chrome.downloads.search({ state: "in_progress" }).catch(() => []);
      const bytes = items.filter((item) => activeDownloads.has(item.id)).reduce((sum, item) => sum + (item.bytesReceived || 0), 0);
      if (bytes !== seenBytes) touch();
      seenBytes = bytes;
      if (!working || cancelled()) return;
    }
    const quiet = Date.now() - lastProgress;
    if (control.waiting || quiet < TIMING.stall) {
      if (noticeKind() === "stall") notice("stall", "");
      return;
    }
    if (noticeKind() === "skool") return;
    notice("stall", `Lleva ${Math.round(quiet / 60000)} min sin avanzar. Si una descarga está colgada, se corta y se reintenta sola; ` +
      "si no arranca, cancela y vuelve a lanzarla con «Saltar lo que ya está descargado» (sigue donde se quedó).");
  }, Math.min(30000, TIMING.stall));
  // El navegador puede pausar una pestaña en segundo plano; al volver, se dice cuánto duró.
  let frozenAt = 0;
  document.addEventListener("freeze", () => {
    frozenAt = Date.now();
  });
  document.addEventListener("resume", () => {
    if (!working || !frozenAt) return;
    const minutes = Math.round((Date.now() - frozenAt) / 60000);
    frozenAt = 0;
    touch();
    if (noticeKind() === "skool") return;
    notice("frozen", `El navegador tuvo esta pestaña en reposo ${minutes ? `${minutes} min` : "un momento"}. Si alguna lección falló por eso, usa «Reintentar lo que falló» al terminar. ` +
      "Para evitarlo, deja esta pestaña a la vista o añade skool.com a los sitios que Edge no pone en suspensión (edge://settings/system).");
  });
}

/**
 * Mientras dura el trabajo, se pide al navegador que no ponga en reposo esta pestaña
 * ni la de Skool: una pestaña en reposo deja la cola parada. Las dos mantienen un
 * "bloqueo web" (el navegador no congela una página que tiene uno) y quedan marcadas
 * para que no se descarten. Devuelve la función que lo deshace al terminar.
 */
function stayAwake(job) {
  let release = () => {};
  const held = new Promise((resolve) => {
    release = resolve;
  });
  // Nombre propio de esta página: dos colas a la vez no se sueltan la una a la otra.
  awakeId = `${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;
  if (navigator.locks) navigator.locks.request(`downskool-trabajo-${awakeId}`, () => held).catch(() => {});
  const mine = chrome.tabs.getCurrent().then((tab) => (tab ? tab.id : null), () => null);
  const pin = (id, on) => {
    if (Number.isInteger(id)) chrome.tabs.update(id, { autoDiscardable: !on }).catch(() => {});
  };
  mine.then((id) => pin(id, true));
  const remind = () => {
    pin(job.tabId, true);
    chrome.tabs.sendMessage(job.tabId, { type: "keep-awake", on: true, id: awakeId }).catch(() => {});
  };
  remind();
  const timer = setInterval(remind, TIMING.awake);
  let undone = false;
  const undo = async () => {
    if (undone) return;
    undone = true;
    clearInterval(timer);
    release();
    const told = chrome.tabs.sendMessage(job.tabId, { type: "keep-awake", on: false, id: awakeId }).catch(() => null);
    mine.then((id) => pin(id, false));
    // Si otra cola sigue usando esa pestaña, no se le quita la marca.
    const reply = await told;
    if (!reply || !reply.holders) pin(job.tabId, false);
  };
  // Al cerrar o recargar esta página también (si no, la pestaña de Skool quedaría marcada).
  window.addEventListener("pagehide", () => {
    undo().catch(() => {});
  });
  return undo;
}

// `lesson` es la respuesta de fetchLesson (o `lessonError` si falló).
// Devuelve null si la lección es de solo texto y no trae video.
async function resolveSource(job, item, lesson, lessonError) {
  if (item.kind === "url") return { url: item.url, type: item.type };
  if (item.source === "YouTube" && isYouTube(item.videoLink)) {
    return { type: "external", url: item.videoLink, why: "YouTube" };
  }

  if (!lesson) throw lessonError;
  const res = lesson;
  if (res.processing) throw new Error("Skool todavía está procesando este video; inténtalo más tarde");

  const hls = res.urls.find((u) => /\.m3u8/i.test(u));
  if (hls) return { url: hls, type: "hls" };
  const mp4 = res.urls.find((u) => /\.mp4/i.test(u));
  if (mp4) return { url: mp4, type: "mp4" };

  const link = res.embeds[0] || item.videoLink;
  if (link) {
    try {
      return await fromLink(link, job);
    } catch (err) {
      if (!err.cancelled) err.link = link; // para ofrecerlo con yt-dlp
      throw err;
    }
  }
  if (res.expectsNative) {
    throw new Error("Skool no entregó el enlace del video. Abre la lección, dale play unos segundos y descárgala desde el panel");
  }
  if (item.textOnly) return null;
  throw new Error("esta lección no tiene un video que downskool reconozca");
}

// Guarda el texto de la lección junto al video. Devuelve la ruta del archivo, o
// null si la lección no tiene texto. `local` son los enlaces a los adjuntos e
// imágenes que se guardaron junto a ella (ver saveExtras).
// Con `overwrite` reemplaza el .md que hubiera (al saltar lo ya descargado, para
// no acumular "texto (1).md" y para que enlace los adjuntos que se bajen ahora).
async function saveLessonText(item, lesson, base, local, overwrite = false) { // base: ruta del .md, sin la extensión
  const markdown = DownskoolText.lessonMarkdown({ title: item.title, ...(lesson.text || {}) }, local);
  if (!markdown) return null;
  return saveBlob([markdown], `${base}.md`, MARKDOWN, { overwrite });
}

// ---------- transcripción ----------

/**
 * Guarda como transcripción los subtítulos que trae el video. No se transcribe el
 * audio: si la lista del video no tiene pistas de subtítulos, no hay transcripción.
 * @param {string} hlsUrl  lista HLS del video.
 * @param {string} target  ruta donde guardarla (ver transcriptPath en captions.js).
 * @param {object} job
 * @param {string} title  título de la lección (para el formato Markdown).
 * @returns {Promise<string|null>} ruta guardada, o null si el video no trae subtítulos.
 */
async function saveTranscript(hlsUrl, target, job, title) {
  const master = await fetchWithRetry(hlsUrl, { as: "text" });
  // Solo la lista con las calidades dice si hay subtítulos.
  if (!DownskoolHLS.isMaster(master)) return null;
  const track = DownskoolCaptions.pickTrack(DownskoolHLS.parseSubtitles(master, hlsUrl), navigator.languages || []);
  if (!track) return null;
  const list = await fetchWithRetry(track.uri, { as: "text" });
  let parts;
  if (/^\uFEFF?WEBVTT/.test(list)) {
    parts = [list]; // la pista es un único archivo de subtítulos
  } else {
    const playlist = DownskoolHLS.parseMedia(list, track.uri);
    parts = new Array(playlist.segments.length).fill("");
    const decoder = new TextDecoder();
    await forEachSegment(playlist, async (chunk, i) => {
      parts[i] = decoder.decode(chunk);
    });
  }
  const cues = DownskoolCaptions.mergeSegments(parts.map(DownskoolCaptions.parseVtt));
  const format = DownskoolCaptions.transcriptFormat(job.transcriptFormat);
  const body = DownskoolCaptions.renderTranscript(cues, format, { title, language: track.name || track.language });
  if (!body) return null;
  return saveBlob([body], target, DownskoolCaptions.TRANSCRIPT_FORMATS[format].type);
}

// ---------- HLS ----------

async function loadMediaPlaylist(url) {
  const text = await fetchWithRetry(url, { as: "text" });
  const pl = DownskoolHLS.parseMedia(text, url);
  if (pl.encrypted) throw new Error("el video está cifrado y no se puede descargar");
  if (!pl.segments.length) throw new Error("la lista de reproducción está vacía");
  return pl;
}

// Baja los fragmentos de una lista (hasta CONCURRENCY a la vez) y los entrega en
// orden a `handle`. Solo guarda en memoria los que aún no se han entregado.
async function forEachSegment(playlist, handle) {
  const { segments } = playlist;
  const pending = new Map();
  let next = 0;
  for (let i = 0; i < segments.length; i++) {
    await checkpoint();
    while (next < segments.length && pending.size < CONCURRENCY) {
      const request = fetchWithRetry(segments[next].uri, { range: segments[next].range });
      request.catch(() => {}); // el error se recoge cuando llega su turno
      pending.set(next++, request);
    }
    const chunk = await pending.get(i);
    pending.delete(i);
    await handle(chunk, i);
  }
}

// Todos los fragmentos de una lista, en memoria.
async function downloadSegments(playlist, onSegment) {
  const out = [];
  await forEachSegment(playlist, (chunk) => {
    out.push(chunk);
    onSegment(chunk.byteLength);
  });
  if (playlist.init) out.unshift(await fetchWithRetry(playlist.init.uri, { range: playlist.init.range }));
  return out;
}

// Decide qué listas hay que bajar (video y/o audio) según el formato y la calidad.
async function planHls(url, job) {
  const audioOnly = AUDIO_ONLY.has(job.format);
  const text = await fetchWithRetry(url, { as: "text" });
  let videoUrl = url, audioUrl = null, label = "";
  if (DownskoolHLS.isMaster(text)) {
    const variant = DownskoolHLS.pickVariant(DownskoolHLS.parseMaster(text, url), { quality: job.quality, audioOnly });
    if (!variant) throw new Error("no hay calidades disponibles");
    videoUrl = variant.uri;
    audioUrl = variant.audioUri;
    label = audioOnly ? "audio" : variant.height ? `${variant.height}p` : "";
  }
  // Si solo se quiere el audio y viene aparte, no hace falta bajar el video.
  const video = audioOnly && audioUrl ? null : await loadMediaPlaylist(videoUrl);
  const audio = audioUrl ? await loadMediaPlaylist(audioUrl) : null;
  return { video, audio, label, container: (video || audio).format };
}

// Progreso por fragmentos de un plan: devuelve la función que cuenta cada uno.
function segmentMeter(plan, onProgress) {
  const total = (plan.video ? plan.video.segments.length : 0) + (plan.audio ? plan.audio.segments.length : 0);
  let done = 0, bytes = 0;
  return (size) => {
    done++;
    bytes += size;
    onProgress(done / total, `${plan.label ? `${plan.label} · ` : ""}${done}/${total} fragmentos · ${mb(bytes)}`);
  };
}

// Baja a memoria los fragmentos de video y/o audio de un plan.
async function downloadPlan(plan, onProgress) {
  const tick = segmentMeter(plan, onProgress);
  const videoChunks = plan.video ? await downloadSegments(plan.video, tick) : null;
  const audioChunks = plan.audio ? await downloadSegments(plan.audio, tick) : null;
  return { videoChunks, audioChunks, container: plan.container };
}

// ---------- conversión y guardado ----------

// (Cede el paso cada pocos trozos: convertir un video largo de un tirón deja la página sin responder.)
async function transmuxToMp4(chunks) {
  const transmuxer = new muxjs.mp4.Transmuxer({ keepOriginalTimestamps: false });
  const parts = [];
  let init = null;
  transmuxer.on("data", (seg) => {
    if (!init) init = new Uint8Array(seg.initSegment);
    parts.push(new Uint8Array(seg.data));
  });
  for (const [n, chunk] of chunks.entries()) {
    transmuxer.push(chunk);
    transmuxer.flush();
    if (n % 4 === 3) {
      await breathe();
      await checkpoint();
    }
  }
  if (!init || !parts.length) throw new Error("conversión vacía");
  return [init, ...parts];
}

// Ruta sin tildes ni símbolos, por si el sistema rechaza la original. Cada parte
// conserva su extensión (ver asciiName en attachments.js).
function asciiPath(path) {
  return path.split("/").map((part) => DownskoolAttachments.asciiName(part, "video")).join("/");
}

// Variantes de una ruta para cuando el sistema no admite el nombre: primero se
// simplifica solo el nombre del archivo (así sigue junto a los demás de su
// lección) y, si aún no vale, toda la ruta.
function asciiFallbacks(relative) {
  const cut = relative.lastIndexOf("/") + 1;
  const onlyName = relative.slice(0, cut) + asciiPath(relative.slice(cut));
  return [...new Set([onlyName, asciiPath(relative)])].filter((path) => path !== relative);
}

const saved = []; // { id, relative } de lo descargado en este trabajo

// Toda consulta al historial de descargas pasa por aquí, para saber cuándo fue la
// última (ver historyChecked). Se anota también para la próxima página de descargas.
const previousSearch = chrome.storage.session.get("downloadsSearchedAt")
  .then((stored) => Number(stored && stored.downloadsSearchedAt) || 0, () => 0);
let lastSearchAt = 0;
let lastSearchNoted = 0;
function searchDownloads(query) {
  lastSearchAt = Date.now();
  if (lastSearchAt - lastSearchNoted > 1500) {
    lastSearchNoted = lastSearchAt;
    chrome.storage.session.set({ downloadsSearchedAt: lastSearchAt }).catch(() => {});
  }
  return chrome.downloads.search(query);
}

// Ruta completa de la carpeta de Descargas del navegador. No se puede preguntar:
// se aprende de cada descarga que termina y se recuerda para la próxima vez.
let downloadsRootValue;      // undefined: aún no se ha mirado; null: no se sabe
let downloadsRootLookup = null;

function learnDownloadsRoot(fullPath, relative) {
  const dir = DownskoolYtDlp.downloadsDirFrom(fullPath, relative);
  if (!dir || dir === downloadsRootValue) return;
  downloadsRootValue = dir;
  chrome.storage.local.set({ downloadsRoot: dir }).catch(() => {});
}

// Baja un archivo de prueba diminuto para ver dónde lo deja el navegador, y lo borra.
async function probeDownloadsRoot() {
  const name = "downskool - comprobando la carpeta.txt";
  const url = URL.createObjectURL(new Blob(["downskool"], { type: "text/plain" }));
  let id;
  try {
    id = await chrome.downloads.download({ url, filename: name, conflictAction: "uniquify" });
    activeDownloads.add(id); // para que "Cancelar" también la corte
    // (Con tiempo máximo: si el navegador se queda preguntando dónde guardarla, no se espera.)
    if (!(await Promise.race([waitForDownload(id).then(() => true, () => false), after(TIMING.fetch, false)]))) return null;
    const [item] = await searchDownloads({ id });
    return DownskoolYtDlp.downloadsDirFrom(item && item.filename, name);
  } catch {
    return null;
  } finally {
    URL.revokeObjectURL(url);
    if (id !== undefined) {
      await chrome.downloads.removeFile(id).catch(() => {});
      await chrome.downloads.erase({ id }).catch(() => {});
    }
  }
}

/**
 * Carpeta de Descargas del navegador, o null si no se sabe.
 * @param {{ probe?: boolean }} [options]  probe: si no se sabe, averiguarlo con un
 *   archivo de prueba (solo hace falta para reconocer lo ya descargado).
 */
async function downloadsRoot({ probe = true } = {}) {
  if (downloadsRootValue) return downloadsRootValue;
  if (downloadsRootValue === undefined) {
    const stored = await chrome.storage.local.get("downloadsRoot").catch(() => ({}));
    if (!downloadsRootValue) downloadsRootValue = (stored && stored.downloadsRoot) || null;
    if (downloadsRootValue) return downloadsRootValue;
  }
  if (!probe) return null;
  downloadsRootLookup ||= probeDownloadsRoot().then((dir) => {
    if (dir && !downloadsRootValue) {
      downloadsRootValue = dir;
      chrome.storage.local.set({ downloadsRoot: dir }).catch(() => {});
    }
  });
  await downloadsRootLookup;
  return downloadsRootValue || null;
}

// ---------- carpeta elegida (fuera de Descargas) ----------
// chrome.downloads solo guarda dentro de Descargas. Para otra carpeta, la persona
// la elige una vez en el selector de Chrome y se escribe en ella con ese permiso.

let destDir = null;  // FileSystemDirectoryHandle de la carpeta elegida, o null (Descargas)
let destPath = "";   // su ruta tal como se escribió en el panel (para mostrarla y para yt-dlp)

// Los permisos de carpeta se recuerdan en IndexedDB (ahí sí se pueden guardar).
function folderStore(mode, run) {
  return new Promise((resolve, reject) => {
    const open = indexedDB.open("downskool", 1);
    open.onupgradeneeded = () => open.result.createObjectStore("folders");
    open.onerror = () => reject(open.error);
    open.onsuccess = () => {
      const tx = open.result.transaction("folders", mode);
      const req = run(tx.objectStore("folders"));
      tx.oncomplete = () => resolve(req.result);
      tx.onerror = tx.onabort = () => reject(tx.error);
    };
  });
}
const loadFolder = (key) => folderStore("readonly", (store) => store.get(key)).catch(() => null);
const rememberFolder = (key, handle) => folderStore("readwrite", (store) => store.put(handle, key)).catch(() => {});

// La carpeta sigue existiendo y se puede escribir en ella sin preguntar.
async function folderReady(handle) {
  try {
    if ((await handle.queryPermission({ mode: "readwrite" })) !== "granted") return false;
    await handle.keys().next();
    return true;
  } catch {
    return false;
  }
}

/**
 * Consigue la carpeta de destino cuando está fuera de Descargas. Si hace falta,
 * espera a que la persona la elija o confirme el permiso (Chrome exige un clic).
 * @returns {Promise<FileSystemDirectoryHandle|null>} null = usar Descargas.
 */
async function openDestination(dest) {
  if (!dest.target || !window.showDirectoryPicker) return null;
  const key = DownskoolDest.destKey(dest.target);
  const name = dest.target.split(/[\\/]/).pop();
  let handle = await loadFolder(key);
  if (handle && (await folderReady(handle))) return handle;

  status("Falta un paso para empezar");
  const show = (problem) => {
    $("grant-text").textContent = (problem ? `${problem} ` : "") + (handle
      ? `Confirma el permiso para guardar en ${dest.target}.`
      : `Para guardar en ${dest.target}, pulsa el botón y elige esa carpeta. El navegador te pedirá permiso para guardar en ella; downskool la recuerda para las próximas veces.`);
    $("grant-ok").textContent = handle ? "Permitir guardar en la carpeta" : `Elegir la carpeta «${name}»`;
  };
  show("");
  $("grant").hidden = false;
  try {
    return await new Promise((resolve) => {
      $("grant-skip").onclick = () => resolve(null);
      $("grant-ok").onclick = async () => {
        let problem = "";
        try {
          if (handle) {
            const state = await handle.requestPermission({ mode: "readwrite" });
            if (state === "granted" && (await folderReady(handle))) return resolve(handle);
            handle = null; // sin permiso, o la carpeta ya no existe: elegirla de nuevo
          } else {
            const picked = await window.showDirectoryPicker({ id: "downskool", mode: "readwrite", startIn: "documents" });
            // La ruta del panel es la que se muestra y la que usa yt-dlp: deben coincidir.
            if (picked.name.toLowerCase() !== name.toLowerCase()) {
              problem = `Elegiste «${picked.name}», pero la ruta del panel termina en «${name}». Elige «${name}» o cambia la ruta en el panel.`;
            } else if (await folderReady(picked)) {
              await rememberFolder(key, picked);
              return resolve(picked);
            } else {
              problem = "El navegador no dio permiso para escribir en esa carpeta.";
            }
          }
        } catch (err) {
          // AbortError: se cerró el selector sin elegir nada.
          if (err.name !== "AbortError") problem = `No se pudo usar la carpeta (${err.message}).`;
        }
        show(problem);
      };
    });
  } finally {
    $("grant").hidden = true;
  }
}

// Crea el archivo (y sus carpetas) sin pisar uno que ya exista: "nombre (1).ext".
// De uno en uno: con varias lecciones a la vez, dos archivos con el mismo nombre
// no deben ver los dos que "no existe" y acabar escribiendo en el mismo.
// Con `overwrite` se reutiliza el archivo si ya existe (índice del curso).
// Devuelve también `path`, la ruta real del archivo dentro de la carpeta elegida.
// Archivos que esta página está escribiendo ahora mismo (rutas en la carpeta elegida).
const openTargets = new Set();

let creating = Promise.resolve();
function createFile(relative, overwrite = false) {
  const result = creating.then(() => createFileNow(relative, overwrite));
  creating = result.catch(() => {});
  return result;
}

async function createFileNow(relative, overwrite) {
  const parts = relative.split("/");
  const name = parts.pop();
  let dir = destDir;
  for (const part of parts) dir = await dir.getDirectoryHandle(part, { create: true });
  // El archivo queda anotado como "en uso" aquí, dentro de la creación de uno en uno:
  // así otra descarga no lo toma por un resto vacío mientras aún no se ha escrito.
  const found = (candidate, file) => {
    const path = [...parts, candidate].join("/");
    openTargets.add(path);
    return { dir, name: candidate, file, path };
  };
  if (overwrite) {
    const existed = await dir.getFileHandle(name).then(() => true, () => false);
    return { ...found(name, await dir.getFileHandle(name, { create: true })), existed };
  }
  const dot = name.lastIndexOf(".");
  const [stem, ext] = dot > 0 ? [name.slice(0, dot), name.slice(dot)] : [name, ""];
  for (let n = 0; ; n++) {
    const candidate = n ? `${stem} (${n})${ext}` : name;
    const existing = await dir.getFileHandle(candidate).catch((err) => {
      if (err.name === "NotFoundError") return null;
      throw err;
    });
    if (!existing) return found(candidate, await dir.getFileHandle(candidate, { create: true }));
    // Un archivo vacío que nadie está escribiendo es el resto de una descarga que
    // se cortó (se cerró la pestaña): se aprovecha en vez de crear "nombre (1)".
    const path = [...parts, candidate].join("/");
    if (!openTargets.has(path) && (await existing.getFile()).size === 0) return found(candidate, existing);
  }
}

/**
 * Abre el archivo donde se va a escribir, en el destino que toque:
 *   - carpeta elegida: se escribe directo a disco, a medida que llegan los datos;
 *   - Descargas: los datos se juntan en Blobs (que el navegador guarda fuera de la
 *     memoria de la página) y al cerrar se entregan a chrome.downloads.
 * close() devuelve la ruta real del archivo guardado (puede llevar " (1)").
 * Tras un error hay que llamar a abort(), que no deja archivos a medias. No se
 * debe llamar a abort() después de close().
 * Con `overwrite` se reemplaza el archivo si ya existe, en vez de crear otro.
 */
async function openSink(relative, type, { overwrite = false } = {}) {
  if (!destDir) {
    const parts = [];
    return {
      write: async (data) => {
        parts.push(data instanceof Blob ? data : new Blob([data]));
      },
      close: async () => {
        const url = URL.createObjectURL(new Blob(parts, { type }));
        try {
          const id = await startDownload(url, relative, overwrite ? "overwrite" : "uniquify");
          await waitForDownload(id);
          return await savedPath(id);
        } finally {
          URL.revokeObjectURL(url);
        }
      },
      abort: async () => {
        parts.length = 0;
      },
    };
  }

  const failure = (err) => (err.cancelled ? err : new Error(`no se pudo escribir en la carpeta (${err.message})`));
  let target = null;
  let writable;
  try {
    for (const candidate of [relative, ...asciiFallbacks(relative)]) {
      try {
        target = await createFile(candidate, overwrite);
        break;
      } catch (err) {
        if (err.name !== "TypeError" || candidate === asciiPath(relative)) throw err; // TypeError: nombre no permitido
      }
    }
    writable = await target.file.createWritable();
  } catch (err) {
    // Primero se quita el archivo y después deja de estar "en uso": así nadie lo
    // toma por un resto vacío justo antes de que desaparezca.
    if (target && !target.existed) await target.dir.removeEntry(target.name).catch(() => {});
    if (target) openTargets.delete(target.path);
    throw failure(err);
  }
  const discard = async () => {
    await writable.abort().catch(() => {});
    // No dejar un archivo vacío (si se reemplazaba uno que ya existía, se conserva).
    if (!target.existed) await target.dir.removeEntry(target.name).catch(() => {});
    openTargets.delete(target.path);
  };
  return {
    write: async (data) => {
      try {
        await writable.write(data);
      } catch (err) {
        throw failure(err);
      }
    },
    close: async () => {
      try {
        await writable.close();
      } catch (err) {
        await discard();
        throw failure(err);
      }
      openTargets.delete(target.path);
      return target.path;
    },
    abort: discard,
  };
}

// Pasa el cuerpo de una respuesta a un destino abierto con openSink, en bloques
// grandes y sin tenerlo entero en memoria. Cierra el destino y devuelve la ruta
// guardada; si algo falla, no deja el archivo a medias.
async function pump(res, sink, onProgress) {
  const total = Number(res.headers.get("content-length")) || 0;
  const reader = res.body.getReader();
  try {
    let got = 0, buffered = 0, buffer = [];
    for (;;) {
      await checkpoint();
      let step;
      try {
        step = await readStep(reader, new URL(res.url).hostname);
      } catch (err) {
        if (cancelled()) throw cancelError();
        throw /^se cortó/.test(err.message) ? err : new Error(`se cortó la descarga de ${new URL(res.url).hostname} (${err.message})`);
      }
      if (!step.done) {
        buffer.push(step.value);
        buffered += step.value.byteLength;
        got += step.value.byteLength;
        onProgress(total ? got / total : 0, `${mb(got)}${total ? ` de ${mb(total)}` : ""}`);
      }
      // Escribir en bloques grandes: muchas escrituras pequeñas son lentas.
      if (buffered >= WRITE_CHUNK || (step.done && buffered)) {
        await sink.write(new Blob(buffer));
        buffer = [];
        buffered = 0;
      }
      if (step.done) break;
    }
  } catch (err) {
    reader.cancel().catch(() => {}); // no dejar la conexión abierta
    await sink.abort();
    throw err;
  }
  return sink.close();
}

// Baja un archivo directo a la carpeta elegida sin pasarlo por memoria.
// Devuelve la ruta guardada, o null si el servidor no deja leerlo desde la extensión.
async function streamToFolder(url, relative, onProgress) {
  webUrl(url);
  await checkpoint();
  let res;
  try {
    res = await fetchHead(url);
  } catch (err) {
    if (cancelled()) throw cancelError();
    // Un servidor que tarda no es un servidor que no deja leer: se dice, para reintentarlo.
    if (err.timeout) throw err;
    return null;
  }
  if ([401, 403, 410].includes(res.status)) throw fatalHttp(url, res);
  if (!res.ok || !res.body) return null;
  let sink;
  try {
    sink = await openSink(relative, "video/mp4");
  } catch (err) {
    res.body.cancel().catch(() => {}); // no dejar la conexión abierta
    throw err;
  }
  return pump(res, sink, onProgress);
}

// MP4 desde un solo stream MPEG-TS (los videos nativos de Skool), convertido con
// mux.js y escrito a medida que baja: la memoria usada no depende de la duración.
// Devuelve la ruta guardada, o null si mux.js no puede con este video; entonces se
// usa el camino en memoria (downloadPlan + finish), que tiene más alternativas.
async function streamTsToMp4(plan, relative, onProgress) {
  const transmuxer = new muxjs.mp4.Transmuxer({ keepOriginalTimestamps: false });
  let started = false;
  let out = [];
  transmuxer.on("data", (seg) => {
    if (!started) out.push(new Uint8Array(seg.initSegment));
    started = true;
    out.push(new Uint8Array(seg.data));
  });
  const unusable = (reason) => Object.assign(new Error(String(reason)), { unusable: true });
  const tick = segmentMeter(plan, onProgress);
  let sink = null;
  try {
    await forEachSegment(plan.video, async (chunk) => {
      try {
        transmuxer.push(chunk);
        transmuxer.flush();
      } catch (err) {
        throw unusable(err.message);
      }
      if (!started) throw unusable("conversión vacía");
      if (out.length) {
        if (!sink) sink = await openSink(relative, "video/mp4");
        await sink.write(new Blob(out));
        out = [];
      }
      tick(chunk.byteLength);
    });
  } catch (err) {
    if (sink) await sink.abort();
    if (!err.unusable) throw err;
    console.warn("downskool: mux.js no pudo convertir sobre la marcha, se usa el camino en memoria", err);
    return null;
  }
  return sink.close();
}

// ---------- guardar ----------

async function startDownload(url, filename, conflictAction = "uniquify") {
  // (Lo que la propia página preparó en memoria no viene de fuera.)
  if (!/^blob:/.test(String(url))) webUrl(url);
  await checkpoint();
  let id;
  const candidates = [filename, ...asciiFallbacks(filename)];
  for (const [n, candidate] of candidates.entries()) {
    try {
      id = await chrome.downloads.download({ url, filename: candidate, conflictAction });
      filename = candidate;
      break;
    } catch (err) {
      if (!/filename/i.test(String(err && err.message)) || n === candidates.length - 1) throw err;
    }
  }
  saved.push({ id, relative: filename });
  activeDownloads.add(id);
  // Si se canceló o se pausó mientras arrancaba, alcanzarla.
  if (cancelled() && !finishing) chrome.downloads.cancel(id).catch(() => {});
  else if (control.waiting) chrome.downloads.pause(id).catch(() => {});
  return id;
}

// Ruta real (relativa a Descargas) de un archivo que guardó chrome.downloads:
// la carpeta que se pidió y el nombre que le puso el navegador (puede ser "x (1).mp4").
async function savedPath(id) {
  const entry = saved.find((x) => x.id === id);
  const relative = entry ? entry.relative : "";
  const [item] = await searchDownloads({ id }).catch(() => []);
  const name = item && item.filename ? item.filename.split(/[\\/]/).pop() : "";
  if (entry && name) learnDownloadsRoot(item.filename, relative);
  return name ? [...relative.split("/").slice(0, -1), name].join("/") : relative;
}

// Guarda un archivo de una vez. Devuelve su ruta real.
async function saveBlob(parts, filename, type, options) {
  const sink = await openSink(filename, type, options);
  try {
    await sink.write(new Blob(parts, { type }));
  } catch (err) {
    await sink.abort();
    throw err;
  }
  return sink.close();
}

function waitForDownload(id) {
  return new Promise((resolve, reject) => {
    const settle = (state, error) => {
      if (state !== "complete" && state !== "interrupted") return;
      chrome.downloads.onChanged.removeListener(listener);
      chrome.downloads.onErased.removeListener(erased);
      activeDownloads.delete(id);
      if (state === "complete") resolve();
      else reject(cancelled() && !finishing ? cancelError() : new Error(`descarga interrumpida${error ? ` (${error})` : ""}`));
    };
    const listener = (delta) => {
      if (delta.id === id && delta.state) settle(delta.state.current, delta.error && delta.error.current);
    };
    // Quitada de la lista del navegador sin terminar: ya no habrá más noticias de ella.
    const erased = (gone) => {
      if (gone === id) settle("interrupted", "se quitó de la lista de descargas");
    };
    chrome.downloads.onChanged.addListener(listener);
    chrome.downloads.onErased.addListener(erased);
    // Un archivo pequeño puede terminar antes de empezar a escuchar: mirar el estado actual.
    searchDownloads({ id })
      .then(([item]) => item && settle(item.state, item.error))
      .catch(() => {});
  });
}

// Convierte lo descargado al formato pedido y lo guarda. Devuelve { note, files }:
// las rutas guardadas y una nota si hubo que guardar algo sin convertir.
async function finish(media, base, format, onProgress) {
  const { videoChunks, audioChunks, container } = media;

  // MP4 desde un solo stream MPEG-TS (videos nativos de Skool): mux.js, el camino más probado.
  if (format === "mp4" && videoChunks && !audioChunks && container === "ts") {
    let parts = null;
    try {
      parts = await transmuxToMp4(videoChunks);
    } catch (err) {
      if (err.cancelled) throw err;
      console.warn("downskool: mux.js no pudo convertir, se usa mediabunny", err);
    }
    if (parts) return { note: null, files: [await saveBlob(parts, `${base}.mp4`, "video/mp4")] };
  }

  const label = format === "mp4" ? (audioChunks ? "uniendo video y audio" : "preparando el MP4") : `convirtiendo a ${FORMAT_LABEL[format]}`;
  await checkpoint();
  onProgress(0, `${label}…`);
  const run = async (main) => {
    const { convert } = await loadConverter();
    return convert({
      main,
      audio: audioChunks ? new Blob(audioChunks) : null,
      format,
      onProgress: (p) => onProgress(p, `${label}… ${Math.round(p * 100)}%`),
    });
  };

  let result = null;
  let failure = null;
  try {
    result = await run(videoChunks ? new Blob(videoChunks) : null);
  } catch (err) {
    if (err.cancelled || cancelled()) throw cancelError();
    failure = err;
    // Plan B para MPEG-TS: pasarlo antes a MP4 con mux.js y convertir eso.
    if (videoChunks && container === "ts" && !/no tiene pista de audio/.test(err.message)) {
      console.warn("downskool: reintento vía mux.js", err);
      try {
        result = await run(new Blob(await transmuxToMp4(videoChunks)));
      } catch (err2) {
        if (err2.cancelled || cancelled()) throw cancelError();
        failure = err2;
      }
    }
  }
  await checkpoint();
  if (result) return { note: null, files: [await saveBlob([result.blob], `${base}.${result.ext}`, result.blob.type)] };
  if (format !== "mp4" || !videoChunks) throw failure;
  // No perder la descarga: guardar las pistas tal cual.
  const files = [await saveBlob(videoChunks, `${base}.${container === "ts" ? "ts" : "mp4"}`, container === "ts" ? "video/mp2t" : "video/mp4")];
  if (audioChunks) files.push(await saveBlob(audioChunks, `${base} (audio).${container === "ts" ? "ts" : "m4a"}`, "audio/mp4"));
  return { note: `guardado sin unir/convertir (${failure.message})`, files };
}

// Descarga el video de una lección. Devuelve { note, files } como finish().
async function processItem(src, base, job, onProgress) {
  const audioOnly = AUDIO_ONLY.has(job.format);
  if (src.type === "mp4" && !audioOnly) {
    onProgress(0, "descarga directa");
    const direct = destDir ? await streamToFolder(src.url, `${base}.mp4`, onProgress) : null;
    if (direct) return { note: null, files: [direct] };
    const id = await startDownload(src.url, `${base}.mp4`);
    await waitForDownload(id);
    // Fuera de la carpeta elegida: no se enlaza desde el índice.
    if (destDir) return { note: "guardado en tu carpeta de Descargas (el servidor del video no dejó escribirlo en la carpeta elegida)", files: [] };
    return { note: null, files: [await savedPath(id)] };
  }
  // Descarga 0–85 %, conversión 85–100 %.
  const dl = (p, text) => onProgress(p * 0.85, text);
  let media;
  if (src.type === "mp4") {
    media = { videoChunks: [await fetchBlob(src.url, dl)], audioChunks: null, container: "mp4" };
  } else {
    const plan = await planHls(src.url, job);
    const single = plan.video && !plan.audio && plan.container === "ts" && !plan.video.init;
    const streamed = job.format === "mp4" && single ? await streamTsToMp4(plan, `${base}.mp4`, onProgress) : null;
    if (streamed) return { note: null, files: [streamed] };
    media = await downloadPlan(plan, dl);
  }
  return finish(media, base, job.format, (p, text) => onProgress(0.85 + p * 0.15, text));
}

// ---------- adjuntos e imágenes del texto ----------

/**
 * Baja un adjunto (o una imagen) a su sitio, comprobando antes qué es.
 * @param {string} url
 * @param {(contentType: string) => string|null} placeFor  dónde guardarlo, sabido ya
 *   el tipo de contenido; null si con ese tipo no se debe guardar.
 * @param {{ fallback?: boolean }} [options]  fallback: si la extensión no puede leer
 *   el archivo, dejar que lo baje el navegador (acaba en Descargas).
 *   `existing(relative)`: al saltar lo ya descargado, dice si ese archivo ya quedó
 *   en Descargas la otra vez (solo se consulta cuando acabaría ahí).
 * @returns {Promise<{ path?: string, linked?: boolean, skipped?: string, kept?: boolean, id?: number, origins?: string[] }>}
 *   kept: no se bajó porque ya estaba en Descargas. id, origins: si lo bajó el navegador
 *   (a Descargas), su descarga y los servidores de los que vino.
 *   path: ruta guardada; linked: false si quedó en Descargas habiendo carpeta
 *   elegida; skipped: "page" (era una página web), "type" (tipo no permitido) o
 *   "blocked" (no se pudo leer y no había alternativa).
 */
async function saveUrl(url, placeFor, { fallback = true, existing = null } = {}) {
  // Solo direcciones https de servidores públicos: el enlace viene de los datos del curso.
  webUrl(url);
  await checkpoint();
  let res = null;
  try {
    res = await fetchHead(url);
  } catch (err) {
    if (cancelled()) throw cancelError();
    if (err.timeout) throw err; // tarda en contestar: el navegador tampoco podría bajarlo
  }
  if (res) {
    const drop = () => res.body && res.body.cancel().catch(() => {});
    // Un servidor que pide sesión rechaza a la extensión (que no la lleva), pero no al
    // navegador: en ese caso se sigue por el camino del navegador, como si no se pudiera leer.
    const needsSession = (res.status === 401 || res.status === 403) && fallback;
    if (needsSession) {
      drop();
      res = null;
    } else if (!res.ok || !res.body) {
      drop();
      throw new Error(`${new URL(url).hostname} respondió ${res.status}`);
    }
  }
  if (res) {
    const drop = () => res.body && res.body.cancel().catch(() => {});
    const type = res.headers.get("content-type") || "";
    const relative = placeFor(type);
    if (!relative) {
      drop();
      return { skipped: "type" };
    }
    if (DownskoolAttachments.isPage(type, relative)) {
      drop();
      return { skipped: "page" };
    }
    let sink;
    try {
      // Tipo neutro: con el tipo que declara el servidor, el navegador podría cambiar
      // la extensión del nombre elegido (p. ej. un .zip servido como video/mp4).
      sink = await openSink(relative, "application/octet-stream");
    } catch (err) {
      drop();
      throw err;
    }
    return { path: await pump(res, sink, () => {}), linked: true };
  }

  // La extensión no puede leer ese servidor (no lo permite). El navegador sí puede
  // bajarlo, pero solo a Descargas, y hasta el final no se sabe qué era.
  const relative = placeFor("");
  if (!relative) return { skipped: "type" };
  if (!fallback) return { skipped: "blocked" };
  // De qué servidores viene: el enlace y, si redirige, su destino final. Con permiso
  // para ellos, otra vez se podría guardar directamente en la carpeta elegida.
  const originsOf = (...links) => [...new Set(links.map((link) => {
    try {
      const parsed = new URL(link);
      return parsed.protocol === "https:" ? parsed.origin : "";
    } catch {
      return "";
    }
  }).filter(Boolean))];
  // ¿Ya quedó ahí, en Descargas, de una descarga anterior?
  const have = existing ? await existing(relative) : null;
  if (have) {
    // Su descarga en el historial, para poder traerlo luego a la carpeta.
    const entry = destDir ? await downloadEntry(have) : null;
    return { path: have, linked: !destDir, kept: true, id: entry ? entry.id : undefined, origins: originsOf(url, entry && entry.finalUrl, entry && entry.url) };
  }
  const id = await startDownload(url, relative);
  await waitForDownload(id);
  const [item] = await searchDownloads({ id }).catch(() => []);
  if (item && DownskoolAttachments.isPage(item.mime, relative)) {
    // Era una página web, no el archivo: no se conserva.
    await chrome.downloads.removeFile(id).catch(() => {});
    await chrome.downloads.erase({ id }).catch(() => {});
    return { skipped: "page" };
  }
  // El navegador decide el nombre final: si no quedó con uno de un tipo permitido, no se conserva.
  const finalName = item && item.filename ? String(item.filename).split(/[\\/]/).pop() : "";
  if (finalName && !DownskoolAttachments.isSafeName(finalName)) {
    await chrome.downloads.removeFile(id).catch(() => {});
    await chrome.downloads.erase({ id }).catch(() => {});
    return { skipped: "type" };
  }
  return { path: await savedPath(id), linked: !destDir, id, origins: originsOf(url, item && item.finalUrl, item && item.url) };
}

// La descarga del historial que dejó ese archivo en Descargas (ruta relativa a Descargas).
async function downloadEntry(relative) {
  const root = await downloadsRoot({ probe: false });
  if (!root) return null;
  const full = [...root.split(/[\\/]/), ...relative.split("/").filter(Boolean)].map(escapeRegex).join("[\\\\/]");
  const found = await searchDownloads({ filenameRegex: `^${full}$`, exists: true, state: "complete" }).catch(() => []);
  return found[0] || null;
}

/**
 * Borra un archivo que bajó el navegador, si es el mismo que ya está en la carpeta
 * elegida (mismo tamaño, y no vacío). La entrada del historial solo se quita si el
 * archivo se pudo borrar.
 * @param {number} id  descarga del navegador.
 * @param {string} copy  ruta, en la carpeta elegida, de la copia que lo sustituye.
 * @returns {Promise<boolean>} si se borró.
 */
async function removeDownload(id, copy) {
  if (!Number.isInteger(id) || !destDir) return false;
  const [item] = await searchDownloads({ id }).catch(() => []);
  if (!item) return false;
  let size = -1;
  try {
    let dir = destDir;
    const parts = copy.split("/");
    for (const part of parts.slice(0, -1)) dir = await dir.getDirectoryHandle(part);
    size = (await (await dir.getFileHandle(parts[parts.length - 1])).getFile()).size;
  } catch { /* no se puede comprobar: no se borra */ }
  if (size <= 0 || size !== item.fileSize) return false;
  const removed = await chrome.downloads.removeFile(id).then(() => true, () => false);
  if (removed) await chrome.downloads.erase({ id }).catch(() => {});
  return removed;
}

/**
 * Baja los adjuntos de una lección y las imágenes de su texto, junto a ella.
 * Solo se bajan archivos de tipos permitidos (documentos, datos, imágenes, audio,
 * video). Un enlace a una página (Notion, Drive, un sitio web) sigue como enlace
 * en el texto. Un archivo subido a Skool necesita un enlace temporal, que se
 * pide a la pestaña de Skool.
 * @param {object} result  resultado de la lección: en result.attachments se anota
 *   cada adjunto en cuanto se guarda (así no se pierde si luego se cancela).
 * @param {boolean} skip  no volver a bajar lo que ya esté de una descarga anterior.
 * @param {{ key: string, path: string, downloads: boolean }[]} [prior]  al reintentar:
 *   adjuntos e imágenes que guardó el intento anterior de esta lección, cada uno con
 *   su recurso (key), su ruta real y si quedó en Descargas. Tampoco se vuelven a bajar.
 * @returns {Promise<{ local: { files: object, images: object }, saved: number, kept: number, elsewhere: number, missed: string[] }>}
 *   local: enlaces para el texto; saved: adjuntos guardados junto a la lección;
 *   kept: los que ya estaban (con job.skipExisting no se vuelven a bajar);
 *   elsewhere: los que quedaron en Descargas; missed: los que no se bajaron, con su motivo.
 */
async function saveExtras(job, item, lesson, base, result, skip, prior = []) {
  const text = lesson.text || {};
  const cut = base.lastIndexOf("/") + 1;
  // Con una carpeta por lección, el adjunto va dentro con su nombre; si no, junto
  // al video con el nombre de la lección delante.
  const inFolder = lessonFolders && item.kind !== "url";
  const place = (name) => (inFolder ? base.slice(0, cut) + name : `${base} - ${name}`);
  const href = (path) => DownskoolIndex.linkTarget(path.split("/").pop());
  const used = new Set();
  // El video y el texto de la lección no son adjuntos, aunque se llamen igual.
  const ownName = base.slice(cut);
  const own = ["mp4", "m4a", "mp3", "wav", "ts", "md", "srt", "vtt"].map((ext) => `${ownName}.${ext}`.toLowerCase())
    // (La transcripción solo ocupa su nombre si se pidió: sin ella, un adjunto que se
    // llame así es un adjunto más.)
    .concat(job.transcript ? ["txt", "md"].map((ext) => `${ownName} - transcripción.${ext}`.toLowerCase()) : []);
  // Al reintentar: lo que el intento anterior ya guardó, reconocido por su recurso
  // (no por su nombre, que puede parecerse al de otro) y con la ruta real donde quedó.
  const left = [...prior];
  // ¿Ya está ese adjunto? Si el nombre no acaba en un tipo conocido, vale el
  // archivo que lleve además la extensión que dio el servidor.
  const lookup = async (relative, inDownloads) => {
    // No cuentan los nombres ya usados, los de la propia lección ni los archivos que el
    // intento anterior guardó para otro recurso (aún por reconocer, en `left`).
    const others = left.filter((entry) => !!entry.downloads === !!inDownloads).map((entry) => entry.path.split("/").pop().toLowerCase());
    const options = { taken: new Set([...used, ...own, ...others].map((name) => name.normalize("NFC"))), ...(inDownloads ? { inDownloads: true } : {}) };
    const file = relative.split("/").pop();
    const known = DownskoolAttachments.hasKnownType(file);
    const hit = await existingFile(relative, { ...options, anyExtension: !known });
    if (hit) return hit;
    // Un título que parece llevar extensión ("Guía Claude.ai") se guardó con la del servidor detrás.
    if (known) return existingFile(relative, { ...options, anyExtension: true });
    // Otro adjunto con el mismo título ya ocupó ese nombre: este se guardó como "título (2).ext".
    const lower = file.toLowerCase().normalize("NFC");
    const sameTitle = [...used].map((name) => name.normalize("NFC"))
      .some((name) => name === lower || (name.startsWith(`${lower}.`) && /^\.[a-z0-9]{1,12}$/.test(name.slice(lower.length))));
    for (let n = 2; sameTitle && n <= used.size + 1; n++) {
      const numbered = await existingFile(`${relative} (${n})`, { ...options, anyExtension: true });
      if (numbered) return numbered;
    }
    return null;
  };
  // Si varias anotaciones son del mismo recurso, vale la primera cuyo archivo siga ahí.
  const before = async (key) => {
    for (let at = left.findIndex((entry) => entry.key === key); at >= 0; at = left.findIndex((entry) => entry.key === key)) {
      const [entry] = left.splice(at, 1);
      const path = await existingFile(entry.path, entry.downloads ? { inDownloads: true } : {});
      if (path) return { path, downloads: !!entry.downloads, id: entry.id, origins: entry.origins, tried: entry.tried };
    }
    return null;
  };
  // Anota lo guardado (o lo que ya estaba) de cada recurso, por si hay que reintentar.
  // De lo que quedó en Descargas se anota también su descarga y de qué servidores vino.
  // tried: ya se intentó traerlo a la carpeta con permiso y no se pudo (no se ofrece otra vez).
  const keep = (key, path, downloads, from = {}) => result.saved.push({
    key, path, downloads: !!downloads, ...(downloads ? { id: from.id, origins: from.origins || [], tried: !!from.tried } : {}),
  });
  // brought: traídos de Descargas a la carpeta; duplicated: de esos, los que no se
  // pudieron borrar de Descargas (quedan en los dos sitios).
  const out = { local: { files: {}, images: {} }, saved: 0, kept: 0, elsewhere: 0, brought: 0, duplicated: 0, missed: [] };

  const resources = DownskoolText.resourceList(text.resources);
  for (const [i, resource] of resources.entries()) {
    await checkpoint();
    const label = resource.title || `adjunto ${i + 1}`;
    const key = resource.fileId ? `file:${resource.fileId}` : resource.url ? `url:${resource.url}` : `n:${i}`;
    try {
      // ¿Lo guardó ya el intento anterior? (al reintentar)
      const was = left.length ? await before(key) : null;
      // "Traerlos a la carpeta": lo que quedó en Descargas se intenta bajar otra vez,
      // ahora que hay permiso para su servidor.
      // Solo los de servidores para los que se acaba de dar permiso; los demás siguen como estaban.
      const granted = Array.isArray(job.granted) ? job.granted : [];
      const offered = was && (was.origins || []).length > 0 && (was.origins || []).every((origin) => granted.includes(origin));
      const stale = was && was.downloads && job.bring && destDir && Number.isInteger(was.id) && offered ? was : null;
      // Si al traerlo algo falla, sigue en Descargas: se anota ahí, como estaba.
      const stays = () => {
        used.add(stale.path.split("/").pop().toLowerCase());
        keep(key, stale.path, true, { ...stale, tried: true });
        out.elsewhere++;
      };
      if (was && !stale) {
        used.add(was.path.split("/").pop().toLowerCase());
        keep(key, was.path, was.downloads, was);
        if (was.downloads) {
          out.elsewhere++;
        } else {
          result.attachments.push(was.path);
          out.local.files[i] = href(was.path);
          out.kept++;
        }
        continue;
      }
      // ¿Ya está de una descarga anterior? Se busca con el nombre que tendría; si aún
      // no se sabe su extensión (la da el servidor), vale el archivo que la tenga.
      if (skip && (resource.fileId || (resource.url && DownskoolAttachments.looksLikeFile(resource.url)))) {
        const guess = DownskoolAttachments.attachmentName(resource, resource.url || "", i + 1);
        const expected = DownskoolAttachments.uniqueName(guess, used, { reserve: false });
        const have = await lookup(place(expected));
        if (have && DownskoolAttachments.isSafeName(have.split("/").pop())) {
          used.add(have.split("/").pop().toLowerCase());
          keep(key, have, false);
          result.attachments.push(have);
          out.local.files[i] = href(have);
          out.kept++;
          continue;
        }
      }
      let url = resource.url && DownskoolAttachments.looksLikeFile(resource.url) ? resource.url : "";
      if (!url && resource.fileId) {
        const got = await askSkool(job, { type: "file-url", fileId: resource.fileId });
        if (!got || !got.ok) throw new Error((got && got.error) || "no se pudo pedir a Skool");
        url = got.url;
      }
      if (!url) {
        // Sin dirección ni identificador reconocible: es un archivo que solo se ve en Skool.
        if (!resource.url) throw new Error("Skool no dio su enlace");
        continue; // un enlace a una página se queda como enlace
      }
      // Una dirección que no se pide (no es https, o es de la red local) se queda como
      // enlace en el texto, igual que un enlace a una página.
      if (!resource.fileId) {
        try {
          webUrl(url);
        } catch {
          if (stale) stays();
          continue;
        }
      }
      const got = await saveUrl(url, (type) => {
        const wanted = DownskoolAttachments.attachmentName(resource, url, i + 1, type);
        if (!DownskoolAttachments.isSafeName(wanted)) return null;
        const relative = place(DownskoolAttachments.uniqueName(wanted, used, { reserve: false }));
        // Tiene que ser un nombre permitido tal como se va a escribir, y también con
        // cualquiera de los nombres alternativos que se usarían si el sistema lo rechaza.
        const safe = [relative, ...asciiFallbacks(relative)].every((path) => DownskoolAttachments.isSafeName(path.split("/").pop()));
        return safe ? relative : null;
        // Con carpeta elegida, un archivo cuyo servidor no deja guardarlo en ella acaba
        // en Descargas: si ya quedó ahí la otra vez, tampoco se vuelve a bajar.
        // (Al traerlo a la carpeta, si sigue sin poder leerse, vale el que ya está en Descargas.)
      }, { existing: stale ? () => stale.path : skip && destDir ? (relative) => lookup(relative, true) : null });
      if (got.skipped === "type") throw new Error("no es un tipo de archivo que se baje solo: descárgalo tú desde Skool si confías en él");
      if (got.skipped === "page") {
        // El enlace abre una página, no el archivo: se queda como enlace (si era un
        // archivo subido a Skool, sí es un fallo).
        if (resource.fileId) throw new Error("Skool entregó una página en vez del archivo");
        if (stale) stays();
        continue;
      }
      used.add(got.path.split("/").pop().toLowerCase()); // el nombre queda ocupado solo si se guardó
      // (Al traerlo: si no se pudo leer, se queda en Descargas y no se ofrece otra vez.)
      keep(key, got.path, got.kept || !got.linked, got.kept && stale ? { ...stale, tried: true } : got);
      if (got.kept) {
        out.elsewhere++;
      } else if (got.linked) {
        result.attachments.push(got.path);
        out.local.files[i] = href(got.path);
        if (stale) {
          // Ya está en la carpeta: la copia de Descargas sobra (si es el mismo archivo).
          if (!(await removeDownload(stale.id, got.path))) out.duplicated++;
          out.brought++;
        } else {
          out.saved++;
        }
      } else {
        out.elsewhere++;
      }
    } catch (err) {
      if (err.cancelled) throw err;
      // Al traerlo a la carpeta: si falla, el archivo sigue en Descargas.
      const granted = Array.isArray(job.granted) ? job.granted : [];
      const stale = job.bring && result.saved.every((entry) => entry.key !== key)
        ? prior.find((entry) => entry.key === key && entry.downloads && (entry.origins || []).length > 0 && (entry.origins || []).every((origin) => granted.includes(origin)))
        : null;
      if (stale && (await existingFile(stale.path, { inDownloads: true }))) {
        used.add(stale.path.split("/").pop().toLowerCase());
        keep(key, stale.path, true, { ...stale, tried: true });
        out.elsewhere++;
      } else {
        out.missed.push(`${label} (${err.message})`);
      }
    }
  }

  // Imágenes del texto: si alguna no se puede guardar junto a la lección, queda su enlace a Skool.
  for (const [i, src] of DownskoolText.imageUrls(text.desc).entries()) {
    await checkpoint();
    try {
      const name = DownskoolAttachments.uniqueName(DownskoolAttachments.imageName(src, i + 1), used, { reserve: false });
      const key = `img:${src}`;
      const was = left.length ? await before(key) : null;
      const have = was ? was.path : skip ? await existingFile(place(name)) : null;
      if (have) {
        used.add(have.split("/").pop().toLowerCase());
        keep(key, have, false);
        out.local.images[src] = href(have);
        continue;
      }
      // Solo imágenes de mapa de bits (un SVG puede llevar código).
      const got = await saveUrl(src, (type) => (/^\s*image\/(?!svg)/i.test(type) ? place(name) : null), { fallback: false });
      if (got.path) used.add(got.path.split("/").pop().toLowerCase());
      if (got.linked) {
        keep(key, got.path, false);
        out.local.images[src] = href(got.path);
      }
    } catch (err) {
      if (err.cancelled) throw err;
    }
  }
  return out;
}

// ---------- yt-dlp ----------

async function downloadsDir() {
  if (destDir) return destPath;
  for (const { id, relative } of [...saved].reverse()) {
    const [item] = await searchDownloads({ id }).catch(() => []);
    const dir = item && DownskoolYtDlp.downloadsDirFrom(item.filename, relative);
    if (dir) return dir;
  }
  return (await downloadsRoot({ probe: false })) || "~/Downloads";
}

function codeBlock(text) {
  const wrap = el("div", "code");
  const pre = el("pre", "", text);
  const btn = el("button", "copy", "Copiar");
  btn.addEventListener("click", async () => {
    await navigator.clipboard.writeText(text.replace(/\n/g, "\r\n"));
    btn.textContent = "¡Copiado!";
    setTimeout(() => (btn.textContent = "Copiar"), 1500);
  });
  wrap.append(pre, btn);
  return wrap;
}

const ON_WINDOWS = (navigator.userAgentData && navigator.userAgentData.platform === "Windows") || /^Win/i.test(navigator.platform || "");

/**
 * Archivos de doble clic (.bat) para los videos de yt-dlp: uno por carpeta de curso.
 * Un video suelto (sin carpeta de curso) no lleva.
 * @param {object[]} externals
 * @param {object} job
 * @param {boolean} [absolute]  el .bat no se va a guardar dentro de la carpeta del
 *   curso (la carpeta elegida no lo admitió): lleva la ruta completa de esa carpeta.
 * @returns {{ folder: string, text: string, count: number, left: number }[]}
 */
function courseBatches(externals, job, absolute = false) {
  if (!ON_WINDOWS) return []; // un .bat solo sirve en Windows
  const groups = new Map();
  for (const x of externals) {
    if (!x.folder) continue;
    if (!groups.has(x.folder)) groups.set(x.folder, []);
    groups.get(x.folder).push(x);
  }
  const out = [];
  for (const [folder, list] of groups) {
    const bat = DownskoolYtDlp.ytdlpBatch({
      videos: list.map((x) => ({ title: x.title, url: x.url, output: x.output.slice(folder.length) })),
      format: job.format,
      quality: job.quality,
      dir: absolute ? `${destPath.replace(/[\\/]+$/, "")}\\${folder.replace(/\/+$/, "").replace(/\//g, "\\")}` : "",
    });
    if (bat) out.push({ folder, ...bat });
  }
  return out;
}

/**
 * @param {object[]} external  videos para yt-dlp.
 * @param {object} job
 * @param {{ saved: string[], count: number, error: string }} bats  archivos de doble
 *   clic ya guardados en la carpeta elegida (y cuántos videos llevan), o el motivo
 *   por el que no se pudieron guardar.
 */
async function renderYtDlp(external, job, bats) {
  const dir = await downloadsDir();
  // Una línea por video; las de enlaces o rutas que no son de fiar no se ofrecen.
  const commands = external.map((x) => DownskoolYtDlp.ytdlpCommand({
    url: x.url, output: x.output, format: job.format, quality: job.quality, dir, shell: ON_WINDOWS ? "cmd" : "posix",
  })).filter(Boolean);
  const omitted = external.length - commands.length;
  const box = $("ytdlp");
  box.hidden = false;
  box.append(
    el("h2", "", `Descargar con yt-dlp (${external.length})`),
    el("p", "muted", "Estos videos no se pueden bajar desde el navegador (YouTube no lo permite). " +
      "yt-dlp es un programa gratuito que sí puede, y los guarda en la misma carpeta y formato."),
  );
  const list = el("ul", "small", "");
  for (const x of external) list.append(el("li", "", `${x.title}${x.reason ? ` — ${x.reason}` : ""}`));
  box.append(list);

  // Lo más fácil: el archivo de doble clic. En la carpeta elegida ya está guardado;
  // en Descargas (o si la carpeta no lo admitió) se guarda con un botón.
  const name = DownskoolYtDlp.YTDLP_BAT_NAME;
  const pending = bats.saved.length ? [] : courseBatches(external, job, !!destDir);
  if (bats.saved.length || pending.length) {
    const several = (bats.saved.length || pending.length) > 1;
    box.append(el("h3", "", "Lo más fácil: con doble clic"));
    if (bats.saved.length) {
      box.append(el("p", "", `En la carpeta ${several ? "de cada curso" : "del curso"} hay un archivo llamado «${name}». ` +
        "Haz doble clic en él y los videos se descargan solos, junto a las demás lecciones."));
    } else {
      if (bats.error) box.append(el("p", "muted small", `No se pudo guardar el archivo en la carpeta del curso (${bats.error}). Guárdalo con este botón: irá a tu carpeta de Descargas y bajará los videos igualmente en la carpeta del curso.`));
      else box.append(el("p", "", `Guarda este archivo en la carpeta ${several ? "de cada curso" : "del curso"} y haz doble clic en él: los videos se descargan solos, junto a las demás lecciones.`));
      for (const bat of pending) {
        const course = bat.folder.replace(/\/+$/, "").split("/").pop();
        const btn = el("button", "bat", several ? `Guardar el archivo de «${course}»` : `Guardar «${name}»`);
        btn.addEventListener("click", async () => {
          const url = URL.createObjectURL(new Blob([bat.text], { type: "application/octet-stream" }));
          setTimeout(() => URL.revokeObjectURL(url), 60000);
          try {
            const id = await chrome.downloads.download({ url, filename: `${bat.folder}${name}`, conflictAction: "overwrite" });
            // El navegador pide confirmación para este tipo de archivo: hasta entonces no está guardado.
            btn.textContent = "Si el navegador pregunta, elige «Conservar»…";
            const listener = (delta) => {
              if (delta.id !== id || !delta.state) return;
              if (delta.state.current === "complete") btn.textContent = `Guardado en Descargas › ${bat.folder}`;
              else if (delta.state.current === "interrupted") btn.textContent = "No se guardó: pulsa para intentarlo otra vez";
              else return;
              chrome.downloads.onChanged.removeListener(listener);
            };
            chrome.downloads.onChanged.addListener(listener);
            searchDownloads({ id }).then(([item]) => item && listener({ id, state: { current: item.state } })).catch(() => {});
          } catch (err) {
            btn.textContent = `No se pudo guardar (${err.message})`;
          }
        });
        box.append(btn);
      }
    }
    box.append(el("p", "muted small", "Es un archivo de comandos creado por downskool con las mismas líneas de abajo. " +
      "Si el navegador avisa de que ese tipo de archivo puede ser peligroso, elige «Conservar»; si Windows pregunta al abrirlo, elige «Ejecutar». " +
      "La primera vez se ofrece a instalar yt-dlp."));
    const included = bats.saved.length ? bats.count : pending.reduce((sum, bat) => sum + bat.count, 0);
    const left = external.filter((x) => x.folder).length - included;
    if (left) box.append(el("p", "muted small", `${left} enlace(s) no van en el archivo porque no parecen direcciones normales: usa las líneas de abajo.`));
    box.append(el("h2", "", "O hazlo a mano"));
  }
  if (omitted) {
    box.append(el("p", "muted small", `${omitted} de estos videos no tiene(n) línea para copiar: su enlace o su nombre lleva símbolos que una terminal podría interpretar. Ábrelo(s) desde la lección en Skool.`));
  }
  if (!commands.length) return;
  if (ON_WINDOWS) {
    box.append(
      el("h3", "", "1. Instálalo (solo la primera vez)"),
      el("p", "muted small", "En el Símbolo del sistema. Después ciérralo y ábrelo de nuevo."),
      codeBlock(DownskoolYtDlp.YTDLP_INSTALL.join("\n")),
      el("h3", "", "2. Copia y pega esto en el Símbolo del sistema"),
      codeBlock(commands.join("\n")));
  } else {
    box.append(
      el("h3", "", "1. Instala yt-dlp y FFmpeg (solo la primera vez)"),
      el("p", "muted small", "Con el gestor de paquetes de tu sistema; las instrucciones están en github.com/yt-dlp/yt-dlp."),
      el("h3", "", "2. Copia y pega esto en la Terminal"),
      codeBlock(commands.join("\n")));
  }
}

// ---------- índice del curso ----------

const escapeRegex = (text) => String(text).replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/**
 * ¿Ya está ese archivo en el destino? Devuelve su ruta (relativa al destino) o null.
 * En la carpeta elegida se mira directamente, y un archivo vacío no cuenta (es el
 * resto de una descarga cortada). En Descargas se consulta el historial de
 * descargas del navegador, que sabe si el archivo sigue en su sitio.
 * @param {string} relative
 * @param {{ anyExtension?: boolean, inDownloads?: boolean, taken?: Set<string> }} [options]
 *   anyExtension: `relative` no lleva extensión y vale el archivo que la tenga (p. ej.
 *   un adjunto cuyo tipo no se sabía). inDownloads: mirar en Descargas aunque haya
 *   una carpeta elegida (ahí acaban los adjuntos que su servidor no deja guardar en ella).
 *   taken: nombres (en minúsculas) que no cuentan, porque son de otro archivo.
 */
async function existingFile(relative, { anyExtension = false, inDownloads = !destDir, taken = null } = {}) {
  const cut = relative.lastIndexOf("/") + 1;
  const folder = relative.slice(0, cut);
  const name = relative.slice(cut);
  // Hay sistemas que guardan "á" como "a" + tilde. El archivo se busca con el nombre
  // tal cual se escribió y, si no, en sus otras formas; al comparar, todo va en la misma.
  const wanted = name.normalize("NFC");
  const forms = [...new Set([name, wanted, name.normalize("NFD")])];
  const matches = (found) => {
    const candidate = String(found).normalize("NFC");
    if (taken && taken.has(candidate.toLowerCase())) return false;
    return candidate === wanted || (anyExtension && candidate.startsWith(`${wanted}.`) && /^\.[A-Za-z0-9]{1,12}$/.test(candidate.slice(wanted.length)));
  };
  if (!inDownloads) {
    try {
      let dir = destDir;
      for (const part of folder.split("/").filter(Boolean)) dir = await dir.getDirectoryHandle(part);
      if (!anyExtension) {
        if (!matches(name)) return null;
        for (const form of forms) {
          const handle = await dir.getFileHandle(form).catch(() => null);
          if (handle && (await handle.getFile()).size > 0) return folder + form;
        }
        return null;
      }
      for await (const [candidate, handle] of dir.entries()) {
        if (handle.kind === "file" && matches(candidate) && (await handle.getFile()).size > 0) return folder + candidate;
      }
    } catch { /* no existe la carpeta o el archivo */ }
    return null;
  }
  // El historial guarda la ruta completa. Se busca esa ruta exacta, desde la carpeta
  // de Descargas: buscar solo por el final daría por bueno un archivo de otra
  // subcarpeta (p. ej. la que se usaba antes de cambiar el destino). Sin saber
  // dónde está Descargas no se puede asegurar: se toma como que no está.
  await historyReady();
  // Al escribir el índice final no se hace la prueba de la carpeta: se usa lo que se
  // sepa. En cualquier otro momento, cancelar no espera a esa prueba.
  const root = finishing
    ? await downloadsRoot({ probe: false })
    : await Promise.race([downloadsRoot(), whenCancelled.then(() => null)]);
  if (cancelled() && !finishing) throw cancelError();
  if (!root) return null;
  const before = [...root.split(/[\\/]/), ...folder.split("/").filter(Boolean)].map(escapeRegex).join("[\\\\/]");
  const found = await searchDownloads({
    filenameRegex: `^${before}[\\\\/](${forms.map(escapeRegex).join("|")})${anyExtension ? "(\\.[A-Za-z0-9]{1,12})?" : ""}$`,
    exists: true,
    state: "complete",
  }).catch(() => []);
  for (const item of found) {
    const candidate = String(item.filename || "").split(/[\\/]/).pop();
    if (item.exists !== false && item.fileSize !== 0 && matches(candidate)) return folder + candidate;
  }
  return null;
}

// El historial no vigila si los archivos siguen en disco: lo comprueba cuando se
// le consulta, y el resultado llega un momento después. El navegador hace esa
// comprobación como mucho cada 10 segundos (compara segundos enteros: hacen falta
// 11 de diferencia). Antes de fiarse del historial se espera a que haya pasado
// ese plazo desde la última consulta, se le consulta y se espera a que dejen de
// llegar avisos de archivos que ya no están: así no se da por descargado uno
// que se borró.
const HISTORY_CHECK_EVERY = 11000;
const pause = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
let historyCheck = null;
let historyDone = false;
function historyChecked() {
  historyCheck ||= (async () => {
    // La hora anotada puede ir hasta 1,5 s por detrás de la consulta real.
    const last = Math.max(lastSearchAt, (await previousSearch) + 1500);
    const wait = last + HISTORY_CHECK_EVERY + 500 - Date.now();
    if (wait > 0) await pause(Math.min(wait, HISTORY_CHECK_EVERY + 2000));
    let news = 0;
    const listener = (delta) => {
      if (delta.exists) news = Date.now();
    };
    chrome.downloads.onChanged.addListener(listener);
    const start = Date.now();
    await searchDownloads({ limit: 1 }).catch(() => []);
    do await pause(200);
    while (Date.now() - start < 600 || (Date.now() - news < 600 && Date.now() - start < 6000));
    chrome.downloads.onChanged.removeListener(listener);
    historyDone = true;
  })();
  return historyCheck;
}

const whenCancelled = new Promise((resolve) => control.aborter.signal.addEventListener("abort", resolve, { once: true }));

// Espera a historyChecked, pero si se cancela no hace esperar: corta ahí. Al
// escribir el índice final tampoco se espera: para enlazar lo que ya había basta
// con lo que el historial sepa en ese momento.
async function historyReady() {
  if (historyDone || finishing) return;
  if (!cancelled()) await Promise.race([historyChecked(), whenCancelled]);
  if (cancelled() && !finishing) throw cancelError();
}

// Archivos de una lección que ya están en el destino (de otra descarga).
async function existingFiles(base) {
  const found = [];
  for (const ext of ["mp4", "m4a", "mp3", "wav", "md"]) {
    const file = await existingFile(`${base}.${ext}`);
    if (file) found.push(file);
  }
  // Y su transcripción, en el formato que fuera.
  for (const format of Object.keys(DownskoolCaptions.TRANSCRIPT_FORMATS)) {
    const file = await existingFile(DownskoolCaptions.transcriptPath(base, format));
    if (file) found.push(file);
  }
  return found;
}

// Adjuntos de una lección que ya están en su carpeta (solo con una carpeta por
// lección en la carpeta elegida, que es donde se puede mirar qué hay): todo lo
// que no sea su video, su texto o una imagen del texto.
async function existingAttachments(base) {
  if (!destDir || !lessonFolders) return [];
  const cut = base.lastIndexOf("/") + 1;
  const folder = base.slice(0, cut);
  const own = base.slice(cut);
  const found = [];
  try {
    let dir = destDir;
    for (const part of folder.split("/").filter(Boolean)) dir = await dir.getDirectoryHandle(part);
    // El video y el texto de la lección, también con el nombre simplificado que se
    // usa cuando el sistema no admite el original.
    const owners = [...new Set([own, ...asciiFallbacks(base).map((path) => path.split("/").pop())])];
    const mine = (name) => owners.some((owner) => name.startsWith(`${owner}.`) || name.startsWith(`${owner} (`) ||
      name.startsWith(`${owner} - transcripción`) || name.startsWith(`${owner} - transcripcion`));
    for await (const [name, handle] of dir.entries()) {
      if (handle.kind !== "file" || mine(name) || /^imagen \d+( \(\d+\))?\./.test(name)) continue;
      // Ni archivos del sistema (.DS_Store, desktop.ini) ni nada que downskool no guardaría.
      if (DownskoolAttachments.isJunk(name) || !DownskoolAttachments.isSafeName(name)) continue;
      if ((await handle.getFile()).size > 0) found.push(folder + name);
    }
  } catch { /* la carpeta de la lección no existe */ }
  return found.sort();
}

/**
 * Escribe, en la carpeta de cada curso, "00 - Índice.md" y, si se pidió,
 * "00 - Texto completo.md". Reemplazan a los de una descarga anterior.
 * @param {object} job
 * @param {Map<string, string>} folders  carpeta de cada curso, por título.
 * @param {object[]} results  resultado de cada elemento de la cola.
 * @returns {Promise<string[]>} avisos para el resumen final.
 */
const MEDIA_EXT = /\.(mp4|m4a|mp3|wav|ts)$/i;

// Identifica una lección dentro de un trabajo (dos cursos pueden repetir identificador).
const lessonKey = (course, lessonId) => `${course || ""}\u0001${lessonId || ""}`;

// Las lecciones de un curso (de outline), con lo que pasó en esta descarga y lo
// que ya estuviera en la carpeta, listas para el índice y el texto completo.
async function courseEntries(job, title, outline, folder, results, allowFetch) {
  const entries = [];
  let reachable = true; // si Skool deja de contestar, no se le sigue preguntando
  for (const lesson of outline.lessons) {
    const at = job.items.findIndex((item) => item.lessonId === lesson.lessonId && (item.course || job.course || "") === title);
    // Al reintentar, las lecciones que no se repiten conservan lo que pasó antes.
    const before = job.carried && job.carried.results[lessonKey(title, lesson.lessonId)];
    const result = at >= 0 ? results[at] : before || null;
    const base = lessonPath(lesson, folder);
    const files = result ? [...result.files] : [];
    const attachments = result ? [...result.attachments] : [];
    const add = (list, more) => {
      for (const file of more) if (!list.includes(file)) list.push(file);
    };
    // ¿Se revisó la lección entera en esta descarga? No si no estaba en la cola, si
    // no se pudo abrir, o si se canceló antes de mirar su texto y sus adjuntos.
    const reviewed = !!result && !!result.reviewed;
    // Lo no revisado conserva lo que guardó el intento anterior (al reintentar) y lo
    // que ya hubiera en la carpeta. Y si no quedó un medio (es de YouTube o falló),
    // se enlaza el que ya hubiera de una descarga anterior.
    const prior = at >= 0 ? job.items[at].prior : null;
    if (!reviewed && prior) {
      add(files, prior.files);
      add(attachments, prior.saved.filter((entry) => !entry.downloads && !entry.key.startsWith("img:")).map((entry) => entry.path));
    }
    if (!reviewed || !files.some((file) => MEDIA_EXT.test(file))) add(files, await existingFiles(base));
    if (!reviewed) add(attachments, await existingAttachments(base));
    // Para el texto completo hace falta el de todas las lecciones, no solo las de
    // esta descarga: las que falten se piden a Skool (salvo que se cancelara).
    let text = result ? result.text : null;
    if (!text && job.fullText && allowFetch && reachable && lesson.lessonId) {
      const got = await fetchLesson(job, { lessonId: lesson.lessonId, courseUrl: outline.url }).catch((err) => {
        if (err.unreachable) reachable = false;
        return null;
      });
      text = got ? got.text : null;
    }
    entries.push({
      ...lesson,
      state: result ? result.state : "skipped",
      files: files.filter((file) => file.startsWith(folder)).map((file) => file.slice(folder.length)),
      attachments: attachments.filter((file) => file.startsWith(folder)).map((file) => file.slice(folder.length)),
      link: result ? result.link : "",
      error: result ? result.error : "",
      note: result ? result.note : "",
      text,
    });
  }
  return entries;
}

/**
 * Escribe, en la carpeta de cada curso, "00 - Índice.md" y, si se pidió,
 * "00 - Texto completo.md". Reemplazan a los de una descarga anterior.
 * @returns {Promise<string[]>} avisos para el resumen final.
 */
async function writeCourseDocs(job, folders, results) {
  const allowFetch = !cancelled(); // tras cancelar no se pide nada más a Skool
  let indexDocs = 0, textDocs = 0;
  const failed = [];
  for (const [title, folder] of folders) {
    const outline = job.outlines && job.outlines[title];
    if (!outline || !outline.lessons || !outline.lessons.length) continue;
    try {
      const entries = await courseEntries(job, title, outline, folder, results, allowFetch);
      const course = { title, url: outline.url, date: new Date().toLocaleDateString("es") };
      if (job.index) {
        await saveBlob([DownskoolIndex.indexMarkdown(course, entries)], `${folder}00 - Índice.md`, MARKDOWN, { overwrite: true });
        indexDocs++;
      }
      if (job.fullText) {
        const text = DownskoolIndex.fullTextMarkdown(course, entries, DownskoolText.lessonSection);
        if (text) {
          await saveBlob([text], `${folder}00 - Texto completo.md`, MARKDOWN, { overwrite: true });
          textDocs++;
        }
      }
    } catch (err) {
      failed.push(`«${title}» (${err.message})`);
    }
  }
  const notes = [];
  if (indexDocs) notes.push(indexDocs > 1 ? "índices de los cursos creados" : "índice del curso creado");
  if (textDocs) notes.push(textDocs > 1 ? "texto completo de cada curso creado" : "texto completo creado");
  if (failed.length) notes.push(`no se pudieron crear algunos índices: ${failed.join("; ")}`);
  return notes;
}

// ---------- cola ----------

// Varios cursos: pide a la pestaña de Skool las lecciones de cada uno.
// Devuelve los elementos de la cola y los cursos que no se pudieron usar.
async function readCourses(job) {
  const items = [];
  const skipped = [];
  const outlines = {};
  const used = new Set(); // dos cursos con el mismo nombre se distinguen: "Curso (2)"
  for (const [n, course] of job.courses.entries()) {
    status(`Leyendo cursos… ${n + 1} de ${job.courses.length}: ${course.title}`);
    // (Abrir un curso son varias páginas: se le da más tiempo.)
    const data = await askSkool(job, {
      type: "open-course", urls: course.urls, id: course.id, title: course.title,
    }, TIMING.ask * 2);
    if (!data || !data.lessons || !data.lessons.length) {
      skipped.push({
        title: course.title,
        error: data ? data.error || "no tiene lecciones" : "no se pudo leer; recarga la página de Skool (F5) e inténtalo de nuevo",
      });
      continue;
    }
    const base = data.course || course.title;
    let title = base;
    for (let n = 2; used.has(title.toLowerCase()); n++) title = `${base} (${n})`;
    const found = DownskoolLessons.courseItems(data.lessons, { text: !!(job.text || job.attachments), course: title, courseUrl: data.url });
    if (found.length) {
      used.add(title.toLowerCase());
      items.push(...found);
      outlines[title] = { url: data.url, lessons: DownskoolLessons.outlineOf(data.lessons) };
    } else {
      skipped.push({ title: course.title, error: "no tiene lecciones que puedas descargar" });
    }
  }
  return { items, skipped, outlines };
}

// La pestaña de Skool de la que salió el trabajo puede haberse cerrado (es lo más
// común cuando algo falla y se reintenta): vale cualquier otra pestaña de Skool.
async function skoolTab(tabId) {
  const onSkool = (tab) => /^https:\/\/([^/]+\.)?skool\.com\//.test((tab && tab.url) || "");
  if (Number.isInteger(tabId) && (await chrome.tabs.get(tabId).then(onSkool, () => false))) return tabId;
  const others = (await chrome.tabs.query({ url: "https://*.skool.com/*" }).catch(() => [])).filter(onSkool);
  return others.length ? others[0].id : tabId;
}

async function main() {
  const asked = new URLSearchParams(location.search).get("job") || "";
  const jobId = /^job:\d+$/.test(asked) ? asked : "";
  const job = jobId && (await chrome.storage.session.get(jobId))[jobId];
  // (La lista se borra al terminar. Mientras tanto se conserva, para poder recargar la
  // página; está en la memoria de la sesión, que se vacía al cerrar el navegador.)
  if (!job) throw new Error("No se encontró la lista de descargas. Vuelve a intentarlo desde el panel.");
  job.format = FORMAT_LABEL[job.format] ? job.format : "mp4";
  job.quality = job.quality || "best";
  job.transcriptFormat = DownskoolCaptions.transcriptFormat(job.transcriptFormat);
  // Otra pestaña solo sirve si cada lección lleva la dirección de su curso.
  canSwitch = !!job.courses || (job.items || []).every((item) => !item.lessonId || lessonCourseUrl(job, item));
  if (canSwitch) job.tabId = await skoolTab(job.tabId);
  // Que el navegador no ponga en reposo esta pestaña ni la de Skool mientras dura.
  sleepAgain = stayAwake(job);
  watchProgress();
  lessonFolders = !!job.lessonFolders;
  if (job.courses) {
    $("name").textContent = `${job.courses.length} curso(s)`;
    const read = await readCourses(job);
    job.items = read.items;
    job.skipped = read.skipped;
    job.outlines = read.outlines;
    if (!job.items.length) {
      throw new Error(`no hay nada que descargar. ${read.skipped.map((c) => `${c.title}: ${c.error}`).join(" · ")}`);
    }
    const count = new Set(job.items.map((item) => item.course)).size;
    job.title = count === 1 ? job.items[0].course : `${count} cursos`;
  }
  const total = job.items.length;
  const parallel = Math.min(3, Math.max(1, Number(job.parallel) || 1), total);
  // El índice solo aplica a descargas de curso (hay un mapa de lecciones).
  const makesIndex = !!(job.outlines && Object.keys(job.outlines).length);
  // Varios cursos a la vez: cada lección trae su curso (item.course).
  const courses = [...new Set(job.items.map((item) => item.course || job.course || ""))];

  $("name").textContent = job.title || job.course || job.items[0].title;
  $("options").textContent = `Formato: ${FORMAT_LABEL[job.format]}` +
    (AUDIO_ONLY.has(job.format) ? " (solo audio)" : ` · Calidad: ${job.quality === "best" ? "máxima" : `${job.quality}p`}`) +
    (job.text ? " · Con el texto de cada lección" : "") +
    (job.attachments ? " · Con adjuntos" : "") +
    (makesIndex && job.index ? " · Con índice" : "") +
    (job.transcript ? ` · Con transcripción (.${job.transcriptFormat})` : "") +
    (job.skipExisting ? " · Saltando lo ya descargado" : "") +
    (parallel > 1 ? ` · ${parallel} a la vez` : "");
  document.title = `downskool · ${$("name").textContent}`;

  // Una lista numerada por curso.
  let list = null, listCourse = null;
  const rows = job.items.map((item) => {
    const course = item.course || "";
    if (!list || course !== listCourse) {
      if (course) $("queue").append(el("h3", "", course));
      list = document.createElement("ol");
      $("queue").append(list);
      listCourse = course;
    }
    const state = el("span", "muted", "en espera");
    const li = document.createElement("li");
    li.append(el("span", "", item.title), " ", state);
    list.append(li);
    return state;
  });

  // Destino: la carpeta elegida, o [subcarpeta/] dentro de Descargas. Luego, Curso/.
  const dest = DownskoolDest.parseDest(job.dest);
  destDir = await openDestination(dest);
  destPath = destDir ? dest.target : "";
  // Dentro, si se pidió, la carpeta de la comunidad, que agrupa sus cursos.
  const community = job.community ? safeName(job.community, false) : "";
  // ("video" es el nombre que queda cuando no hay ninguno utilizable.)
  const root = [destDir ? "" : dest.subdir, community === "video" ? "" : community].filter(Boolean).join("/");
  // Una carpeta por curso. Dos títulos distintos pueden dar el mismo nombre de
  // carpeta (p. ej. "Curso A" y "Curso A?"): el segundo pasa a ser "Curso A (2)".
  // Al reintentar se conservan las carpetas de la primera vez (job.folders).
  const courseFolder = new Map(Object.entries(job.folders || {}));
  for (const title of courses) {
    if (!title || courseFolder.has(title)) continue;
    const taken = new Set([...courseFolder.values()].map((name) => name.toLowerCase()));
    let name = safeName(title);
    for (let n = 2; taken.has(name.toLowerCase()); n++) name = `${safeName(title)} (${n})`;
    courseFolder.set(title, name);
  }
  const folderOf = (item) => [root, courseFolder.get(item.course || job.course || "")]
    .filter(Boolean).map((part) => `${part}/`).join("");
  const place = (destDir ? destPath : "tu carpeta de descargas") + (root ? ` › ${root.split("/").join(" › ")}` : "");
  // Carpeta del curso de una lección ("" si es un video suelto, que no tiene).
  const courseDir = (item) => (courseFolder.get(item.course || job.course || "") ? folderOf(item) : "");

  // Dos lecciones distintas con la misma ruta (mismo título y número) no pueden
  // usar "ya está descargado": la segunda se saltaría al terminar la primera.
  const bases = job.items.map((item) => lessonPath(item, folderOf(item)).toLowerCase());
  const shared = new Set(bases.filter((base, i) => bases.indexOf(base) !== i));

  // ok: lecciones con algo nuevo guardado; kept: las que ya estaban descargadas.
  // unread: el video ya estaba, pero no se pudo abrir la lección para su texto y adjuntos.
  // transcripts: transcripciones guardadas; noSubtitles: videos sin subtítulos (no hay
  // de dónde sacarla); transcriptFailed: las que fallaron al bajarse.
  const stats = { ok: 0, kept: 0, failed: 0, empty: 0, cancelled: 0, missed: 0, unread: 0, transcripts: 0, noSubtitles: 0, transcriptFailed: 0 };
  // Qué pasó con cada elemento, para el índice del curso y para reintentar.
  // reviewed: se abrió la lección y se miraron su texto y sus adjuntos (si se pedían).
  const results = job.items.map(() => ({
    state: "cancelled", files: [], attachments: [], saved: [], missed: 0, unread: false, reviewed: false, transcriptFailed: false,
    note: "", link: "", error: "", text: null,
  }));
  const external = [];
  // Posición de cada lección en la descarga original (al reintentar, la que tenía).
  const orderOf = (i) => (Number.isInteger(job.items[i].order) ? job.items[i].order : i);
  const progress = new Array(total).fill(0);
  let finished = 0;
  const refresh = () => {
    lastProgress = Date.now();
    $("bar").value = progress.reduce((sum, p) => sum + p, 0) / total;
    if (!cancelled()) status(`${control.waiting ? "En pausa" : "Descargando…"} ${finished} de ${total} lección(es) terminadas`);
  };

  async function runItem(i) {
    const item = job.items[i];
    const row = rows[i];
    const show = (text, className) => {
      lastProgress = Date.now();
      row.textContent = text;
      row.className = className;
    };
    const base = lessonPath(item, folderOf(item));
    const result = results[i];
    // Saltar lo que ya esté. No con un video suelto (su nombre es el título de la
    // página, que puede repetirse) ni con dos lecciones que comparten ruta.
    const skip = !!job.skipExisting && item.kind !== "url" && !item.noSkip && !shared.has(base.toLowerCase());
    // Al reintentar: lo que el intento anterior sí guardó de esta lección (rutas
    // reales). No se vuelve a bajar, aunque no se esté saltando lo ya descargado.
    const prior = item.prior || { files: [], saved: [] };
    // (El .md de la transcripción no es el texto de la lección.)
    const priorText = prior.files.find((file) => /\.md$/i.test(file) && !/ - transcripci[oó]n( \(\d+\))?\.md$/i.test(file));
    // La transcripción depende de abrir la lección solo si el video es el propio de
    // Skool: la de un video suelto sale de su lista, y uno de YouTube no la trae.
    const transcriptNeedsLesson = !!job.transcript && item.kind !== "url" && !(item.source === "YouTube" && isYouTube(item.videoLink));
    const notes = []; // lo guardado además del video; se añade al estado de la fila
    const extra = () => (notes.length ? ` · ${notes.join(" · ")}` : "");
    try {
      await checkpoint();
      show(skip || item.prior ? "comprobando si ya está descargada…" : "buscando video…", "muted");
      // ¿El video ya está? (en el formato pedido ahora). Primero, el que guardó el
      // intento anterior; después, por su nombre: el normal o el simplificado que
      // se usa cuando el sistema no admite el original.
      let have = null;
      if (!item.textOnly) {
        const video = `${base}.${job.format}`;
        const candidates = [
          // (también el que quedó sin convertir, en .ts)
          ...prior.files.filter((file) => file.toLowerCase().endsWith(`.${job.format}`) || /\.ts$/i.test(file)),
          ...(skip ? [video, ...asciiFallbacks(video)] : []),
        ];
        for (const candidate of candidates) {
          have = await existingFile(candidate);
          if (have) break;
        }
      }
      await checkpoint();
      show("buscando video…", "muted");
      let lesson = null, lessonError = null;
      // Si ya está y no hay que guardar nada más de la lección, ni siquiera se abre.
      if (item.lessonId && (!have || job.text || job.attachments || transcriptNeedsLesson)) {
        try {
          lesson = await fetchLesson(job, item);
        } catch (err) {
          lessonError = err;
        }
      }
      await checkpoint();
      if (lesson) result.text = lesson.text || null;
      // No se pudo abrir la lección y había que guardar su texto o sus adjuntos.
      const unread = !!lessonError && !!(job.text || job.attachments || transcriptNeedsLesson);
      const pending = [job.text && "el texto", job.attachments && "los adjuntos", transcriptNeedsLesson && "la transcripción"].filter(Boolean).join(" ni ");
      if (have && unread) {
        // El video está, pero lo demás quedó sin revisar: no es un "ya estaba" limpio.
        result.files.unshift(have);
        result.state = "saved";
        result.unread = true;
        result.note = `no se pudo revisar ${pending} en esta descarga`;
        stats.unread++;
        show(`✓ el video ya estaba · ✗ no se pudo revisar ${pending} (${lessonError.message})`, "err");
        return;
      }

      // Adjuntos e imágenes primero: el texto enlaza los que se hayan guardado.
      let local;
      let fresh = false; // ¿se guardó algo que no estuviera ya?

      // Transcripción: los subtítulos que trae el video (`hls` es su lista, o "" si el
      // video no es de ese tipo). Se guarda antes de bajar el video: son pocas
      // peticiones, y el enlace del video puede caducar durante una descarga larga.
      const transcribe = async (hls) => {
        if (!job.transcript) return;
        const target = DownskoolCaptions.transcriptPath(base, job.transcriptFormat);
        // Nombres con los que pudo quedar: el normal o el simplificado (si el sistema
        // no admite el original), y con " (1)" si ya había un archivo con ese nombre.
        const names = [target, ...asciiFallbacks(target)];
        const numbered = (path, n) => `${path.slice(0, path.lastIndexOf("."))} (${n})${path.slice(path.lastIndexOf("."))}`;
        const looksLike = (file) => names.some((path) => {
          const dot = path.lastIndexOf(".");
          return new RegExp(`^${escapeRegex(path.slice(0, dot))}( \\(\\d+\\))?${escapeRegex(path.slice(dot))}$`, "i").test(file);
        });
        // Un adjunto de la lección puede llamarse igual: ese no es la transcripción.
        const attached = new Set([...result.attachments, ...result.saved.map((entry) => entry.path)].map((path) => path.toLowerCase()));
        const found = async (path) => {
          const file = await existingFile(path);
          return file && !attached.has(file.toLowerCase()) ? file : null;
        };
        try {
          // La que guardó el intento anterior (al reintentar) o la que ya estuviera.
          let had = null;
          for (const before of prior.files.filter((file) => looksLike(file))) had = had || (await found(before));
          if (!had && skip) {
            for (const path of names) {
              had = (await found(path)) || (await found(numbered(path, 1))) || (await found(numbered(path, 2)));
              if (had) break;
            }
          }
          if (had) {
            result.files.push(had);
            notes.push("transcripción que ya estaba");
            return;
          }
          const saved = hls ? await saveTranscript(hls, target, job, item.title) : null;
          if (saved) {
            result.files.push(saved);
            fresh = true;
            stats.transcripts++;
            notes.push("transcripción guardada");
          } else {
            stats.noSubtitles++;
            notes.push("sin subtítulos (no hay transcripción)");
          }
        } catch (err) {
          if (err.cancelled) throw err;
          result.transcriptFailed = true;
          stats.transcriptFailed++;
          notes.push(`no se pudo guardar la transcripción (${err.message})`);
        }
      };
      // La lista HLS del video cuando no hace falta resolver la fuente (el video ya está).
      const hlsOf = () => (item.kind === "url"
        ? (item.type === "hls" ? item.url : "")
        : (lesson && (lesson.urls || []).find((u) => /\.m3u8/i.test(u))) || "");
      if (job.attachments && lesson) {
        show("bajando adjuntos…", "muted");
        const extras = await saveExtras(job, item, lesson, base, result, skip, prior.saved);
        local = extras.local;
        fresh = extras.saved > 0 || extras.brought > 0;
        result.missed = extras.missed.length;
        if (extras.saved) notes.push(`${extras.saved} adjunto(s)`);
        if (extras.kept) notes.push(`${extras.kept} adjunto(s) que ya estaban`);
        if (extras.brought) notes.push(`${extras.brought} adjunto(s) traído(s) de Descargas a la carpeta` +
          (extras.duplicated ? ` (${extras.duplicated} sigue(n) también en Descargas: no se pudo borrar la copia)` : ""));
        if (extras.elsewhere) notes.push(`${extras.elsewhere} adjunto(s) en tu carpeta de Descargas (su servidor no dejó guardarlos en la carpeta elegida)`);
        if (extras.missed.length) {
          stats.missed += extras.missed.length;
          notes.push(`${extras.missed.length} adjunto(s) sin descargar: ${extras.missed.join("; ")}`);
        }
      }
      let textSaved = false;
      if (job.text && item.lessonId && (lesson || !have)) {
        try {
          if (!lesson) throw lessonError;
          // Al saltar lo ya descargado (o al reintentar, el que guardó el intento
          // anterior), el texto se reemplaza: no se duplica.
          const textBase = priorText ? priorText.slice(0, -3) : base;
          const replace = skip || !!priorText;
          const was = replace && !!(await existingFile(`${textBase}.md`));
          const file = await saveLessonText(item, lesson, textBase, local, replace);
          if (file) {
            result.files.push(file);
            textSaved = true;
            if (!was) fresh = true;
            notes.unshift(was ? "texto actualizado" : "texto guardado");
          }
        } catch (err) {
          if (err.cancelled) throw err;
          notes.unshift(`no se pudo guardar el texto (${err.message})`);
        }
      }
      if (unread && job.attachments) notes.push("no se pudieron revisar los adjuntos");
      result.reviewed = !unread;
      if (have) await transcribe(hlsOf());
      if (have) {
        // El video ya estaba: no se vuelve a bajar. (Sin convertir puede ser dos
        // archivos, video y audio: el índice conserva los dos.)
        if (/\.ts$/i.test(have)) result.files.unshift(...prior.files.filter((file) => /\.ts$/i.test(file) && file !== have));
        result.files.unshift(have);
        result.state = "saved";
        show(`✓ ya estaba descargada${extra()}`, result.transcriptFailed ? "err" : "ok");
        if (fresh) stats.ok++;
        else stats.kept++;
        return;
      }
      const src = await resolveSource(job, item, lesson, lessonError);
      if (!src) {
        // Lección sin video: cuenta si se guardó su texto o algún adjunto.
        const done = textSaved || result.attachments.length > 0;
        // Nada que guardar de lo que se pidió (video, texto, adjuntos).
        const nothing = `— sin video${job.text ? " ni texto" : ""}${job.attachments ? " ni adjuntos" : ""}`;
        show(done ? `✓ ${notes.join(" · ")} (no tiene video)` : notes.length ? `— sin video${extra()}` : nothing, done ? "ok" : "muted");
        result.state = done ? "saved" : "empty";
        // Si todo lo suyo ya estaba (solo se actualizó el texto), cuenta como "ya estaba".
        if (done && fresh) stats.ok++;
        else if (done) stats.kept++;
        else stats.empty++;
        return;
      }
      if (src.type === "external") {
        external.push({ index: orderOf(i), title: item.title, url: src.url, output: base, reason: "", folder: courseDir(item) });
        show(`→ con yt-dlp (abajo)${extra()}`, unread ? "err" : "muted");
        result.state = "external";
        result.link = src.url;
        if (unread) {
          result.unread = true;
          stats.unread++;
        }
        return;
      }
      await transcribe(src.type === "hls" ? src.url : "");
      show("descargando…", "muted");
      const { note, files } = await processItem(src, base, job, (p, text) => {
        progress[i] = Math.min(1, p);
        show(`descargando… ${text}`, "muted");
        refresh();
      });
      result.files.unshift(...files); // el video, antes que el texto
      result.note = note || "";
      result.state = "saved";
      if (unread) {
        // El video se bajó, pero su texto o sus adjuntos quedaron sin revisar.
        result.unread = true;
        stats.unread++;
      }
      show(`✓ ${note || "listo"}${extra()}`, unread || result.transcriptFailed ? "err" : "ok");
      stats.ok++;
    } catch (err) {
      if (err.cancelled || cancelled()) {
        show(`— cancelado${extra()}`, "muted");
        result.state = "cancelled";
        stats.cancelled++;
        return;
      }
      result.error = err.message;
      // Si había un enlace externo (Vimeo, Loom...), yt-dlp puede intentarlo.
      const link = err.link || item.videoLink;
      if (link && /^https?:/.test(link)) {
        external.push({ index: orderOf(i), title: item.title, url: link, output: base, reason: err.message, folder: courseDir(item) });
        show(`✗ ${err.message} → prueba con yt-dlp (abajo)${extra()}`, "err");
        result.state = "external";
        result.link = link;
      } else {
        show(`✗ ${err.message}${extra()}`, "err");
        result.state = "failed";
        stats.failed++;
      }
    }
  }

  // Controles: pausar/reanudar y cancelar.
  const pause = (on) => {
    setPaused(on);
    $("pause").textContent = control.waiting ? "Reanudar" : "Pausar";
    if (!control.waiting && noticeKind() === "skool") notice("skool", "");
    touch();
    refresh();
  };
  $("pause").onclick = () => pause(!control.waiting);
  // La pestaña de Skool dejó de contestar: mejor parar y avisar que dar por fallado el resto.
  pauseForSkool = () => {
    pause(true);
    notice("skool", "La pestaña de Skool no contesta (se cerró o no termina de cargar), así que la cola quedó en pausa. " +
      "Abre el curso en skool.com en otra pestaña y pulsa «Reanudar»: sigue donde se quedó.");
  };
  $("cancel").onclick = () => {
    cancelAll();
    $("pause").disabled = $("cancel").disabled = true;
    status("Cancelando…");
  };
  $("controls").hidden = false;
  refresh();
  // Cerrar la pestaña corta las descargas: pedir confirmación mientras duren.
  const confirmLeave = (event) => {
    event.preventDefault();
    event.returnValue = "";
  };
  window.addEventListener("beforeunload", confirmLeave);

  // Varias lecciones a la vez: cada "trabajador" toma la siguiente de la cola.
  working = true; // desde aquí se vigila que la cola avance
  touch();
  let cursor = 0;
  const worker = async () => {
    while (cursor < total) {
      const i = cursor++;
      await runItem(i);
      progress[i] = 1;
      finished++;
      refresh();
    }
  };
  await Promise.all(Array.from({ length: parallel }, worker));

  // Al reintentar, siguen en la lista los de yt-dlp de la primera vez.
  const allExternal = [...((job.carried && job.carried.external) || []), ...external].sort((x, y) => x.index - y.index);

  // Índice y texto completo de cada curso. Se escribe también al cancelar, con lo
  // que se alcanzó a descargar; `finishing` deja que las escrituras pasen.
  working = false; // las descargas terminaron: el aviso de "no avanza" ya no aplica
  pauseForSkool = null;
  $("notice").hidden = true;
  let docNotes = [];
  if (makesIndex && (job.index || job.fullText)) {
    const wasCancelled = cancelled();
    finishing = true;
    status(wasCancelled ? "Guardando el índice de lo descargado…" : "Creando el índice…");
    try {
      const folders = new Map([...courseFolder].filter(([title]) => courses.includes(title))
        .map(([title, name]) => [title, `${[root, name].filter(Boolean).join("/")}/`]));
      docNotes = await writeCourseDocs(job, folders, results);
    } catch (err) {
      docNotes = [`no se pudo crear el índice (${err.message})`];
    } finally {
      finishing = false;
    }
  }
  // Archivo de doble clic para los videos de yt-dlp, en la carpeta de cada curso. Con
  // una carpeta elegida se guarda ahora; en Descargas, con un botón (el navegador
  // pide confirmación para ese tipo de archivo y no se puede esperar a eso).
  const bats = { saved: [], count: 0, error: "" };
  if (destDir && allExternal.length) {
    finishing = true;
    try {
      for (const bat of courseBatches(allExternal, job)) {
        bats.saved.push(await saveBlob([bat.text], `${bat.folder}${DownskoolYtDlp.YTDLP_BAT_NAME}`, "application/octet-stream", { overwrite: true }));
        bats.count += bat.count;
      }
    } catch (err) {
      bats.saved = [];
      bats.count = 0;
      bats.error = err.message;
    } finally {
      finishing = false;
    }
  }
  window.removeEventListener("beforeunload", confirmLeave);
  $("controls").hidden = true;
  working = false;
  $("notice").hidden = true;
  await sleepAgain();

  const where = place + (courses.length === 1 && courses[0] ? ` › ${courseFolder.get(courses[0])}/` : courses.length > 1 ? ` (${courses.length} cursos)` : "");
  const parts = [`${stats.ok} de ${total} descargado(s) en ${where}`];
  if (stats.kept) parts.push(`${stats.kept} ya estaba(n) descargada(s)`);
  if (allExternal.length) parts.push(`${allExternal.length} para bajar con yt-dlp (${bats.saved.length ? "con doble clic; " : ""}instrucciones abajo)`);
  if (stats.empty) parts.push(`${stats.empty} sin nada que descargar`);
  if (stats.failed) parts.push(`${stats.failed} con error (revisa la lista)`);
  if (stats.cancelled) parts.push(`${stats.cancelled} cancelado(s)`);
  if (stats.missed) parts.push(`${stats.missed} adjunto(s) sin descargar (revisa la lista)`);
  if (stats.unread) parts.push(`${stats.unread} sin revisar su texto o sus adjuntos (revisa la lista)`);
  if (stats.transcripts) parts.push(`${stats.transcripts} transcripción(es) guardada(s)`);
  if (stats.noSubtitles) parts.push(`${stats.noSubtitles} video(s) sin subtítulos (sin transcripción)`);
  if (stats.transcriptFailed) parts.push(`${stats.transcriptFailed} transcripción(es) con error (revisa la lista)`);
  const skipped = job.skipped || [];
  if (skipped.length) parts.push(`${skipped.length} curso(s) sin descargar: ${skipped.map((c) => `${c.title} (${c.error})`).join("; ")}`);
  parts.push(...docNotes);
  const allGood = stats.failed === 0 && stats.missed === 0 && stats.unread === 0 && stats.transcriptFailed === 0 && !skipped.length &&
    external.every((x) => !x.reason) && docNotes.every((note) => !/^no se pud/.test(note));
  status(`${cancelled() ? "Cancelado: " : allGood ? "¡Listo! " : "Terminado: "}${parts.join(" · ")}.`);
  if (allExternal.length) await renderYtDlp(allExternal, job, bats);
  chrome.storage.session.remove(jobId);

  // Reintentar solo lo que falló, se canceló o se quedó sin algún adjunto o sin revisar.
  const again = new Set(job.items.map((_, i) => i).filter((i) => {
    const r = results[i];
    return r.state === "failed" || r.state === "cancelled" || (r.state === "external" && r.error) || r.missed > 0 || r.unread || r.transcriptFailed;
  }));
  // Este trabajo era un traslado de adjuntos y el permiso era solo para esta vez: se
  // retira, servidor a servidor. (Si la página se cierra antes, lo retira el navegador
  // al abrirse: está anotado en pendingRevoke; ver background.js.)
  if (job.bring && Array.isArray(job.revoke) && job.revoke.length) {
    for (const origin of job.revoke) await chrome.permissions.remove({ origins: [origin] }).catch(() => {});
    const { pendingRevoke = [] } = await chrome.storage.local.get("pendingRevoke").catch(() => ({}));
    const rest = (Array.isArray(pendingRevoke) ? pendingRevoke : []).filter((origin) => !job.revoke.includes(origin));
    await (rest.length ? chrome.storage.local.set({ pendingRevoke: rest }) : chrome.storage.local.remove("pendingRevoke")).catch(() => {});
  }

  /**
   * Abre un trabajo nuevo con algunas lecciones de este (las de `chosen`, por su
   * posición). Se conservan el mapa del curso (para el índice), sus carpetas y lo que
   * pasó con las demás; de cada lección no se vuelve a bajar lo que ya guardó.
   * @param {Set<number>} chosen
   * @param {object} [extra]  campos del trabajo nuevo (p. ej. bring: true).
   * @returns {Promise<string|null>} mensaje de error, o null si ya se abrió.
   */
  const startAgain = async (chosen, extra = {}) => {
    const keyOf = (item) => lessonKey(item.course || job.course || "", item.lessonId);
    // Lo que no se repite conserva su resultado, para el índice y la lista de
    // yt-dlp. El texto solo hace falta para el documento con todo el texto.
    const carry = (withText) => {
      const carried = { ...((job.carried && job.carried.results) || {}) };
      job.items.forEach((item, i) => {
        if (!item.lessonId) return;
        if (chosen.has(i)) {
          delete carried[keyOf(item)];
          return;
        }
        const { state, files, attachments, link, error, note, reviewed, text } = results[i];
        carried[keyOf(item)] = { state, files, attachments, link, error, note, reviewed, text: job.fullText ? text : null };
      });
      if (!withText) for (const key of Object.keys(carried)) carried[key] = { ...carried[key], text: null };
      return carried;
    };
    const merged = (...lists) => [...new Set(lists.flat())];
    const repeated = new Set([...chosen].map(orderOf));
    const items = [...chosen].map((i) => {
      const before = job.items[i].prior || { files: [], saved: [] };
      const now = results[i];
      // Si la lección se revisó entera, lo anotado ahora ya incluye lo de antes.
      const seen = new Set();
      const all = now.reviewed ? now.saved : [...before.saved, ...now.saved];
      // Un recurso que ya está en la carpeta no sigue anotado como "en Descargas".
      const inFolder = new Set(all.filter((entry) => !entry.downloads).map((entry) => `${entry.key}\u0001${entry.path}`));
      const saved = all.filter((entry) => {
        const id = `${entry.key}\u0001${entry.path}`;
        if (entry.downloads && inFolder.has(id)) return false;
        const unique = `${id}\u0001${entry.downloads ? "d" : "f"}`;
        return !seen.has(unique) && seen.add(unique);
      });
      return {
        ...job.items[i],
        order: orderOf(i),
        // Dos lecciones con la misma ruta siguen sin poder usar "ya está descargado".
        noSkip: !!job.items[i].noSkip || shared.has(bases[i]),
        // Lo que ya quedó guardado de esta lección (en este intento o en los anteriores).
        prior: { files: merged(before.files, now.files), saved },
      };
    });
    const nextId = `job:${Date.now()}`;
    const next = (withText) => ({
      ...job,
      bring: false,
      revoke: [],
      granted: [],
      ...extra,
      items,
      courses: undefined,
      skipped: [],
      folders: Object.fromEntries(courseFolder),
      carried: { results: carry(withText), external: allExternal.filter((x) => !repeated.has(x.index)) },
    });
    // Si con el texto no cabe en la memoria de la sesión, va sin él (se vuelve a pedir a Skool).
    try {
      await chrome.storage.session.set({ [nextId]: next(true) })
        .catch(() => chrome.storage.session.set({ [nextId]: next(false) }));
    } catch (err) {
      return err.message;
    }
    location.href = chrome.runtime.getURL(`src/downloader.html?job=${encodeURIComponent(nextId)}`);
    return null;
  };

  // Adjuntos que quedaron en Descargas porque su servidor no deja que la extensión
  // los lea. Con permiso para esos servidores (lo da la persona, con un clic) se
  // pueden guardar en la carpeta elegida; después, la copia de Descargas se borra.
  // Los que ya se intentó traer sin éxito no se ofrecen otra vez.
  const left = destDir && !cancelled()
    ? results.flatMap((r, i) => r.saved.filter((entry) => entry.downloads).map((entry) => ({ i, origins: entry.origins || [], tried: !!entry.tried })))
    : [];
  // Solo servidores públicos, y no más de unos pocos a la vez (cada uno se le muestra a la persona).
  const allowedOrigin = (origin) => {
    try {
      return publicHost(new URL(origin).hostname);
    } catch {
      return false;
    }
  };
  const MAX_HOSTS = 8;
  const offered = [...new Set(left.filter((entry) => !entry.tried).flatMap((entry) => entry.origins).filter(allowedOrigin))].slice(0, MAX_HOSTS);
  const stranded = left.filter((entry) => !entry.tried && entry.origins.length && entry.origins.every((origin) => offered.includes(origin)));
  const strandedLessons = new Set(stranded.map((entry) => entry.i));
  // Los dos botones repiten lo mismo (lo que falló y las lecciones con adjuntos en
  // Descargas), para que pulsar uno no deje sin hacer lo del otro; solo "traer"
  // pide el permiso y mueve los archivos.
  const both = new Set([...again, ...strandedLessons]);

  if (again.size) {
    $("retry").textContent = `Reintentar lo que falló (${again.size})`;
    $("retry").hidden = false;
    $("retry").onclick = async () => {
      $("retry").disabled = true;
      const failed = await startAgain(both);
      if (failed) {
        $("retry").disabled = false;
        status(`No se pudo preparar el reintento (${failed}). Vuelve a lanzar la descarga desde el panel.`);
      }
    };
  }

  if (stranded.length) {
    const origins = [...new Set(stranded.flatMap((entry) => entry.origins))];
    const hosts = origins.map((origin) => new URL(origin).host);
    const explain = `${stranded.length} adjunto(s) quedaron en tu carpeta de Descargas: su servidor (${hosts.join(", ")}) no deja que downskool los lea, ` +
      "y el navegador solo sabe guardar ahí. Si das permiso a downskool para ese servidor, los guarda en la carpeta del curso y borra la copia de Descargas. " +
      "El permiso se retira al terminar, salvo que marques la casilla.";
    $("bring-text").textContent = explain;
    $("bring").hidden = false;
    // Los permisos que ya se tenían (de un "recordar" anterior) no se retiran después.
    const patterns = origins.map((origin) => `${origin}/*`);
    const held = await Promise.all(patterns.map((pattern) => chrome.permissions.contains({ origins: [pattern] }).catch(() => false)));
    $("bring-ok").onclick = async () => {
      $("bring-ok").disabled = true;
      // La petición de permiso tiene que ir lo primero tras el clic.
      const keep = $("bring-keep").checked;
      const granted = await chrome.permissions.request({ origins: patterns }).catch(() => false);
      if (!granted) {
        $("bring-ok").disabled = false;
        $("bring-text").textContent = `${explain} (Sin ese permiso se quedan en Descargas.)`;
        return;
      }
      // Si no se pidió recordarlo, el permiso se retira cuando termine el traslado: se
      // anota ya, por si la página se cierra antes.
      const revoke = keep ? [] : patterns.filter((_, n) => !held[n]);
      if (revoke.length) {
        const { pendingRevoke = [] } = await chrome.storage.local.get("pendingRevoke").catch(() => ({}));
        await chrome.storage.local.set({ pendingRevoke: [...new Set([...(Array.isArray(pendingRevoke) ? pendingRevoke : []), ...revoke])] }).catch(() => {});
      }
      const failed = await startAgain(both, { bring: true, revoke, granted: origins });
      if (failed) {
        $("bring-ok").disabled = false;
        status(`No se pudo preparar el traslado (${failed}). Vuelve a lanzar la descarga desde el panel.`);
      }
    };
  } else if (left.some((entry) => entry.tried)) {
    // Ya se intentó con permiso y siguen sin poder leerse: se quedan en Descargas.
    $("bring-text").textContent = `${left.filter((entry) => entry.tried).length} adjunto(s) siguen en tu carpeta de Descargas: ni con permiso se pudieron leer para guardarlos en la carpeta del curso.`;
    $("bring-ok").hidden = true;
    $("bring-keep-row").hidden = true;
    $("bring").hidden = false;
  }
}

function el(tag, className, text) {
  const node = document.createElement(tag);
  node.className = className;
  node.textContent = text;
  return node;
}

main().catch((err) => {
  status(`Error: ${err.message}`);
  document.body.classList.add("error");
  working = false;
  $("notice").hidden = true;
  sleepAgain().catch(() => {});
});
