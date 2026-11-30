// downskool - comandos de yt-dlp para los videos que el navegador no puede bajar
// (YouTube, o un Vimeo/Loom que falló). yt-dlp es un programa gratuito y de
// código abierto: https://github.com/yt-dlp/yt-dlp
//
// Se genera una línea por video, con el mismo nombre y carpeta que usa downskool,
// para pegar en el Símbolo del sistema (cmd) o en PowerShell.

const YTDLP_INSTALL = [
  "winget install yt-dlp.yt-dlp",
  "winget install Gyan.FFmpeg",
];

// Argumentos de yt-dlp según el formato y la calidad elegidos.
function ytdlpFormatArgs(format, quality) {
  switch (format) {
    case "m4a": return ["-f", "ba[ext=m4a]/ba/b", "-x", "--audio-format", "m4a"];
    case "mp3": return ["-f", "ba/b", "-x", "--audio-format", "mp3", "--audio-quality", "0"];
    case "wav": return ["-f", "ba/b", "-x", "--audio-format", "wav"];
    default: {
      // H.264 + AAC en MP4: lo que mejor se reproduce en Windows.
      const sort = quality && quality !== "best"
        ? `res:${Number(quality)},vcodec:h264,acodec:aac`
        : "vcodec:h264,res,acodec:aac";
      return ["-S", sort, "--merge-output-format", "mp4"];
    }
  }
}

