const test = require("node:test");
const assert = require("node:assert");
const { ytdlpCommand, ytdlpFormatArgs, downloadsDirFrom, batQuoted, plainDollar, batchUrl, batchOutput, ytdlpBatch, YTDLP_BAT_NAME } = require("../src/ytdlp.js");
const { isSafeName } = require("../src/attachments.js");

test("comando MP4 con calidad y nombre con tildes", () => {
  const cmd = ytdlpCommand({
    url: "https://www.youtube.com/watch?v=abc123",
    output: "Cómo Vender/07 - Recurso CUESTIONARIO",
    format: "mp4",
    quality: "720",
    dir: "C:\\Users\\ana\\Downloads",
  });
  assert.equal(cmd,
    'yt-dlp -P "C:\\Users\\ana\\Downloads" --referer "https://www.skool.com/" ' +
    '-S "res:720,vcodec:h264,acodec:aac" --merge-output-format "mp4" ' +
    '-o "Cómo Vender/07 - Recurso CUESTIONARIO.%(ext)s" "https://www.youtube.com/watch?v=abc123"');
});

test("formatos de audio y limpieza de comillas y %", () => {
  assert.deepEqual(ytdlpFormatArgs("mp3"), ["-f", "ba/b", "-x", "--audio-format", "mp3", "--audio-quality", "0"]);
  assert.deepEqual(ytdlpFormatArgs("wav").slice(-2), ["--audio-format", "wav"]);
  assert.deepEqual(ytdlpFormatArgs("mp4", "best"), ["-S", "vcodec:h264,res,acodec:aac", "--merge-output-format", "mp4"]);
  const cmd = ytdlpCommand({ url: "https://youtu.be/x", output: "Clase 100 real", format: "m4a" });
  assert.match(cmd, /-o "Clase 100 real\.%\(ext\)s"/);
  assert.match(cmd, /-P "~\/Downloads"/);
});

