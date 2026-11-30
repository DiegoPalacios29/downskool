// downskool - archivos adjuntos de una lección: cuáles se descargan y con qué nombre.

// Tipos de archivo que se descargan solos: documentos, datos, imágenes, audio y
// video. Es una lista cerrada: lo que no está aquí (programas, scripts, accesos
// directos, documentos de Office con macros como .docm o .xlsm...) no se baja
// automáticamente. (Los formatos antiguos de Office, .doc/.xls/.ppt, sí están: pueden
// llevar macros, que Office bloquea por defecto en los archivos descargados.)
// XML y SVG no: pueden llevar código que se ejecuta al abrirlos en el navegador.
const FILE_EXT = new Set([
  "pdf", "zip", "rar", "7z", "json", "csv", "txt", "md", "yaml", "yml",
  "doc", "docx", "xls", "xlsx", "ppt", "pptx", "odt", "ods", "odp", "rtf", "epub",
  "psd", "ai", "fig", "sql", "css",
  "mp3", "wav", "m4a", "ogg", "flac", "mp4", "mov", "webm", "mkv", "avi",
]);
// (SVG no: puede llevar código que se ejecuta al abrirlo en el navegador.)
const IMAGE_EXT = new Set(["png", "jpg", "jpeg", "gif", "webp", "avif", "bmp"]);
// Una dirección que termina así suele ser una página, no un archivo.
const PAGE_EXT = new Set(["html", "htm", "php", "asp", "aspx", "jsp"]);
// Extensión que corresponde a los tipos de contenido más comunes, por si ni el
// título ni la dirección la traen.
const MIME_EXT = {
  "application/pdf": "pdf", "application/zip": "zip", "application/json": "json", "text/csv": "csv",
  "text/plain": "txt", "text/markdown": "md", "image/png": "png", "image/jpeg": "jpg", "image/gif": "gif",
  "image/webp": "webp", "audio/mpeg": "mp3", "video/mp4": "mp4", "application/x-zip-compressed": "zip",
  "application/msword": "doc", "application/vnd.ms-excel": "xls", "application/vnd.ms-powerpoint": "ppt",
  "application/epub+zip": "epub", "audio/wav": "wav", "audio/x-wav": "wav", "audio/mp4": "m4a", "video/quicktime": "mov",
  "video/webm": "webm",
  "application/vnd.openxmlformats-officedocument.wordprocessingml.document": "docx",
  "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet": "xlsx",
  "application/vnd.openxmlformats-officedocument.presentationml.presentation": "pptx",
};

// Extensión de un nombre de archivo, en minúsculas ("" si no tiene).
function extensionOf(name) {
  const m = String(name || "").match(/\.([a-z0-9]{1,12})$/i);
  return m ? m[1].toLowerCase() : "";
}

// Extensión de la ruta de una dirección ("" si no tiene o no es una dirección).
function urlExtension(url) {
  try {
    return extensionOf(decodeURIComponent(new URL(url).pathname).split("/").pop());
  } catch {
    return "";
  }
}

// ¿El enlace apunta, por su nombre, a un archivo que tiene sentido descargar?
// (Luego se comprueba que el contenido no sea una página: ver isPage.)
function looksLikeFile(url) {
  const ext = urlExtension(url);
  return (FILE_EXT.has(ext) || IMAGE_EXT.has(ext)) && !PAGE_EXT.has(ext);
}

// ¿El servidor entregó una página web en vez del archivo? (p. ej. un enlace de
// Dropbox o de GitHub que termina en .pdf pero abre una página)
function isPage(contentType, name) {
  return /^\s*(text\/html|application\/xhtml)/i.test(String(contentType || "")) && !PAGE_EXT.has(extensionOf(name));
}

// El nombre tal como quedaría si el sistema obliga a escribirlo solo con ASCII:
// sin tildes ni símbolos, conservando la extensión. Si no queda nada del nombre,
// `empty`. (downloader.js usa esta misma función para sus rutas.)
function asciiName(name, empty = "archivo") {
  const fold = (text) => String(text || "").normalize("NFD").replace(/[\u0300-\u036f]/g, "")
    .replace(/[\u2013\u2014]/g, "-").replace(/[^\x20-\x7e]+/g, "").replace(/\s{2,}/g, " ")
    .replace(/^[.\s-]+|[.\s-]+$/g, "");
  const m = String(name || "").match(/^([\s\S]*)\.([A-Za-z0-9]{1,12})$/);
  if (!m) return fold(name) || empty;
  return `${fold(m[1]) || empty}.${m[2]}`;
}

// Nombre de archivo válido en Windows, macOS y Linux. Si hay que acortarlo se
// conserva la extensión, y nunca termina en punto, espacio ni guion.
// Caracteres invisibles o que cambian el sentido del texto: pueden disfrazar un nombre.
// (No el "unidor" U+200D ni U+200C: forman parte de emojis compuestos y de algunas escrituras.)
const HIDDEN = /[\u007f-\u009f\u200b\u200e\u200f\u202a-\u202e\u2060-\u2069\ufeff]/g;
// (Para comprobar, sin "g": una expresión global recuerda dónde se quedó entre llamadas.)
const HAS_HIDDEN = /[\u007f-\u009f\u200b\u200e\u200f\u202a-\u202e\u2060-\u2069\ufeff]/;
// Nombres que Windows reserva para dispositivos (CON, NUL, COM1...).
const RESERVED = /^(con|prn|aux|nul|com\d|lpt\d)(\.|$)/i;

