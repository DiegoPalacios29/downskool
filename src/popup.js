const $ = (id) => document.getElementById(id);
const AUDIO_ONLY = new Set(["m4a", "mp3", "wav"]);

function el(tag, props = {}, ...children) {
  const node = Object.assign(document.createElement(tag), props);
  node.append(...children);
  return node;
}

function cleanTitle(t) {
  return (t || "").replace(/\s*[|·-]\s*Skool\s*$/i, "").trim();
}

// ---------- opciones (se recuerdan entre usos) ----------

const prefs = {
  format: "mp4", quality: "best", dest: "", text: true, parallel: 2, index: true, fullText: false,
  attachments: true, lessonFolders: true, skipExisting: true, transcript: false, transcriptFormat: "txt",
  communityFolder: true,
};
// Nombre de la comunidad de la pestaña abierta (lo da la página de Skool).
let community = "";

async function loadPrefs() {
  try {
    const { prefs: stored } = await chrome.storage.local.get("prefs");
    if (stored) Object.assign(prefs, stored);
  } catch { /* valores por defecto */ }
  $("format").value = prefs.format;
  $("quality").value = prefs.quality;
  $("parallel").value = String(Math.min(3, Math.max(1, Number(prefs.parallel) || 2)));
  $("dest").value = prefs.dest || "";
  $("text").checked = prefs.text !== false;
  $("attachments").checked = prefs.attachments !== false;
  $("folders").checked = prefs.lessonFolders !== false;
  $("skip").checked = prefs.skipExisting !== false;
  $("index").checked = prefs.index !== false;
  $("fulltext").checked = prefs.fullText === true;
  $("community").checked = prefs.communityFolder !== false;
  $("transcript").checked = prefs.transcript === true;
  $("transcript-format").value = ["txt", "md", "srt", "vtt"].includes(prefs.transcriptFormat) ? prefs.transcriptFormat : "txt";
  syncTranscript();
  syncQuality();
  syncDest();
}

const savePrefs = () => chrome.storage.local.set({ prefs }).catch(() => {});

// El formato de la transcripción solo se elige si se pide la transcripción.
function syncTranscript() {
  $("transcript-row").hidden = !$("transcript").checked;
}

function syncQuality() {
  // La calidad de imagen no aplica a los formatos de solo audio.
  $("quality").disabled = AUDIO_ONLY.has($("format").value);
}

for (const id of ["format", "quality", "parallel"]) {
  $(id).addEventListener("change", () => {
    prefs[id] = $(id).value;
    syncQuality();
    savePrefs();
  });
}

$("community").addEventListener("change", () => {
  prefs.communityFolder = $("community").checked;
  syncDest();
  savePrefs();
});
$("transcript").addEventListener("change", () => {
  prefs.transcript = $("transcript").checked;
  syncTranscript();
  savePrefs();
});
$("transcript-format").addEventListener("change", () => {
  prefs.transcriptFormat = $("transcript-format").value;
  savePrefs();
});

// Explica dónde se va a guardar.
function syncDest() {
  const dest = DownskoolDest.parseDest($("dest").value);
  const hint = $("dest-hint");
  // Con la carpeta de la comunidad: <destino> › <Comunidad> › <Curso>.
  const group = community && $("community").checked ? ` › ${community}` : "";
  hint.hidden = !dest.subdir && !group;
  hint.textContent = dest.target
    ? `Se guarda en ${dest.target}${group} › <Curso>. La primera vez el navegador te pedirá elegir esa carpeta para darle permiso.`
    : dest.subdir || group
      ? `Se guarda en Descargas${dest.subdir ? ` › ${dest.subdir.split("/").join(" › ")}` : ""}${group} › <Curso>.`
      : "";
}

$("dest").addEventListener("input", () => {
  prefs.dest = $("dest").value;
  syncDest();
  savePrefs();
});
$("text").addEventListener("change", () => {
  prefs.text = $("text").checked;
  savePrefs();
});
$("attachments").addEventListener("change", () => {
  prefs.attachments = $("attachments").checked;
  savePrefs();
});
$("folders").addEventListener("change", () => {
  prefs.lessonFolders = $("folders").checked;
  savePrefs();
});
$("skip").addEventListener("change", () => {
  prefs.skipExisting = $("skip").checked;
  savePrefs();
});
$("index").addEventListener("change", () => {
  prefs.index = $("index").checked;
  savePrefs();
});
$("fulltext").addEventListener("change", () => {
  prefs.fullText = $("fulltext").checked;
  savePrefs();
});

