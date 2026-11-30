// downskool - transcripción a partir de los subtítulos del video (WebVTT).
// Sin dependencias, para usarlo en la página de descargas y en las pruebas con Node.
//
// No hay reconocimiento de voz: solo se guarda lo que el propio video trae como
// subtítulos. Si no los trae, no hay transcripción.

// Formatos en los que se puede guardar la transcripción.
const TRANSCRIPT_FORMATS = {
  txt: { label: "Texto (.txt)", type: "text/plain;charset=utf-8" },
  md: { label: "Markdown (.md)", type: "text/markdown;charset=utf-8" },
  // Tipo neutro: con el suyo, el navegador podría cambiar la extensión del nombre.
  srt: { label: "Subtítulos (.srt)", type: "application/octet-stream" },
  vtt: { label: "Subtítulos (.vtt)", type: "application/octet-stream" },
};

const transcriptFormat = (format) => (TRANSCRIPT_FORMATS[format] ? format : "txt");

/**
 * Ruta de la transcripción de una lección. Los subtítulos (.srt, .vtt) llevan el
 * mismo nombre que el video, para que el reproductor los cargue solo; el texto
 * lleva " - transcripción" (el .md de la lección es su texto).
 * @param {string} base  ruta de la lección sin extensión.
 * @param {string} format
 */
function transcriptPath(base, format) {
  const ext = transcriptFormat(format);
  return ext === "srt" || ext === "vtt" ? `${base}.${ext}` : `${base} - transcripción.${ext}`;
}

// "01:02:03.456", "02:03.456" o "02:03,456" → segundos.
function parseTime(text) {
  const m = String(text).trim().match(/^(?:(\d+):)?(\d{1,2}):(\d{2})(?:[.,](\d{1,3}))?$/);
  if (!m) return null;
  return Number(m[1] || 0) * 3600 + Number(m[2]) * 60 + Number(m[3]) + Number((m[4] || "0").padEnd(3, "0")) / 1000;
}

const ENTITIES = { amp: "&", lt: "<", gt: ">", nbsp: " ", quot: '"', lrm: "", rlm: "" };

