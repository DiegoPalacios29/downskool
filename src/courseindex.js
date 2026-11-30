// downskool - índice de un curso y documento con todo su texto, en Markdown.
//
// Cada lección del curso llega como una "entrada":
//   { title, section, sectionNumber, numberInSection, number, locked,
//     state,   // "saved" | "external" | "failed" | "empty" | "cancelled" | "skipped"
//     files,   // rutas de sus archivos, relativas a la carpeta del curso
//     attachments, // rutas de sus adjuntos; se enlazan por su nombre
//     link,    // enlace del video cuando se baja aparte (YouTube)
//     error,   // motivo, si falló
//     note,    // aviso sobre lo guardado (p. ej. el video quedó en Descargas)
//     text }   // { desc, resources, url } de la lección, si se leyó

const twoDigits = (n) => String(n).padStart(2, "0");

const KIND = { mp4: "video", m4a: "audio", mp3: "audio", wav: "audio", md: "texto", ts: "video sin convertir", srt: "subtítulos", vtt: "subtítulos" };
// La transcripción en texto lleva este final en su nombre (ver transcriptPath en captions.js).
// Puede llevar " (1)" (si ya había un archivo con ese nombre) o ir sin tilde (si el
// sistema no admitió el nombre).
const TRANSCRIPT = / - transcripci[oó]n( \(\d+\))?\.(txt|md)$/i;
const MEDIA = /\.(mp4|m4a|mp3|wav|ts)$/i;

// Las lecciones que no están dentro de ningún módulo, en un curso que sí tiene.
const NO_SECTION = "Sin módulo";

function linkLabel(path) {
  const name = String(path).split("/").pop();
  if (TRANSCRIPT.test(name)) return "transcripción";
  const ext = (name.match(/\.([a-z0-9]+)$/i) || [])[1];
  return (ext && KIND[ext.toLowerCase()]) || name;
}

// Destino de un enlace Markdown a un archivo local: solo se codifica lo que
// rompería el enlace, para que la ruta siga siendo legible.
const linkTarget = (path) => String(path).replace(/[%\s()#]/g, (c) => encodeURIComponent(c).replace(/[()]/g, (p) => `%${p.charCodeAt(0).toString(16)}`));

// Texto que no debe leerse como formato Markdown.
const escapeText = (text) => String(text || "").replace(/([\\`*_[\]<>])/g, "\\$1");

// Un título dentro de una lista: además, que no empiece otra lista ni un encabezado
// ("01. Intro", "- Intro", "# Intro").
const titleText = (text) => escapeText(String(text || "").trim())
  .replace(/^(\d+)([.)])/, "$1\\$2")
  .replace(/^([#+-])/, "\\$1");

// El título de una lección, con su número delante salvo que ya lo traiga.
function numbered(entry) {
  const title = String(entry.title || "Lección").trim();
  const number = entry.section ? entry.numberInSection : entry.number;
  return /^\d{1,3}\s*[-—–.:)]/.test(title) || !number ? title : `${twoDigits(number)} - ${title}`;
}

function entryLine(entry, position) {
  const files = entry.files || [];
  const notes = files.map((file) => `[${linkLabel(file)}](${linkTarget(file)})`);
  for (const file of entry.attachments || []) notes.push(`[${escapeText(String(file).split("/").pop())}](${linkTarget(file)})`);
  if (entry.link) {
    // Si el video ya está en la carpeta (bajado antes con yt-dlp), no hace falta el aviso.
    const pending = files.some((file) => MEDIA.test(file)) ? "" : " (se baja aparte, con yt-dlp)";
    notes.push(`${/youtu/i.test(entry.link) ? "YouTube" : "video"}: ${entry.link}${pending}`);
  }
  if (entry.locked) notes.push("🔒 sin acceso");
  else if (entry.state === "failed") notes.push(`no se pudo descargar${entry.error ? ` (${escapeText(entry.error)})` : ""}`);
  else if (entry.state === "cancelled") notes.push("descarga cancelada");
  else if (entry.state === "empty") notes.push("sin video ni texto");
  // Descargada, pero su archivo quedó fuera de la carpeta del curso (p. ej. el
  // sistema no aceptó el nombre y se guardó con otro).
  else if (!notes.length) notes.push(entry.state === "saved" ? "descargada" : "no incluida en esta descarga");
  if (entry.note) notes.push(escapeText(entry.note));
  return `${position}. ${titleText(entry.title || "Lección")} — ${notes.join(" · ")}`;
}

const sectionHeading = (entry) => `## ${entry.section ? `${twoDigits(entry.sectionNumber)} - ${escapeText(entry.section)}` : NO_SECTION}`;

/**
 * Índice del curso: módulos y lecciones en orden, con enlaces a sus archivos.
 * @param {{ title: string, url?: string, date?: string }} course
 * @param {object[]} entries  todas las lecciones del curso, en orden.
 */
function indexMarkdown(course, entries) {
  const modules = new Set(entries.filter((e) => e.section).map((e) => e.sectionNumber));
  const out = [`# ${escapeText(course.title || "Curso")}`];
  if (course.url) out.push(`Curso en Skool: ${course.url}`);
  out.push(`${entries.length} ${entries.length === 1 ? "lección" : "lecciones"}${modules.size > 1 ? ` en ${modules.size} módulos` : ""}.` +
    ` Índice creado por downskool${course.date ? ` el ${course.date}` : ""}.`);

  let current = null; // líneas de la lista en curso
  let lastSection;
  let position = 0;
  for (const entry of entries) {
    if (!current || entry.sectionNumber !== lastSection) {
      lastSection = entry.sectionNumber;
      position = 0;
      // Cada grupo lleva su encabezado: sin él, Markdown uniría su lista con la anterior.
      if (modules.size) out.push(sectionHeading(entry));
      current = [];
      out.push(current);
    }
    current.push(entryLine(entry, ++position));
  }
  return `${out.map((part) => (Array.isArray(part) ? part.join("\n") : part)).join("\n\n")}\n`;
}

/**
 * Un solo documento con el texto de todas las lecciones, o "" si ninguna tiene.
 * @param {{ title: string, url?: string }} course
 * @param {object[]} entries
 * @param {(lesson: object, depth: number) => string} lessonSection  de lessontext.js
 */
function fullTextMarkdown(course, entries, lessonSection) {
  const withModules = entries.some((e) => e.section);
  const depth = withModules ? 3 : 2;
  const out = [];
  let lastSection;
  for (const entry of entries) {
    if (!entry.text) continue;
    const section = lessonSection({ ...entry.text, title: numbered(entry) }, depth);
    if (!section) continue;
    if (withModules && (!out.length || entry.sectionNumber !== lastSection)) {
      lastSection = entry.sectionNumber;
      out.push(sectionHeading(entry));
    }
    out.push(section);
  }
  if (!out.length) return "";
  const head = [`# ${escapeText(course.title || "Curso")} — texto completo`];
  if (course.url) head.push(`Curso en Skool: ${course.url}`);
  return `${[...head, ...out].join("\n\n")}\n`;
}

const DownskoolIndex = { linkLabel, linkTarget, indexMarkdown, fullTextMarkdown };
if (typeof module !== "undefined") module.exports = DownskoolIndex;
else self.DownskoolIndex = DownskoolIndex;
