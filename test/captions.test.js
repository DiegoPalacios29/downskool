const test = require("node:test");
const assert = require("node:assert");
const {
  TRANSCRIPT_FORMATS, transcriptFormat, transcriptPath, parseTime, parseVtt, mergeSegments, paragraphs,
  toVtt, toSrt, toTxt, toMarkdown, renderTranscript, pickTrack,
} = require("../src/captions.js");
const { parseSubtitles } = require("../src/hls.js");
const { linkLabel, indexMarkdown } = require("../src/courseindex.js");

const VTT = `WEBVTT

NOTE creado para la prueba

STYLE
::cue { color: white }

1
00:00:01.000 --> 00:00:03.500 align:start position:10%
<v Ana>Hola a <i>todos</i>.</v>

00:00:03.500 --> 00:00:06.000
Hoy vemos c&oacute;mo &amp; por qu&eacute;
montar el flujo.

01:02:03.250 --> 01:02:05.000
Y con esto <00:00:04.000><c>terminamos</c>.
`;

test("tiempos de los subtítulos", () => {
  assert.equal(parseTime("00:00:01.000"), 1);
  assert.equal(parseTime("01:02:03.250"), 3723.25);
  assert.equal(parseTime("02:03.5"), 123.5);
  assert.equal(parseTime("00:00:01,250"), 1.25);
  assert.equal(parseTime("no es un tiempo"), null);
});

test("leer un archivo WebVTT", () => {
  const { cues, offset, mapped } = parseVtt(VTT);
  assert.equal(offset, 0);
  assert.equal(mapped, false);
  assert.deepEqual(cues, [
    { start: 1, end: 3.5, lines: ["Hola a todos."] },
    { start: 3.5, end: 6, lines: ["Hoy vemos cómo & por qué", "montar el flujo."] },
    { start: 3723.25, end: 3725, lines: ["Y con esto terminamos."] },
  ]);
  // Saltos de línea de Windows, marca de orden de bytes y un subtítulo vacío.
  assert.deepEqual(parseVtt("﻿WEBVTT\r\n\r\n00:01.000 --> 00:02.000\r\nUno\r\n\r\n00:02.000 --> 00:03.000\r\n \r\n").cues,
    [{ start: 1, end: 2, lines: ["Uno"] }]);
  assert.deepEqual(parseVtt("").cues, []);
  assert.deepEqual(parseVtt("esto no son subtítulos").cues, []);
});

test("juntar los trozos de una pista: en orden, sin repetidos y con su desfase", () => {
  const part = (map, body) => parseVtt(`WEBVTT\n${map}\n\n${body}`);
  // Mismo desfase en todos (lo habitual): los tiempos no se mueven.
  const same = "X-TIMESTAMP-MAP=LOCAL:00:00:00.000,MPEGTS:900000";
  const merged = mergeSegments([
    part(same, "00:00:08.000 --> 00:00:11.000\nCruza dos trozos\n\n00:00:02.000 --> 00:00:04.000\nPrimero"),
    part(same, "00:00:08.000 --> 00:00:11.000\nCruza dos trozos\n\n00:00:12.000 --> 00:00:14.000\nÚltimo"),
    parseVtt("WEBVTT\n\n"),
  ]);
  assert.deepEqual(merged.map((cue) => [cue.start, cue.lines[0]]), [[2, "Primero"], [8, "Cruza dos trozos"], [12, "Último"]]);
  // Cada trozo con tiempos propios y su desfase: se colocan uno tras otro.
  const shifted = mergeSegments([
    part("X-TIMESTAMP-MAP=MPEGTS:900000,LOCAL:00:00:00.000", "00:00:01.000 --> 00:00:02.000\nA"),
    part("X-TIMESTAMP-MAP=MPEGTS:1800000,LOCAL:00:00:00.000", "00:00:01.000 --> 00:00:02.000\nB"),
  ]);
  assert.deepEqual(shifted.map((cue) => [cue.start, cue.end, cue.lines[0]]), [[1, 2, "A"], [11, 12, "B"]]);
  assert.deepEqual(mergeSegments([]), []);
});