// Comillas dobles para cmd/PowerShell. Se quitan las comillas internas y, en
// los nombres, los "%" (cmd los interpretaría como variables).
function q(value, { keepPercent = true } = {}) {
  let text = String(value).replace(/"/g, "");
  if (!keepPercent) text = text.replace(/%/g, "");
  return `"${text}"`;
}

/**
 * @param {object} p
 * @param {string} p.url     Enlace del video (YouTube, Vimeo, Loom...).
 * @param {string} p.output  Ruta relativa sin extensión, p. ej. "Curso/07 - Clase".
 * @param {string} [p.format]  mp4 | m4a | mp3 | wav
 * @param {string|number} [p.quality]  best | 1080 | 720 | 480 | 360
 * @param {string} [p.dir]   Carpeta base (la de descargas).
 */
function ytdlpCommand({ url, output, format = "mp4", quality = "best", dir = "~/Downloads" }) {
  const args = ytdlpFormatArgs(format, quality).map((a) => (a.startsWith("-") ? a : q(a)));
  return [
    "yt-dlp",
    "-P", q(dir),
    "--referer", q("https://www.skool.com/"),
    ...args,
    "-o", `${q(output, { keepPercent: false }).slice(0, -1)}.%(ext)s"`,
    q(url),
  ].join(" ");
}

// ---------- archivo de doble clic (.bat) ----------
// El .bat se guarda en la carpeta del curso y baja con yt-dlp los videos que el
// navegador no puede. Los títulos y los enlaces vienen de Skool (los escribe quien
// creó el curso), así que nada de eso puede acabar como un comando: todo va entre
// comillas dobles, sin comillas ni saltos de línea dentro, y los enlaces se
// reconstruyen o se descartan.

const YTDLP_BAT_NAME = "00 - Descargar videos de YouTube.bat";

// Texto entre comillas dobles para un .bat: sin comillas ni caracteres de control
// (no puede salirse de las comillas), sin barras invertidas al final (se comerían
// la comilla de cierre) y con "%" doblado ("%%" es un "%" literal).
function batQuoted(value) {
  return `"${String(value).replace(/["\u0000-\u001f\u007f]/g, "").replace(/\\+$/, "").replace(/%/g, "%%")}"`;
}

// yt-dlp sustituye "$NOMBRE" y "${NOMBRE}" en la ruta de salida por variables del
// sistema, y no hay forma de evitarlo: se quita el "$" que va delante de un nombre.
// ("$100" no cambia.) downskool hace lo mismo con los nombres que guarda él.
function plainDollar(text) {
  return String(text).replace(/\$(?=[A-Za-z_{])/g, "");
}

/**
 * Enlace que se puede escribir en el .bat, o null si no es de fiar. Un enlace de
 * YouTube se reconstruye desde el identificador del video; cualquier otro tiene
 * que ser http(s), no ser desmesurado y llevar solo caracteres normales de una dirección.
 * @param {string} link
 * @returns {string|null}
 */
function batchUrl(link) {
  let url;
  try {
    url = new URL(String(link));
  } catch {
    return null;
  }
  if ((url.protocol !== "https:" && url.protocol !== "http:") || url.username || url.password) return null;
  const host = url.hostname.replace(/^(www|m|music)\./, "");
  if (host === "youtu.be" || host === "youtube.com" || host === "youtube-nocookie.com") {
    const id = host === "youtu.be"
      ? url.pathname.split("/")[1]
      : url.searchParams.get("v") || (url.pathname.match(/^\/(?:embed|shorts|live|v)\/([^/]+)/) || [])[1];
    if (/^[A-Za-z0-9_-]{11}$/.test(id || "")) return `https://www.youtube.com/watch?v=${id}`;
  }
  if (url.href.length > 2000) return null;
  return /^https?:\/\/[A-Za-z0-9.-]+(:\d+)?\/[A-Za-z0-9\-._~:/?#[\]@!$&'()*+,;=%]*$/.test(url.href) ? url.href : null;
}

// ¿Sirve como ruta de salida dentro de la carpeta del curso? Relativa, con "/", sin
// subir de carpeta, sin empezar por "-" (parecería una opción) y de un largo razonable.
function batchOutput(output) {
  const text = String(output || "");
  return !!text && text.length <= 400 && !/[\\:"\u0000-\u001f]/.test(text) && !/^[/-]/.test(text) &&
    !text.split("/").some((part) => part === "" || part === "." || part === "..");
}

/**
 * Contenido del .bat de una carpeta de curso.
 * @param {object} p
 * @param {{ title: string, url: string, output: string }[]} p.videos  output: ruta sin
 *   extensión, relativa a la carpeta donde se guarda el .bat ("01 - Módulo/03 - Clase").
 * @param {string} [p.format]  mp4 | m4a | mp3 | wav
 * @param {string|number} [p.quality]
 * @param {string} [p.dir]  carpeta del curso (ruta completa), si el .bat no se va a
 *   guardar dentro de ella. Sin esto, trabaja en la carpeta donde está el propio .bat.
 * @returns {{ text: string, count: number, left: number }|null}  text: el archivo (con
 *   saltos de línea de Windows); count: videos incluidos; left: los que se dejaron fuera
 *   porque su enlace o su ruta no eran de fiar. null si no queda ninguno que incluir.
 */
function ytdlpBatch({ videos, format = "mp4", quality = "best", dir = "" }) {
  const list = (videos || [])
    .map((video) => ({ ...video, url: batchUrl(video.url), output: plainDollar(video.output || "") }))
    .filter((video) => video.url && batchOutput(video.output));
  if (!list.length) return null;
  const args = ytdlpFormatArgs(format, quality).map((a) => (a.startsWith("-") ? a : batQuoted(a))).join(" ");
  // Los bloques de instalar y de avisos van antes de la lista de videos, y cada salida
  // lleva su propia pausa: la ventana nunca se cierra sin que se pueda leer.
  const lines = [
    "@echo off",
    "setlocal DisableDelayedExpansion",
    "chcp 65001 >nul",
    "title downskool - videos con yt-dlp",
    // "%~dp0" es la carpeta donde está este archivo. pushd también entra en carpetas de red.
    `pushd ${dir ? batQuoted(dir) : '"%~dp0"'} || goto sincarpeta`,
    "where yt-dlp >nul 2>nul || goto instalar",
    "where ffmpeg >nul 2>nul || goto instalar",
    "goto descargar",
    "",
    ":instalar",
    "echo Faltan yt-dlp o FFmpeg, los programas gratuitos que descargan estos videos.",
    "where winget >nul 2>nul || goto sinwinget",
    'choice /c SN /n /m "Instalarlos ahora? Pulsa S para instalar o N para salir: "',
    "if errorlevel 2 goto salir",
    ...YTDLP_INSTALL,
    "echo(",
    "echo Si se instalaron bien, cierra esta ventana y haz doble clic de nuevo en este archivo.",
    "goto salir",
    "",
    ":sinwinget",
    "echo Instala yt-dlp desde https://github.com/yt-dlp/yt-dlp y FFmpeg desde https://ffmpeg.org",
    "echo y vuelve a hacer doble clic en este archivo.",
    "goto salir",
    "",
    ":sincarpeta",
    "echo No se pudo entrar en la carpeta del curso. Vuelve a descargarlo con downskool.",
    "",
    ":salir",
    "echo(",
    "pause",
    "exit /b",
    "",
    ":descargar",
    "set fallos=0",
    `echo Descargando ${list.length} video^(s^) en esta carpeta. No cierres la ventana.`,
  ];
  list.forEach((video, i) => {
    // En el nombre, "%" pasa a "%%" para yt-dlp (que usa "%" en sus plantillas).
    const template = `${video.output.replace(/%/g, "%%")}.%(ext)s`;
    lines.push(
      "echo(",
      `echo [${i + 1}/${list.length}] ${batQuoted(String(video.title || video.output).slice(0, 150))}`,
      // -P ".": en esta carpeta, aunque la configuración de yt-dlp diga otra.
      `yt-dlp --no-playlist -P "." --referer "https://www.skool.com/" ${args} -o ${batQuoted(template)} ${batQuoted(video.url)}`,
      "if not %errorlevel%==0 set /a fallos+=1",
    );
  });
  lines.push(
    "echo(",
    "if %fallos%==0 goto listo",
    `echo Terminado, pero %fallos% de ${list.length} no se pudieron descargar. Haz doble clic otra vez para reintentarlos.`,
    "goto fin",
    ":listo",
    "echo Listo: los videos quedaron junto a las demás lecciones del curso.",
    ":fin",
    "echo(",
    "pause",
  );
  return { text: `${lines.join("\r\n")}\r\n`, count: list.length, left: (videos || []).length - list.length };
}

// Carpeta de descargas a partir de la ruta completa de un archivo ya descargado.
// `relative` es la ruta que se pidió (p. ej. "Curso/01 - Clase.mp4").
function downloadsDirFrom(fullPath, relative) {
  if (!fullPath) return null;
  const sep = fullPath.includes("\\") ? "\\" : "/";
  const depth = String(relative || "").split("/").length;
  const parts = fullPath.split(sep);
  if (parts.length <= depth) return null;
  return parts.slice(0, parts.length - depth).join(sep);
}

const DownskoolYtDlp = {
  YTDLP_INSTALL, YTDLP_BAT_NAME, ytdlpFormatArgs, ytdlpCommand, batQuoted, plainDollar, batchUrl, ytdlpBatch, downloadsDirFrom,
};
if (typeof module !== "undefined") module.exports = DownskoolYtDlp;
else self.DownskoolYtDlp = DownskoolYtDlp;
