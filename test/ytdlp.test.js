const test = require("node:test");
const assert = require("node:assert");
const { ytdlpCommand, ytdlpFormatArgs, downloadsDirFrom, batchUrl, ytdlpBatch, YTDLP_BAT_NAME } = require("../src/ytdlp.js");

test("comando MP4 con calidad y nombre con tildes", () => {
  const cmd = ytdlpCommand({
    url: "https://www.youtube.com/watch?v=abc123",
    output: "Cómo Vender/07 - Recurso CUESTIONARIO",
    format: "mp4",
    quality: "720",
    dir: "C:\\Users\\dipal\\Downloads",
  });
  assert.equal(cmd,
    'yt-dlp -P "C:\\Users\\dipal\\Downloads" --referer "https://www.skool.com/" ' +
    '-S "res:720,vcodec:h264,acodec:aac" --merge-output-format "mp4" ' +
    '-o "Cómo Vender/07 - Recurso CUESTIONARIO.%(ext)s" "https://www.youtube.com/watch?v=abc123"');
});

test("formatos de audio y limpieza de comillas y %", () => {
  assert.deepEqual(ytdlpFormatArgs("mp3"), ["-f", "ba/b", "-x", "--audio-format", "mp3", "--audio-quality", "0"]);
  assert.deepEqual(ytdlpFormatArgs("wav").slice(-2), ["--audio-format", "wav"]);
  assert.deepEqual(ytdlpFormatArgs("mp4", "best"), ["-S", "vcodec:h264,res,acodec:aac", "--merge-output-format", "mp4"]);
  const cmd = ytdlpCommand({ url: "https://youtu.be/x", output: 'Clase "100%" real', format: "m4a" });
  assert.match(cmd, /-o "Clase 100 real\.%\(ext\)s"/);
  assert.match(cmd, /-P "~\/Downloads"/);
});

test("carpeta de descargas desde la ruta de un archivo ya bajado", () => {
  assert.equal(downloadsDirFrom("C:\\Users\\dipal\\Downloads\\Cómo Vender\\01 - Intro (1).mp4", "Cómo Vender/01 - Intro.mp4"),
    "C:\\Users\\dipal\\Downloads");
  assert.equal(downloadsDirFrom("/home/ana/Descargas/clase.mp3", "clase.mp3"), "/home/ana/Descargas");
  assert.equal(downloadsDirFrom("", "x.mp4"), null);
});