test("subtítulos en .vtt y .srt", () => {
  const { cues } = parseVtt(VTT);
  assert.equal(toVtt(cues.slice(0, 2)),
    "WEBVTT\n\n00:00:01.000 --> 00:00:03.500\nHola a todos.\n\n00:00:03.500 --> 00:00:06.000\nHoy vemos cómo &amp; por qué\nmontar el flujo.\n");
  assert.equal(toSrt(cues.slice(1)),
    "1\n00:00:03,500 --> 00:00:06,000\nHoy vemos cómo & por qué\nmontar el flujo.\n\n2\n01:02:03,250 --> 01:02:05,000\nY con esto terminamos.\n");
  // Una flecha dentro del texto no se confunde con otro subtítulo.
  assert.equal(toVtt([{ start: 0, end: 1, lines: ["a --> b"] }]), "WEBVTT\n\n00:00:00.000 --> 00:00:01.000\na -&gt; b\n");
  // "&" y "<" se escriben como entidades, para que al leerlo no parezcan etiquetas.
  const signs = [{ start: 0, end: 1, lines: ["si a < b y c > d & e"] }];
  assert.equal(toVtt(signs).includes("si a &lt; b y c &gt; d &amp; e"), true);
  assert.deepEqual(parseVtt(toVtt(signs)).cues, signs);
  // Lo que se escribe se puede volver a leer igual.
  assert.deepEqual(parseVtt(toVtt(cues)).cues, cues);
});

test("texto corrido: sin líneas repetidas y en párrafos", () => {
  // Subtítulos automáticos: cada uno repite la línea anterior y añade una.
  const rolling = [
    { start: 0, end: 2, lines: ["Bienvenidos al curso."] },
    { start: 2, end: 4, lines: ["Bienvenidos al curso.", "Hoy vemos el primer módulo"] },
    { start: 4, end: 6, lines: ["Hoy vemos el primer módulo", "y sus tres lecciones."] },
    { start: 10, end: 12, lines: ["Empezamos."] }, // tras una pausa: párrafo nuevo
  ];
  assert.deepEqual(paragraphs(rolling), [
    { start: 0, text: "Bienvenidos al curso. Hoy vemos el primer módulo y sus tres lecciones." },
    { start: 10, text: "Empezamos." },
  ]);
  assert.equal(toTxt(rolling), "Bienvenidos al curso. Hoy vemos el primer módulo y sus tres lecciones.\n\nEmpezamos.\n");
  // Sin pausas, un párrafo largo se corta al acabar una frase.
  const long = Array.from({ length: 40 }, (_, i) => ({ start: i, end: i + 1, lines: [`Frase número ${i} del video.`] }));
  const cut = paragraphs(long);
  assert.ok(cut.length > 1 && cut.every((p) => p.text.length < 700 && /\.$/.test(p.text)), `${cut.length}`);
  assert.equal(cut.map((p) => p.text).join(" "), long.map((cue) => cue.lines[0]).join(" "));
  assert.equal(toTxt([]), "");
});

test("transcripción en Markdown", () => {
  const cues = [{ start: 0, end: 2, lines: ["Usa *asteriscos* y [corchetes]."] }, { start: 3725, end: 3727, lines: ["Fin."] }];
  assert.equal(toMarkdown(cues, { title: "01 - Intro_", language: "es" }),
    "# 01 - Intro\\_\n\nTranscripción de los subtítulos del video (es).\n\n" +
    "**[00:00:00]** Usa \\*asteriscos\\* y \\[corchetes\\].\n\n**[01:02:05]** Fin.\n");
  assert.equal(toMarkdown([], { title: "x" }), "");
});