// ---------- trabajos de descarga ----------

// Crea un trabajo de descarga y abre la página que lo procesa.
async function startJob(tabId, course, items, extra = {}) {
  const jobId = `job:${Date.now()}`;
  const job = {
    tabId, course, items, format: prefs.format, quality: prefs.quality, dest: prefs.dest, text: prefs.text,
    parallel: prefs.parallel, index: prefs.index !== false, fullText: prefs.fullText === true,
    attachments: prefs.attachments !== false, lessonFolders: prefs.lessonFolders !== false,
    skipExisting: prefs.skipExisting !== false,
    transcript: prefs.transcript === true, transcriptFormat: prefs.transcriptFormat || "txt",
    // Carpeta que agrupa los cursos de la comunidad ("" si no se quiere).
    community: prefs.communityFolder !== false ? community : "", ...extra,
  };
  await chrome.storage.session.set({ [jobId]: job });
  chrome.tabs.create({ url: chrome.runtime.getURL(`src/downloader.html?job=${encodeURIComponent(jobId)}`) });
  window.close();
}

function renderCourse(tab, data) {
  if (!data || !data.lessons || !data.lessons.length) return false;
  const { course, lessons } = data;
  $("course").hidden = false;
  $("course-title").textContent = course || "Curso";

  DownskoolLessons.prepareLessons(lessons);
  const NO_VIDEO = "No tiene video: marca «Guardar también el texto» o «Descargar los adjuntos» para bajarla";
  const boxes = [];
  const textBoxes = [];
  const ul = $("lessons");
  let lastSection = null;
  let locked = 0;
  let youtube = 0;
  lessons.forEach((lesson, i) => {
    if (lesson.section !== lastSection) {
      if (lesson.section) ul.append(el("li", { className: "section", textContent: lesson.section }));
      lastSection = lesson.section;
    }
    const reason = DownskoolLessons.blockedReason(lesson);
    const box = el("input", { type: "checkbox", checked: !reason, disabled: !!reason });
    box.dataset.index = i;
    if (reason) locked++;
    else boxes.push(box);
    if (!reason && lesson.textOnly) textBoxes.push(box);
    if (!reason && lesson.source === "YouTube") youtube++;
    const tag = lesson.locked ? "🔒" : lesson.source || (lesson.textOnly ? "Texto" : "");
    const label = el("label", { title: reason || "" },
      box,
      el("span", { className: "lesson-title", textContent: `${i + 1}. ${lesson.title}` }),
      tag ? el("span", { className: `tag${reason ? " off" : ""}`, textContent: tag }) : "");
    ul.append(el("li", { className: reason ? "disabled" : "" }, label));
  });

  const notes = [];
  if (youtube) notes.push(`${youtube} video(s) de YouTube: al terminar te damos el comando para bajarlos con yt-dlp (gratis).`);
  if (locked) notes.push(`${locked} lección(es) bloqueada(s): no tienes acceso.`);
  if (notes.length) {
    $("note").hidden = false;
    $("note").textContent = notes.join(" ");
  }

  const update = () => {
    const usable = boxes.filter((b) => !b.disabled);
    const n = usable.filter((b) => b.checked).length;
    $("count").textContent = `${n}/${usable.length} lecciones`;
    $("all").checked = n > 0 && n === usable.length;
    $("all").indeterminate = n > 0 && n < usable.length;
    $("all").disabled = usable.length === 0;
    $("download").disabled = n === 0;
  };
  // Las lecciones de solo texto solo se pueden elegir si se va a guardar el texto.
  let textOnlyOn = null; // último estado aplicado: solo se toca la selección cuando cambia
  const syncTextOnly = () => {
    const on = $("text").checked || $("attachments").checked;
    if (on === textOnlyOn) return;
    textOnlyOn = on;
    for (const box of textBoxes) {
      box.disabled = !on;
      box.checked = on;
      const label = box.closest("label");
      label.title = on ? "" : NO_VIDEO;
      label.parentElement.className = on ? "" : "disabled";
      label.querySelector(".tag").classList.toggle("off", !on);
    }
    update();
  };
  $("text").addEventListener("change", syncTextOnly);
  $("attachments").addEventListener("change", syncTextOnly);
  boxes.forEach((b) => b.addEventListener("change", update));
  $("all").addEventListener("change", () => {
    boxes.forEach((b) => (b.checked = !b.disabled && $("all").checked));
    update();
  });
  $("download").addEventListener("click", () => {
    const items = boxes
      .filter((b) => b.checked && !b.disabled)
      .map((b) => DownskoolLessons.toItem(lessons[Number(b.dataset.index)], Number(b.dataset.index)));
    // El mapa completo del curso, para el índice (incluye lo que no se descarga).
    const url = new URL(tab.url);
    url.searchParams.delete("md");
    url.hash = "";
    startJob(tab.id, course, items, {
      outlines: course ? { [course]: { url: url.href, lessons: DownskoolLessons.outlineOf(lessons) } } : {},
    });
  });
  syncTextOnly();
  return true;
}