test("carpeta de descargas desde la ruta de un archivo ya bajado", () => {
  assert.equal(downloadsDirFrom("C:\\Users\\ana\\Downloads\\Cómo Vender\\01 - Intro (1).mp4", "Cómo Vender/01 - Intro.mp4"),
    "C:\\Users\\ana\\Downloads");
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
  assert.equal(batchUrl("https://www.youtube.com/playlist?list=PL123"), "https://www.youtube.com/playlist?list=PL123");
  // Solo servidores de video conocidos, mirando el servidor de verdad: que la dirección
  // nombre a YouTube o a Vimeo en otra parte no la convierte en uno de ellos.
  for (const other of [
    "https://example.com/video.mp4", "https://example.com/?u=youtube.com/watch", "https://youtube.com.example.org/watch?v=dQw4w9WgXcQ",
    "https://notvimeo.com/1", "http://vimeo.com/1", "https://vimeo.com:8443/1", "https://127.0.0.1/vimeo.com",
  ]) assert.equal(batchUrl(other), null, other);
  // Lo que no es una dirección normal se descarta: no puede acabar como un comando.
  for (const bad of [
    "javascript:alert(1)", "file:///C:/Windows/System32/calc.exe", "no es un enlace", "", null,
    "https://user:pass@vimeo.com/video", "https://vimeo.com/a^b", "https://vimeo.com/a|b",
  ]) assert.equal(batchUrl(bad), null, String(bad));
  // Comillas, espacios y saltos de línea quedan codificados o fuera; nunca tal cual.
  for (const sneaky of ['https://vimeo.com/v" & calc.exe & "', "https://vimeo.com/v\r\ncalc.exe", "https://youtu.be/abc\" & calc & \""]) {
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
  assert.deepEqual(lines.slice(0, 5), ["@echo off", "setlocal DisableDelayedExpansion", "chcp 65001 >nul", "title downskool - videos con yt-dlp", 'pushd "%~dp0" || goto sincarpeta']);
  assert.ok(lines.includes('yt-dlp --no-playlist -P "." --referer "https://www.skool.com/" -S "res:720,vcodec:h264,acodec:aac" --merge-output-format "mp4" ' +
    '-o "01 - Fundamentos/03 - Demo en YouTube.%%(ext)s" "https://www.youtube.com/watch?v=dQw4w9WgXcQ"'));
  // "%" del nombre: doblado para yt-dlp y otra vez para el .bat. Las comillas del título desaparecen.
  assert.ok(lines.includes('echo [2/2] "Clase 100%% & más"'));
  assert.ok(lines.some((line) => line.includes('-o "02 - Práctica/01 - Clase 100%%%% & más.%%(ext)s" "https://www.youtube.com/watch?v=aaaaaaaaaaa"')));
  assert.equal(bat.text.includes("javascript"), false);
  assert.equal(ytdlpBatch({ videos: [{ title: "x", url: "nada", output: "x" }] }), null);
  assert.equal(ytdlpBatch({ videos: [] }), null);
  assert.match(YTDLP_BAT_NAME, /\.bat$/);
  // Los avisos van antes de la lista de videos y toda salida pasa por una pausa.
  const at = (label) => lines.indexOf(label);
  assert.ok(at(":instalar") < at(":descargar") && at(":sincarpeta") < at(":descargar") && at(":salir") < at(":descargar"));
  assert.deepEqual(lines.slice(at(":salir"), at(":salir") + 4), [":salir", "echo(", "pause", "exit /b"]);
  assert.deepEqual(lines.slice(-4), [":fin", "echo(", "pause", ""]);
  // Con la carpeta del curso indicada (el .bat se guarda en otro sitio), entra en ella.
  const elsewhere = ytdlpBatch({ dir: "C:\\Users\\ana\\Documents\\Imperio 100%\\Curso\\", videos: [{ title: "x", url: "https://youtu.be/aaaaaaaaaaa", output: "01 - x" }] });
  assert.ok(elsewhere.text.split("\r\n").includes('pushd "C:\\Users\\ana\\Documents\\Imperio 100%%\\Curso" || goto sincarpeta'));
  assert.equal(elsewhere.text.includes("%~dp0"), false);
});

// Líneas fijas de la plantilla: lo que queda de cada línea al quitarle lo que va entre comillas.
const FIXED = [
  /^$/, /^@echo off$/, /^setlocal DisableDelayedExpansion$/, /^chcp 65001 >nul$/, /^title downskool - videos con yt-dlp$/,
  /^pushd  \|\| goto sincarpeta$/, /^where (yt-dlp|ffmpeg) >nul 2>nul \|\| goto instalar$/, /^where winget >nul 2>nul \|\| goto sinwinget$/,
  /^goto (descargar|salir|fin|listo)$/, /^:(instalar|sinwinget|sincarpeta|salir|descargar|listo|fin)$/,
  /^echo\($/, /^pause$/, /^exit \/b$/, /^set fallos=0$/, /^choice \/c SN \/n \/m $/, /^if errorlevel 2 goto salir$/,
  /^winget install (yt-dlp\.yt-dlp|Gyan\.FFmpeg)$/, /^if not %errorlevel%==0 set \/a fallos\+=1$/, /^if %fallos%==0 goto listo$/,
  /^echo \[\d+\/\d+\] $/, /^echo [A-Za-zÁ-ú ,.:^()\d%/-]+$/,
  /^yt-dlp --no-playlist -P  --referer  (-[A-Za-z-]+ ?| )+ -o  $/,
];

test("nada de lo que venga de Skool puede salirse de las comillas en el .bat", () => {
  // Títulos, rutas y enlaces con comillas, saltos de línea, tabuladores y símbolos de cmd.
  const odd = 'x" & y & echo "\r\nz\n%COMSPEC% ^& !x! \t\u001a\u007f $HOME ${HOME} | < > ( ) \\';
  for (const dir of ["", `C:\\Cursos\\${odd}`]) {
    const bat = ytdlpBatch({
      dir,
      videos: [
        { title: odd, url: `https://vimeo.com/1?x=${encodeURIComponent(odd)}`, output: "Curso/01 - x & y ^ ! $HOME ${HOME} 100%" },
        { title: "", url: "https://youtu.be/aaaaaaaaaaa", output: "02 - z" },
      ],
    });
    assert.equal(bat.count, 2);
    for (const line of bat.text.split("\r\n")) {
      // Sin caracteres de control, con las comillas emparejadas, y lo que queda fuera
      // de ellas es siempre una línea fija de la plantilla.
      assert.equal(/[\u0000-\u001f\u007f]/.test(line), false, JSON.stringify(line));
      assert.equal((line.match(/"/g) || []).length % 2, 0, line);
      const outside = line.replace(/"[^"]*"/g, "");
      assert.ok(FIXED.some((pattern) => pattern.test(outside)), `fuera de las comillas: ${JSON.stringify(outside)}`);
      // Dentro de las comillas, los "%" van siempre en pares (no hay variables que cmd pueda expandir),
      // salvo la carpeta del propio archivo.
      for (const quoted of line.match(/"[^"]*"/g) || []) {
        if (quoted === '"%~dp0"') continue;
        for (const run of quoted.match(/%+/g) || []) assert.equal(run.length % 2, 0, quoted);
        assert.equal(/\\"$/.test(quoted), false, quoted); // nada acaba en barra invertida antes de la comilla
      }
    }
    // yt-dlp no encuentra "$NOMBRE" que sustituir en la ruta de salida.
    assert.equal(/-o "[^"]*\$[A-Za-z_{]/.test(bat.text), false);
  }
});

test("lo que no encaja en el .bat se deja fuera en vez de escribirse a medias", () => {
  const ok = { title: "bien", url: "https://youtu.be/aaaaaaaaaaa", output: "01 - bien" };
  const outputs = ["../fuera", "a/../../b", "/raiz", "C:/disco", "a\\b", "-o opcion", "a//b", "./x", "", "x".repeat(401)];
  for (const output of outputs) {
    const bat = ytdlpBatch({ videos: [ok, { title: "x", url: ok.url, output }] });
    assert.equal(bat.count, 1, output);
    assert.equal(bat.left, 1, output);
  }
  // Un enlace desmesurado tampoco entra; un título larguísimo se acorta al mostrarlo.
  assert.equal(batchUrl(`https://vimeo.com/${"a".repeat(2100)}`), null);
  const long = ytdlpBatch({ videos: [{ ...ok, title: "t".repeat(5000) }] });
  for (const line of long.text.split("\r\n")) assert.ok(line.length < 1000, `${line.length}`);
  // Los ayudantes, por separado.
  assert.equal(batQuoted('a"b\r\nc%d\\\\'), '"abc%%d"');
  assert.equal(plainDollar("Gana $100 con $HOME, ${USER}, $(x) y `y`"), "Gana 100 con HOME, {USER}, (x) y y");
  assert.equal(batchOutput("01 - bien/02 - clase"), true);
});

test("en la carpeta del curso no puede haber un adjunto que cmd tome por un programa", () => {
  // El .bat llama a estos programas por su nombre desde la carpeta del curso: ningún
  // adjunto puede guardarse con un nombre que Windows ejecute en su lugar.
  for (const program of ["yt-dlp", "ffmpeg", "where", "choice", "winget", "echo"]) {
    for (const ext of ["com", "exe", "bat", "cmd", "vbs", "vbe", "js", "jse", "wsf", "wsh", "msc", "ps1", "py", "pyw", "scr", "pif", "lnk"]) {
      assert.equal(isSafeName(`${program}.${ext}`), false, `${program}.${ext}`);
    }
  }
});

test("la línea para copiar y pegar sigue las mismas reglas que el .bat", () => {
  const base = { format: "mp4", quality: "best", dir: "C:\\Users\\ana\\Downloads" };
  // Símbolos que una terminal sustituye dentro de comillas dobles: en el nombre se quitan...
  const odd = "Curso/01 - x $(y) `z` $HOME w";
  // Lo que no se puede escribir sin riesgo entre comillas dobles no se "limpia": no hay línea.
  // Vale para el nombre, para la carpeta y para las comillas tipográficas, que PowerShell
  // trata como comillas normales.
  for (const risky of ["Curso/01 - 100% real", "Curso/01 - %TEMP%", "Curso/01 - \u201ccita\u201d", "Curso/01 - \u2018x\u2019", "Curso/01 - \u201ex"]) {
    assert.equal(ytdlpCommand({ ...base, url: "https://youtu.be/aaaaaaaaaaa", output: risky }), null, risky);
    assert.ok(ytdlpCommand({ ...base, shell: "posix", url: "https://youtu.be/aaaaaaaaaaa", output: risky }), risky);
  }
  for (const dir of ["C:\\Cursos 100%", "C:\\Cursos $x", "C:\\Cursos \u201cmíos\u201d", "C:\\Cursos `x`"]) {
    assert.equal(ytdlpCommand({ ...base, dir, url: "https://youtu.be/aaaaaaaaaaa", output: "01 - x" }), null, dir);
  }
  // En el .bat (que corre en el Símbolo del sistema) las comillas tipográficas son texto normal.
  assert.ok(ytdlpBatch({ videos: [{ title: "x", url: "https://youtu.be/aaaaaaaaaaa", output: "01 - \u201ccita\u201d" }] }).text.includes('-o "01 - \u201ccita\u201d.%%(ext)s"'));
  // (Una ruta con comillas o saltos de línea ni siquiera da línea.)
  for (const broken of ['Curso/01 "q"', "Curso/01\r\nx"]) assert.equal(ytdlpCommand({ ...base, url: "https://youtu.be/aaaaaaaaaaa", output: broken }), null);
  for (const shell of ["cmd", "posix"]) {
    const line = ytdlpCommand({ ...base, shell, url: "https://youtu.be/aaaaaaaaaaa", output: odd });
    assert.equal(/[\u0000-\u001f\u007f]/.test(line), false, shell);
    assert.equal(/[$`]/.test(line), false, `${shell}: ${line}`);
    if (shell === "cmd") {
      assert.equal((line.match(/"/g) || []).length % 2, 0, line);
      // El único "%" es el de la plantilla de yt-dlp.
      assert.deepEqual(line.match(/%[^(]/g), null, line);
      assert.ok(line.endsWith('"https://www.youtube.com/watch?v=aaaaaaaaaaa"'), line);
    } else {
      // Entre comillas simples no se sustituye nada; no queda ninguna comilla simple suelta.
      assert.equal(line.replace(/'\\''/g, "").split("'").length % 2, 1, line);
      assert.ok(line.endsWith("'https://www.youtube.com/watch?v=aaaaaaaaaaa'"), line);
    }
  }
  // ...y un enlace que los lleve no se ofrece en Windows (en una terminal de macOS o Linux
  // va entre comillas simples, donde no significan nada).
  const percent = "https://vimeo.com/1?t=%50ATH%25";
  assert.equal(ytdlpCommand({ ...base, url: percent, output: "01 - x" }), null);
  assert.ok(ytdlpCommand({ ...base, shell: "posix", url: percent, output: "01 - x" }).endsWith(`'${percent}'`));
  assert.equal(ytdlpCommand({ ...base, url: "https://vimeo.com/1?x=$(y)", output: "01 - x" }), null);
  // Un enlace que no es de un servidor de video, o una ruta que se sale, no dan línea.
  assert.equal(ytdlpCommand({ ...base, url: "https://example.com/v.mp4", output: "01 - x" }), null);
  assert.equal(ytdlpCommand({ ...base, url: "javascript:alert(1)", output: "01 - x" }), null);
  assert.equal(ytdlpCommand({ ...base, url: "https://youtu.be/aaaaaaaaaaa", output: "../fuera" }), null);
  assert.equal(ytdlpCommand({ ...base, url: "https://youtu.be/aaaaaaaaaaa", output: "-o x" }), null);
  // Una comilla simple en la ruta se escapa bien en una terminal de macOS o Linux.
  assert.ok(ytdlpCommand({ ...base, shell: "posix", url: "https://youtu.be/aaaaaaaaaaa", output: "01 - it's" }).includes(`-o '01 - it'\\''s.%(ext)s'`));
});