function cleanFileName(name) {
  const text = String(name || "")
    .replace(HIDDEN, "")
    .replace(/[\\/:*?"<>|\u0000-\u001f~%]+/g, " ")
    .replace(/\s+/g, " ")
    .replace(/^[.\s]+|[.\s\-–—]+$/g, "");
  const ext = extensionOf(text);
  const stem = ext ? text.slice(0, -(ext.length + 1)) : text;
  const short = stem.slice(0, 120 - (ext ? ext.length + 1 : 0)).replace(/[.\s\-–—]+$/g, "");
  const clean = ext ? (short ? `${short}.${ext}` : "") : short;
  return RESERVED.test(clean) ? `_${clean}` : clean;
}

/**
 * Nombre con el que se guarda un adjunto.
 * @param {{ title?: string, fileName?: string }} resource  fileName: el nombre real
 *   del archivo, si Skool lo da además del título.
 * @param {string} url  dirección de descarga.
 * @param {number} position  posición del adjunto en la lección, empezando en 1.
 * @param {string} [contentType]  tipo de contenido que entregó el servidor.
 */
function attachmentName(resource, url, position, contentType) {
  const fileName = cleanFileName(resource && resource.fileName);
  let urlName = "";
  try {
    urlName = cleanFileName(decodeURIComponent(new URL(url).pathname).split("/").pop());
  } catch { /* sin dirección válida */ }
  // La extensión real: la del nombre del archivo, la de la dirección o la del tipo de contenido.
  const ext = extensionOf(fileName) || extensionOf(urlName) || MIME_EXT[String(contentType || "").split(";")[0].trim().toLowerCase()] || "";
  let name = cleanFileName(resource && resource.title);
  if (!name) name = fileName || (extensionOf(urlName) ? urlName : `adjunto ${position}`);
  // Añadir la extensión si el título no la trae ya.
  if (ext && extensionOf(name) !== ext) name = `${name}.${ext}`;
  return cleanFileName(name);
}

// ¿Se puede guardar solo, con ese nombre? Sí si es de un tipo permitido o no
// tiene extensión (un archivo sin extensión no se ejecuta al abrirlo). Se mira
// también cómo quedaría el nombre escrito solo con ASCII.
function isSafeName(name) {
  // Lo que va tras el último punto es la extensión, tenga el largo y los símbolos que
  // tenga. Solo vale si no hay punto, si es de un tipo permitido, o si son solo cifras
  // (un final como ".0" o ".5" es parte del título: "Plantilla v2.0").
  // Si tras el punto queda texto con espacios ("1. Bienvenida", "Notas del Sr. Pérez"), es
  // parte del título: el sistema no lo abre como ningún tipo de archivo.
  const allowed = (n) => {
    const text = String(n).replace(/[.\s]+$/, ""); // el sistema ignora puntos y espacios finales
    const dot = text.lastIndexOf(".");
    if (dot < 0) return true;
    const ext = text.slice(dot + 1).toLowerCase();
    return /\s/.test(ext) || /^\d+$/.test(ext) || FILE_EXT.has(ext) || IMAGE_EXT.has(ext);
  };
  return !!name && !HAS_HIDDEN.test(String(name)) && allowed(name) && allowed(asciiName(name));
}

// ¿El nombre termina en una extensión de las permitidas? Si no (sin extensión, o
// con un final como ".5" que es parte del título), el archivo guardado puede
// llevar además la extensión que dio el servidor: "Guía v2.5" → "Guía v2.5.pdf".
function hasKnownType(name) {
  const ext = extensionOf(name);
  return FILE_EXT.has(ext) || IMAGE_EXT.has(ext);
}

// Archivos que pone el sistema en las carpetas (o que están ocultos): no son adjuntos.
function isJunk(name) {
  return /^\./.test(name) || /^(desktop\.ini|thumbs\.db|ehthumbs\.db)$/i.test(name) || /\.(crswap|crdownload|tmp|part)$/i.test(name);
}

// Nombre con el que se guarda una imagen del texto.
function imageName(url, position) {
  const ext = urlExtension(url);
  return `imagen ${position}.${IMAGE_EXT.has(ext) ? ext : "png"}`;
}

// Devuelve `name` o, si ya se usó en esta lección, "nombre (2).ext". Lo anota en
// `used`, salvo con `reserve: false` (para anotarlo solo si luego se guarda).
function uniqueName(name, used, { reserve = true } = {}) {
  const dot = name.lastIndexOf(".");
  const [stem, ext] = dot > 0 ? [name.slice(0, dot), name.slice(dot)] : [name, ""];
  let candidate = name;
  for (let n = 2; used.has(candidate.toLowerCase()); n++) candidate = `${stem} (${n})${ext}`;
  if (reserve) used.add(candidate.toLowerCase());
  return candidate;
}

const DownskoolAttachments = {
  extensionOf, urlExtension, looksLikeFile, isPage, asciiName, cleanFileName, attachmentName, isSafeName, hasKnownType, isJunk,
  imageName, uniqueName,
};
if (typeof module !== "undefined") module.exports = DownskoolAttachments;
else self.DownskoolAttachments = DownskoolAttachments;