/**
 * ¿Está bloqueado un curso cuyos datos no lo dicen? Se abre en la pestaña de Skool
 * y se mira si Skool entrega sus videos. Solo se da por bloqueado con una respuesta
 * clara; ante un fallo o la duda, queda disponible. Un resultado claro se recuerda
 * unos minutos para no repetir la comprobación.
 * @returns {Promise<string|null>} el motivo del bloqueo, o null si se puede descargar.
 */
async function courseBlocked(tabId, course) {
  const key = `access:${course.id || course.urls[0]}`;
  try {
    const cached = (await chrome.storage.session.get(key))[key];
    if (cached && Date.now() - cached.at < 10 * 60 * 1000) return cached.reason;
  } catch { /* sin caché */ }
  const probe = await chrome.tabs.sendMessage(tabId, {
    type: "probe-course", urls: course.urls, id: course.id, title: course.title,
  }).catch(() => null);
  let reason = null;
  let sure = false; // ¿la respuesta fue clara?
  if (probe && probe.state === "empty") {
    reason = "no tiene lecciones a las que tengas acceso";
    sure = true;
  } else if (probe && probe.state === "check" && probe.checks && probe.checks.length) {
    const answers = [];
    // Solo se comprueban videos del propio reproductor de Skool (la dirección sale de los datos del curso).
    const own = (url) => {
      try {
        const parsed = new URL(url);
        return parsed.protocol === "https:" && /(^|\.)(skool\.com|mux\.com)$/.test(parsed.hostname);
      } catch {
        return false;
      }
    };
    for (const url of probe.checks.filter(own)) {
      const res = await fetch(url, { credentials: "omit" }).catch(() => null);
      answers.push(res ? res.status : 0);
      if (res && res.body) res.body.cancel().catch(() => {});
    }
    // Bloqueado solo si Skool rechaza todos los videos comprobados.
    if (answers.every((status) => status === 401 || status === 403)) reason = "aún no tienes acceso";
    sure = reason !== null || answers.some((status) => status >= 200 && status < 300);
  }
  if (sure) chrome.storage.session.set({ [key]: { reason, at: Date.now() } }).catch(() => {});
  return reason;
}

// Lista de cursos de la comunidad, para bajar varios (o todos) de una vez.
// `expanded`: no hay un curso abierto, así que esta es la sección principal.
function renderCourses(tab, courses, expanded) {
  if (!courses || courses.length < (expanded ? 1 : 2)) return false;
  $("courses").hidden = false;
  $("courses").open = expanded;

  // Un curso bloqueado sale tachado, sin casilla y con el motivo en rojo.
  const boxes = [];
  const rows = courses.map((course, i) => {
    const box = el("input", { type: "checkbox", checked: !course.locked, disabled: !!course.locked });
    box.dataset.index = i;
    boxes.push(box);
    const note = el("span", { className: "reason" });
    const li = el("li", {}, el("label", {}, box, el("span", { className: "lesson-title" }, el("span", { className: "name", textContent: course.title }), " ", note)));
    $("courses-list").append(li);
    return { course, box, note, li };
  });
  const block = (row, reason) => {
    row.box.checked = false;
    row.box.disabled = true;
    row.li.className = "disabled blocked";
    row.note.className = "reason";
    row.note.textContent = `(bloqueado: ${reason || "aún no tienes acceso"})`;
  };
  rows.filter((row) => row.course.locked).forEach((row) => block(row, row.course.reason));

  const update = () => {
    const usable = boxes.filter((b) => !b.disabled);
    const n = usable.filter((b) => b.checked).length;
    $("courses-count").textContent = `${n}/${usable.length}`;
    $("courses-all").checked = n > 0 && n === usable.length;
    $("courses-all").indeterminate = n > 0 && n < usable.length;
    $("courses-all").disabled = usable.length === 0;
    $("courses-download").disabled = n === 0;
  };
  boxes.forEach((b) => b.addEventListener("change", update));
  $("courses-all").addEventListener("change", () => {
    boxes.forEach((b) => (b.checked = !b.disabled && $("courses-all").checked));
    update();
  });

  // Si los datos de Skool no dicen si hay acceso a un curso, se comprueba de
  // verdad: se abre y se mira si entrega su primer video. De dos en dos.
  const pending = rows.filter((row) => row.course.unknown && !row.course.locked);
  const checkNext = async () => {
    for (let row = pending.shift(); row; row = pending.shift()) {
      row.note.className = "reason checking";
      row.note.textContent = "comprobando…";
      const reason = await courseBlocked(tab.id, row.course);
      if (reason) block(row, reason);
      else row.note.textContent = "";
      update();
    }
  };
  checkNext();
  checkNext();

  // La página de descargas lee las lecciones de cada curso: el panel se puede cerrar.
  $("courses-download").addEventListener("click", () => {
    const chosen = boxes.filter((b) => b.checked && !b.disabled).map((b) => courses[Number(b.dataset.index)]);
    startJob(tab.id, "", [], { courses: chosen.map(({ id, title, urls }) => ({ id, title, urls })) });
  });
  update();
  return true;
}