test("enlaces que se pueden escribir en el .bat", () => {
  // YouTube, en cualquiera de sus formas, se reconstruye desde el identificador.
  for (const link of [
    "https://www.youtube.com/watch?v=dQw4w9WgXcQ&list=PL123&t=10s",
    "https://youtu.be/dQw4w9WgXcQ?si=abc",
    "https://www.youtube.com/embed/dQw4w9WgXcQ?rel=0",
    "https://www.youtube-nocookie.com/embed/dQw4w9WgXcQ",
    "https://m.youtube.com/shorts/dQw4w9WgXcQ",
    "http://youtube.com/live/dQw4w9WgXcQ",
  ]) assert.equal(batchUrl(link), "https://www.youtube.com/watch?v=dQw4w9WgXcQ", link);
  assert.equal(batchUrl("https://vimeo.com/123456789?h=abc123"), "https://vimeo.com/123456789?h=abc123");
  assert.equal(batchUrl("https://www.loom.com/share/0a1b2c3d"), "https://www.loom.com/share/0a1b2c3d");
  // Lo que no es una dirección normal se descarta: no puede acabar como un comando.
  for (const bad of [
    "javascript:alert(1)", "file:///C:/Windows/System32/calc.exe", "no es un enlace", "", null,
    "https://user:pass@example.com/video", "https://example.com/a^b", "https://example.com/a|b",
  ]) assert.equal(batchUrl(bad), null, String(bad));
  // Comillas, espacios y saltos de línea quedan codificados o fuera; nunca tal cual.
  for (const sneaky of ['https://example.com/v" & calc.exe & "', "https://example.com/v\r\ncalc.exe", "https://youtu.be/abc\" & calc & \""]) {
    const safe = batchUrl(sneaky);
    assert.ok(safe === null || !/["\s^|<>]/.test(safe), `${sneaky} -> ${safe}`);
  }
});

test("archivo .bat de doble clic para una carpeta de curso", () => {
  const bat = ytdlpBatch({
    format: "mp4",
    quality: "720",
    videos: [
      { title: "Demo en YouTube", url: "https://www.youtube.com/watch?v=dQw4w9WgXcQ", output: "01 - Fundamentos/03 - Demo en YouTube" },
      { title: 'Clase "100%" & más', url: "https://youtu.be/aaaaaaaaaaa", output: "02 - Práctica/01 - Clase 100% & más" },
      { title: "Enlace raro", url: "javascript:alert(1)", output: "02 - Práctica/02 - Enlace raro" },
    ],
  });
  assert.equal(bat.count, 2);
  assert.equal(bat.left, 1);
  const lines = bat.text.split("\r\n");
  assert.equal(bat.text.endsWith("\r\n"), true);
  assert.equal(bat.text.replace(/\r\n/g, "").includes("\n"), false); // solo saltos de línea de Windows
  assert.deepEqual(lines.slice(0, 4), ["@echo off", "chcp 65001 >nul", "title downskool - videos con yt-dlp", 'cd /d "%~dp0"']);
  assert.ok(lines.includes('yt-dlp --referer "https://www.skool.com/" -S "res:720,vcodec:h264,acodec:aac" --merge-output-format "mp4" ' +
    '-o "01 - Fundamentos/03 - Demo en YouTube.%%(ext)s" "https://www.youtube.com/watch?v=dQw4w9WgXcQ"'));
  // "%" del nombre: doblado para yt-dlp y otra vez para el .bat. Las comillas del título desaparecen.
  assert.ok(lines.includes('echo [2/2] "Clase 100%% & más"'));
  assert.ok(lines.some((line) => line.includes('-o "02 - Práctica/01 - Clase 100%%%% & más.%%(ext)s" "https://www.youtube.com/watch?v=aaaaaaaaaaa"')));
  assert.equal(bat.text.includes("javascript"), false);
  assert.equal(ytdlpBatch({ videos: [{ title: "x", url: "nada", output: "x" }] }), null);
  assert.equal(ytdlpBatch({ videos: [] }), null);
  assert.match(YTDLP_BAT_NAME, /\.bat$/);
  // Con la carpeta del curso indicada (el .bat se guarda en otro sitio), entra en ella.
  const elsewhere = ytdlpBatch({ dir: "C:\\Users\\dipal\\Documents\\Imperio 100%\\Curso\\", videos: [{ title: "x", url: "https://youtu.be/aaaaaaaaaaa", output: "01 - x" }] });
  assert.ok(elsewhere.text.split("\r\n").includes('cd /d "C:\\Users\\dipal\\Documents\\Imperio 100%%\\Curso" || goto sincarpeta'));
  assert.equal(elsewhere.text.includes("%~dp0"), false);
});

test("nada de lo que venga de Skool puede salirse de las comillas en el .bat", () => {
  const evil = 'x" & calc.exe & echo "\r\ncalc.exe\n%COMSPEC% ^& !x!';
  const bat = ytdlpBatch({ videos: [{ title: evil, url: `https://vimeo.com/1?x=${encodeURIComponent(evil)}`, output: `Curso/${evil}` }] });
  for (const line of bat.text.split("\r\n")) {
    // Cada línea tiene un número par de comillas, y fuera de ellas no hay nada que venga del título.
    assert.equal((line.match(/"/g) || []).length % 2, 0, line);
    const outside = line.replace(/"[^"]*"/g, "");
    assert.equal(/calc|COMSPEC/.test(outside), false, line);
  }
  // Ninguna línea empieza por algo que no sea de la plantilla.
  const starts = new Set(bat.text.split("\r\n").filter(Boolean).map((line) => line.split(" ")[0]));
  for (const word of starts) assert.ok(["@echo", "chcp", "title", "cd", "where", "set", "echo", "echo.", "yt-dlp", "if", "goto", ":listo", ":instalar", ":sinwinget", ":sincarpeta", ":fin", "choice", "winget", "pause"].includes(word), word);
  // Los "%" van siempre doblados (no hay variables que cmd pueda expandir).
  assert.equal(/(^|[^%])%COMSPEC%/.test(bat.text), false);
});