test("formato pedido y ruta de la transcripción", () => {
  assert.deepEqual(Object.keys(TRANSCRIPT_FORMATS), ["txt", "md", "srt", "vtt"]);
  assert.equal(transcriptFormat("srt"), "srt");
  assert.equal(transcriptFormat("exe"), "txt");
  assert.equal(transcriptFormat(undefined), "txt");
  // Los subtítulos, con el nombre del video; el texto, aparte del .md de la lección.
  assert.equal(transcriptPath("Curso/01 - Intro", "srt"), "Curso/01 - Intro.srt");
  assert.equal(transcriptPath("Curso/01 - Intro", "vtt"), "Curso/01 - Intro.vtt");
  assert.equal(transcriptPath("Curso/01 - Intro", "txt"), "Curso/01 - Intro - transcripción.txt");
  assert.equal(transcriptPath("Curso/01 - Intro", "md"), "Curso/01 - Intro - transcripción.md");
  const cues = [{ start: 1, end: 2, lines: ["Hola."] }];
  assert.equal(renderTranscript(cues, "txt"), "Hola.\n");
  assert.equal(renderTranscript(cues, "srt"), "1\n00:00:01,000 --> 00:00:02,000\nHola.\n");
  assert.match(renderTranscript(cues, "vtt"), /^WEBVTT\n\n00:00:01\.000 --> 00:00:02\.000\nHola\.\n$/);
  assert.match(renderTranscript(cues, "md", { title: "T" }), /^# T\n/);
  assert.equal(renderTranscript([], "txt"), "");
});

test("pistas de subtítulos de la lista y cuál se usa", () => {
  const master = [
    "#EXTM3U",
    '#EXT-X-MEDIA:TYPE=AUDIO,GROUP-ID="aud",NAME="audio",DEFAULT=YES,URI="audio/list.m3u8"',
    '#EXT-X-MEDIA:TYPE=SUBTITLES,GROUP-ID="sub",NAME="English",LANGUAGE="en",AUTOSELECT=YES,URI="text/en.m3u8?token=t"',
    '#EXT-X-MEDIA:TYPE=SUBTITLES,GROUP-ID="sub",NAME="Español",LANGUAGE="es-419",URI="text/es.m3u8"',
    '#EXT-X-MEDIA:TYPE=SUBTITLES,GROUP-ID="sub",NAME="Rótulos",LANGUAGE="es",FORCED=YES,URI="text/forced.m3u8"',
    '#EXT-X-MEDIA:TYPE=CLOSED-CAPTIONS,GROUP-ID="cc",NAME="CC",INSTREAM-ID="CC1"',
    '#EXT-X-STREAM-INF:BANDWIDTH=800000,RESOLUTION=640x360,SUBTITLES="sub"',
    "360/list.m3u8",
  ].join("\n");
  const tracks = parseSubtitles(master, "https://stream.example.com/abc.m3u8?token=t");
  assert.deepEqual(tracks.map((t) => [t.uri, t.language, t.name, t.isDefault, t.forced]), [
    ["https://stream.example.com/text/en.m3u8?token=t", "en", "English", false, false],
    ["https://stream.example.com/text/es.m3u8", "es-419", "Español", false, false],
    ["https://stream.example.com/text/forced.m3u8", "es", "Rótulos", false, true],
  ]);
  // Sin pista por defecto: la del idioma de la persona; si no hay, la primera.
  assert.equal(pickTrack(tracks, ["es-CL", "en"]).name, "Español");
  assert.equal(pickTrack(tracks, ["fr"]).name, "English");
  assert.equal(pickTrack(tracks).name, "English");
  // La marcada por defecto manda; una "forzada" nunca se usa.
  assert.equal(pickTrack([...tracks, { uri: "x", language: "pt", name: "Português", isDefault: true, forced: false }], ["es"]).name, "Português");
  assert.equal(pickTrack([tracks[2]], ["es"]), null);
  assert.equal(pickTrack([], ["es"]), null);
  assert.deepEqual(parseSubtitles("#EXTM3U\n#EXT-X-STREAM-INF:BANDWIDTH=1\nlist.m3u8", "https://x/y.m3u8"), []);
});

test("el índice enlaza la transcripción con su nombre", () => {
  assert.equal(linkLabel("Curso/01 - Intro - transcripción.txt"), "transcripción");
  assert.equal(linkLabel("Curso/01 - Intro - transcripción.md"), "transcripción");
  assert.equal(linkLabel("Curso/01 - Intro.srt"), "subtítulos");
  assert.equal(linkLabel("Curso/01 - Intro.vtt"), "subtítulos");
  assert.equal(linkLabel("Curso/01 - Intro.md"), "texto"); // el texto de la lección sigue siendo "texto"
  const index = indexMarkdown({ title: "Curso", url: "https://www.skool.com/g/classroom/x", date: "hoy" }, [
    { title: "Intro", number: 1, state: "saved", files: ["01 - Intro.mp4", "01 - Intro.md", "01 - Intro - transcripción.md"], attachments: [] },
  ]);
  assert.match(index, /1\. Intro — \[video\]\(01%20-%20Intro\.mp4\) · \[texto\]\(01%20-%20Intro\.md\) · \[transcripción\]\(01%20-%20Intro%20-%20transcripci[^)]*\.md\)/);
});