// Texto de un subtítulo sin etiquetas (<c>, <v Nombre>, <i>, marcas de tiempo...).
function plainLine(line) {
  return String(line)
    .replace(/<[^>]*>/g, "")
    .replace(/&(amp|lt|gt|nbsp|quot|lrm|rlm);/g, (_, name) => ENTITIES[name])
    .replace(/&#(\d+);/g, (_, code) => String.fromCodePoint(Number(code)))
    .replace(/\s+/g, " ")
    .trim();
}

/**
 * Lee un archivo WebVTT.
 * @param {string} text
 * @returns {{ cues: { start: number, end: number, lines: string[] }[], offset: number }}
 *   offset: segundos que hay que sumar a los tiempos (cabecera X-TIMESTAMP-MAP de los
 *   trozos de una lista HLS); 0 si no la trae.
 */
function parseVtt(text) {
  const blocks = String(text || "").replace(/^﻿/, "").replace(/\r\n?/g, "\n").split(/\n{2,}/);
  let offset = 0;
  const cues = [];
  for (const [i, block] of blocks.entries()) {
    const lines = block.split("\n");
    if (i === 0 && /^WEBVTT/.test(lines[0] || "")) {
      const map = lines.join(" ").match(/X-TIMESTAMP-MAP=(\S+)/);
      if (map) {
        const local = parseTime((map[1].match(/LOCAL:([\d:.,]+)/) || [])[1] || "00:00:00.000") || 0;
        const mpegts = Number((map[1].match(/MPEGTS:(\d+)/) || [])[1] || 0);
        offset = mpegts / 90000 - local;
      }
      // La cabecera puede ir seguida de un subtítulo sin línea en blanco: se mira igual.
      if (!lines.some((line) => line.includes("-->"))) continue;
    }
    if (/^(NOTE|STYLE|REGION)\b/.test(lines[0] || "")) continue;
    const at = lines.findIndex((line) => line.includes("-->"));
    if (at < 0) continue;
    const [from, to] = lines[at].split("-->");
    const start = parseTime(from);
    const end = parseTime(String(to).trim().split(/\s+/)[0]); // tras el tiempo pueden venir ajustes de posición
    if (start === null || end === null) continue;
    const content = lines.slice(at + 1).map(plainLine).filter(Boolean);
    if (content.length) cues.push({ start, end, lines: content });
  }
  return { cues, offset };
}

/**
 * Junta los trozos de una pista de subtítulos en una sola lista, en orden y sin
 * repetidos (un subtítulo que cruza dos trozos viene en los dos).
 * @param {{ cues: object[], offset: number }[]} parts  resultado de parseVtt de cada trozo.
 * @returns {{ start: number, end: number, lines: string[] }[]}
 */
function mergeSegments(parts) {
  const list = (parts || []).filter((part) => part && part.cues.length);
  if (!list.length) return [];
  // Lo habitual es que todos los trozos lleven el mismo desfase (los tiempos ya son
  // del video entero): entonces no se mueve nada.
  const base = Math.min(...list.map((part) => part.offset || 0));
  const seen = new Set();
  const cues = [];
  for (const part of list) {
    const shift = (part.offset || 0) - base;
    for (const cue of part.cues) {
      const start = Math.max(0, cue.start + shift);
      const end = Math.max(start, cue.end + shift);
      const key = `${start.toFixed(3)}|${end.toFixed(3)}|${cue.lines.join("\n")}`;
      if (seen.has(key)) continue;
      seen.add(key);
      cues.push({ start, end, lines: cue.lines });
    }
  }
  return cues.sort((a, b) => a.start - b.start || a.end - b.end);
}

const pad = (n, width = 2) => String(n).padStart(width, "0");

// Segundos → "01:02:03.456" (o con coma, para .srt).
function stamp(seconds, separator = ".") {
  const ms = Math.round(Math.max(0, seconds) * 1000);
  return `${pad(Math.floor(ms / 3600000))}:${pad(Math.floor(ms / 60000) % 60)}:${pad(Math.floor(ms / 1000) % 60)}${separator}${pad(ms % 1000, 3)}`;
}

function toVtt(cues) {
  // "-->" dentro del texto se leería como otro subtítulo.
  const body = cues.map((cue) => `${stamp(cue.start)} --> ${stamp(cue.end)}\n${cue.lines.join("\n").replace(/-->/g, "->")}`);
  return `WEBVTT\n\n${body.join("\n\n")}\n`;
}

function toSrt(cues) {
  return `${cues.map((cue, i) => `${i + 1}\n${stamp(cue.start, ",")} --> ${stamp(cue.end, ",")}\n${cue.lines.join("\n")}`).join("\n\n")}\n`;
}

/**
 * Los subtítulos como párrafos de texto corrido. Los subtítulos automáticos repiten
 * líneas (cada uno muestra la anterior y una nueva): la línea repetida se quita.
 * Se empieza un párrafo nuevo tras una pausa, o al acabar una frase si ya es largo.
 * @returns {{ start: number, text: string }[]}
 */
function paragraphs(cues) {
  const out = [];
  let current = null;
  let lastLine = "";
  let lastEnd = 0;
  const close = () => {
    if (current && current.text) out.push(current);
    current = null;
  };
  for (const cue of cues) {
    for (const line of cue.lines) {
      if (line === lastLine) continue;
      lastLine = line;
      const ended = current && /[.!?…»"”)]$/.test(current.text);
      if (current && ((ended && (cue.start - lastEnd >= 2 || current.text.length >= 600)) || current.text.length >= 1500)) close();
      if (!current) current = { start: cue.start, text: line };
      else current.text += ` ${line}`;
    }
    lastEnd = cue.end;
  }
  close();
  return out;
}

function toTxt(cues) {
  const list = paragraphs(cues);
  return list.length ? `${list.map((p) => p.text).join("\n\n")}\n` : "";
}

// Texto que no debe leerse como formato Markdown.
const escapeMarkdown = (text) => String(text || "").replace(/([\\`*_[\]<>])/g, "\\$1");

/**
 * @param {object[]} cues
 * @param {{ title?: string, language?: string }} [info]
 */
function toMarkdown(cues, { title = "", language = "" } = {}) {
  const list = paragraphs(cues);
  if (!list.length) return "";
  const head = `# ${escapeMarkdown(title || "Transcripción")}\n\nTranscripción de los subtítulos del video${language ? ` (${escapeMarkdown(language)})` : ""}.\n\n`;
  return `${head}${list.map((p) => `**[${stamp(p.start).slice(0, 8)}]** ${escapeMarkdown(p.text)}`).join("\n\n")}\n`;
}

// La transcripción en el formato pedido ("" si no hay nada que escribir).
function renderTranscript(cues, format, info) {
  if (!cues || !cues.length) return "";
  switch (transcriptFormat(format)) {
    case "vtt": return toVtt(cues);
    case "srt": return toSrt(cues);
    case "md": return toMarkdown(cues, info);
    default: return toTxt(cues);
  }
}

/**
 * Qué pista de subtítulos usar: la marcada por defecto; si no, la del idioma de la
 * persona; si no, la primera. Las pistas "forzadas" (solo traducen rótulos) no valen.
 * @param {{ uri: string, language: string, name: string, isDefault: boolean, forced: boolean }[]} tracks
 * @param {string[]} [languages]  idiomas preferidos, p. ej. navigator.languages.
 */
function pickTrack(tracks, languages = []) {
  const usable = (tracks || []).filter((track) => track && track.uri && !track.forced);
  if (!usable.length) return null;
  const byDefault = usable.find((track) => track.isDefault);
  if (byDefault) return byDefault;
  for (const wanted of languages) {
    const short = String(wanted).toLowerCase().split("-")[0];
    const match = usable.find((track) => String(track.language || "").toLowerCase().split("-")[0] === short);
    if (match) return match;
  }
  return usable[0];
}

const DownskoolCaptions = {
  TRANSCRIPT_FORMATS, transcriptFormat, transcriptPath, parseTime, parseVtt, mergeSegments, paragraphs,
  toVtt, toSrt, toTxt, toMarkdown, renderTranscript, pickTrack,
};
if (typeof module !== "undefined") module.exports = DownskoolCaptions;
else self.DownskoolCaptions = DownskoolCaptions;