function renderCurrent(tab, videos) {
  if (!videos.length) return false;
  $("current").hidden = false;
  const list = $("current-list");
  const title = cleanTitle(tab.title) || "video";
  // Lección abierta (?md=<id>), para guardar también su texto.
  const lessonId = new URL(tab.url).searchParams.get("md") || undefined;
  // Fuera de un curso (una publicación de la comunidad con un video) no es una lección.
  if (!/\/classroom(\/|$)/.test(new URL(tab.url).pathname)) $("current-title").textContent = "Video de esta página";
  videos.forEach((v, i) => {
    const name = title + (videos.length > 1 ? ` (${i + 1})` : "");
    const btn = el("button", { textContent: "Descargar" });
    btn.addEventListener("click", () =>
      startJob(tab.id, "", [{
        kind: "url", url: v.url, type: v.type, title: name,
        // La lección y su página, para guardar su texto aunque luego se use otra pestaña.
        lessonId: i === 0 ? lessonId : undefined, courseUrl: i === 0 && lessonId ? tab.url : undefined,
      }]));
    list.append(el("div", { className: "item" },
      el("div", {}, el("strong", { textContent: name }), el("div", { className: "muted", textContent: `${v.source} · ${v.type.toUpperCase()}` })),
      btn));
  });
  return true;
}

async function main() {
  await loadPrefs();
  const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
  if (!tab || !/^https:\/\/([^/]+\.)?skool\.com\//.test(tab.url || "")) {
    $("message").textContent = "Abre un curso en skool.com para usar downskool.";
    return;
  }

  const [course, captured] = await Promise.all([
    chrome.tabs.sendMessage(tab.id, { type: "list-lessons" }).catch(() => null),
    chrome.runtime.sendMessage({ type: "get-videos", tabId: tab.id }).catch(() => null),
  ]);

  community = (course && typeof course.community === "string" && course.community.trim()) || "";
  $("community-row").hidden = !community;
  $("community-label").textContent = `Carpeta de la comunidad: «${community}»`;
  syncDest();

  const shownCourse = renderCourse(tab, course);
  const shownCourses = renderCourses(tab, course && course.courses, !shownCourse);
  // El curso abierto está bloqueado (según la lista de cursos de la comunidad).
  const mine = shownCourse && course.id && (course.courses || []).find((c) => c.id === course.id);
  if (mine && mine.locked) {
    $("course-lock").hidden = false;
    $("course-lock").textContent = `Este curso está bloqueado (${mine.reason || "aún no tienes acceso"}): Skool no dejará descargar sus videos hasta que lo desbloquees.`;
  }
  const shownCurrent = renderCurrent(tab, (captured && captured.videos) || []);

  if (course === null) {
    $("message").textContent = "Recarga la página de Skool (F5) para que downskool pueda leerla.";
  } else if (!shownCourse && !shownCourses && !shownCurrent) {
    $("message").textContent = "No se encontraron videos. Entra a la sección Classroom de un curso, o reproduce unos segundos el video de la lección o de la publicación y vuelve a abrir este panel.";
  } else {
    $("message").hidden = true;
  }
}

main();