test("subtítulos mal separados, entidades y cabeceras en cualquier orden", () => {
  // Una línea con solo espacios separa igual que una en blanco; y dos subtítulos sin
  // línea en blanco entre ellos son dos, no uno con los tiempos dentro del texto.
  assert.deepEqual(parseVtt("WEBVTT\n\n00:01.000 --> 00:02.000\nUno\n \t\n00:02.000 --> 00:03.000\nDos\n00:03.000 --> 00:04.000\nTres").cues, [
    { start: 1, end: 2, lines: ["Uno"] }, { start: 2, end: 3, lines: ["Dos"] }, { start: 3, end: 4, lines: ["Tres"] },
  ]);
  // Justo tras la cabecera, sin línea en blanco.
  assert.deepEqual(parseVtt("WEBVTT\n00:01.000 --> 00:02.000\nUno").cues, [{ start: 1, end: 2, lines: ["Uno"] }]);
  // Entidades: con nombre, numéricas y hexadecimales; una vez, y sin fallar con números imposibles.
  const line = (text) => parseVtt(`WEBVTT\n\n00:01.000 --> 00:02.000\n${text}`).cues[0].lines[0];
  assert.equal(line("&iquest;C&oacute;mo? &#225;&#xE9; &apos;s&iacute;&apos;"), "¿Cómo? áé 'sí'");
  assert.equal(line("&amp;#65; &amp;lt;b&amp;gt;"), "&#65; &lt;b&gt;");
  assert.equal(line("x &#99999999; &#0; &#xD800; &raro; y"), "x &#99999999; &#0; &#xD800; &raro; y");
  // LOCAL antes o después de MPEGTS da lo mismo.
  assert.equal(parseVtt("WEBVTT\nX-TIMESTAMP-MAP=LOCAL:00:00:06.000,MPEGTS:1440000\n\n").offset, 10);
  assert.equal(parseVtt("WEBVTT\nX-TIMESTAMP-MAP=MPEGTS:1440000,LOCAL:00:00:06.000\n\n").offset, 10);
  assert.equal(parseVtt("WEBVTT\nX-TIMESTAMP-MAP=MPEGTS:1440000,LOCAL:00:00:06.000\n\n").mapped, true);
});

test("un trozo sin subtítulos también marca el inicio", () => {
  const part = (mpegts, body = "") => parseVtt(`WEBVTT\nX-TIMESTAMP-MAP=MPEGTS:${mpegts},LOCAL:00:00:00.000\n\n${body}`);
  // Silencio al empezar: el primer trozo no trae subtítulos, pero cuenta.
  const merged = mergeSegments([part(900000), part(1440000, "00:00:01.000 --> 00:00:02.000\nA"), part(1980000, "00:00:01.000 --> 00:00:02.000\nB")]);
  assert.deepEqual(merged.map((cue) => [cue.start, cue.lines[0]]), [[7, "A"], [13, "B"]]);
  // Un trozo sin cabecera de tiempos no mueve a los demás.
  const mixed = mergeSegments([parseVtt("WEBVTT\n\n"), part(900000, "00:00:05.000 --> 00:00:06.000\nA")]);
  assert.deepEqual(mixed.map((cue) => cue.start), [5]);
});

test("texto corrido con subtítulos que repiten varias líneas o van creciendo", () => {
  const cue = (start, ...lines) => ({ start, end: start + 1, lines });
  // Tres líneas en pantalla, entra una y sale otra.
  assert.equal(toTxt([cue(0, "A", "B", "C"), cue(1, "B", "C", "D"), cue(2, "C", "D", "E.")]), "A B C D E.\n");
  // La misma línea, palabra a palabra.
  assert.equal(toTxt([cue(0, "Hola"), cue(1, "Hola a"), cue(2, "Hola a todos."), cue(3, "Y adiós.")]), "Hola a todos. Y adiós.\n");
  // Alguien repite lo mismo en dos subtítulos seguidos: se conserva.
  assert.equal(toTxt([cue(0, "No."), cue(1, "No."), cue(2, "Bueno, sí.")]), "No. No. Bueno, sí.\n");
  // 100 horas o más: el tiempo no se corta.
  assert.match(toMarkdown([cue(360000 + 61, "Fin.")], { title: "T" }), /\*\*\[100:01:01\]\*\* Fin\./);
});
