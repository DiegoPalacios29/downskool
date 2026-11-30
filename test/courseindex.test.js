const test = require("node:test");
const assert = require("node:assert");
const { linkLabel, linkTarget, indexMarkdown, fullTextMarkdown } = require("../src/courseindex.js");
const { lessonSection, lessonMarkdown } = require("../src/lessontext.js");

const entry = (title, section, sectionNumber, numberInSection, number, extra = {}) =>
  ({ title, section, sectionNumber, numberInSection, number, locked: false, state: "saved", files: [], ...extra });
const v2 = (...nodes) => `[v2]${JSON.stringify(nodes)}`;
const p = (text) => ({ type: "paragraph", content: [{ type: "text", text }] });

test("etiqueta y destino de los enlaces a archivos", () => {
  assert.equal(linkLabel("01 - Uno/01 - Intro.mp4"), "video");
  assert.equal(linkLabel("01 - Intro.MP3"), "audio");
  assert.equal(linkLabel("01 - Intro.md"), "texto");
  assert.equal(linkLabel("01 - Intro.ts"), "video sin convertir");
  assert.equal(linkLabel("plantilla.zip"), "plantilla.zip");
  assert.equal(linkTarget("01 - Práctica/02 - Clase (1).mp4"), "01%20-%20Práctica/02%20-%20Clase%20%281%29.mp4");
  assert.equal(linkTarget("100% real #1.md"), "100%25%20real%20%231.md");
});

test("índice con módulos, estados y enlaces", () => {
  const entries = [
    entry("Bienvenida", "Fundamentos", 1, 1, 1, { files: ["01 - Fundamentos/01 - Bienvenida.mp4", "01 - Fundamentos/01 - Bienvenida.md"] }),
    entry("Enlaces [y] prompts*", "Fundamentos", 1, 2, 2, { files: ["01 - Fundamentos/02 - Enlaces y prompts.md"] }),
    entry("Demo", "Fundamentos", 1, 3, 3, { state: "external", link: "https://www.youtube.com/watch?v=abc" }),
    entry("Privada", "Práctica", 2, 1, 4, { locked: true, state: "skipped" }),
    entry("Rota", "Práctica", 2, 2, 5, { state: "failed", error: "HTTP 500" }),
    entry("Vacía", "Práctica", 2, 3, 6, { state: "empty" }),
    entry("Otra vez", "Práctica", 2, 4, 7, { state: "skipped" }),
    entry("Cortada", "Práctica", 2, 5, 8, { state: "cancelled", files: ["02 - Práctica/05 - Cortada.md"] }),
    entry("En otra carpeta", "Práctica", 2, 6, 9, { state: "saved" }),
  ];
  assert.equal(indexMarkdown({ title: "Agentes con n8n", url: "https://www.skool.com/g/classroom/abc", date: "30/11/2026" }, entries),
    "# Agentes con n8n\n\n" +
    "Curso en Skool: https://www.skool.com/g/classroom/abc\n\n" +
    "9 lecciones en 2 módulos. Índice creado por downskool el 30/11/2026.\n\n" +
    "## 01 - Fundamentos\n\n" +
    "1. Bienvenida — [video](01%20-%20Fundamentos/01%20-%20Bienvenida.mp4) · [texto](01%20-%20Fundamentos/01%20-%20Bienvenida.md)\n" +
    "2. Enlaces \\[y\\] prompts\\* — [texto](01%20-%20Fundamentos/02%20-%20Enlaces%20y%20prompts.md)\n" +
    "3. Demo — YouTube: https://www.youtube.com/watch?v=abc (se baja aparte, con yt-dlp)\n\n" +
    "## 02 - Práctica\n\n" +
    "1. Privada — 🔒 sin acceso\n" +
    "2. Rota — no se pudo descargar (HTTP 500)\n" +
    "3. Vacía — sin video ni texto\n" +
    "4. Otra vez — no incluida en esta descarga\n" +
    "5. Cortada — [texto](02%20-%20Práctica/05%20-%20Cortada.md) · descarga cancelada\n" +
    "6. En otra carpeta — descargada\n");
});

test("lecciones fuera de un módulo, títulos que parecen formato y notas", () => {
  const entries = [
    entry("Empieza aquí", "", 1, 1, 1, { files: ["01 - Empieza aquí.mp4"] }),
    entry("01. Uno", "A", 2, 1, 2, { files: ["01 - A/01. Uno.mp4"] }),
    entry("# Dos_y_medio", "A", 2, 2, 3, { state: "external", link: "https://youtu.be/x", files: ["01 - A/02 - Dos.mp4", "01 - A/02 - Dos.md"] }),
    entry("- Bonus", "", 3, 1, 4, { files: ["04 - Bonus.md"], note: "guardado en tu carpeta de Descargas (aviso)" }),
  ];
  assert.equal(indexMarkdown({ title: "Curso" }, entries),
    "# Curso\n\n4 lecciones. Índice creado por downskool.\n\n" +
    "## Sin módulo\n\n" +
    "1. Empieza aquí — [video](01%20-%20Empieza%20aquí.mp4)\n\n" +
    "## 02 - A\n\n" +
    "1. 01\\. Uno — [video](01%20-%20A/01.%20Uno.mp4)\n" +
    "2. \\# Dos\\_y\\_medio — [video](01%20-%20A/02%20-%20Dos.mp4) · [texto](01%20-%20A/02%20-%20Dos.md) · YouTube: https://youtu.be/x\n\n" +
    "## Sin módulo\n\n" +
    "1. \\- Bonus — [texto](04%20-%20Bonus.md) · guardado en tu carpeta de Descargas (aviso)\n");
  // En el texto completo, las lecciones sueltas tampoco quedan bajo el módulo anterior.
  const withText = entries.map((e) => ({ ...e, text: { desc: `Texto de ${e.title}` } }));
  const full = fullTextMarkdown({ title: "Curso" }, withText, lessonSection);
  assert.deepEqual(full.split("\n").filter((line) => line.startsWith("#")), [
    "# Curso — texto completo", "## Sin módulo", "### 01 - Empieza aquí", "## 02 - A", "### 01. Uno", "### 02 - # Dos_y_medio",
    "## Sin módulo", "### 04 - - Bonus",
  ]);
});

test("índice de un curso sin módulos y de una sola lección", () => {
  const flat = [entry("Uno", "", 1, 1, 1, { files: ["01 - Uno.mp4"] }), entry("Dos", "", 1, 2, 2, { files: ["02 - Dos.m4a"] })];
  assert.equal(indexMarkdown({ title: "Curso B" }, flat),
    "# Curso B\n\n2 lecciones. Índice creado por downskool.\n\n1. Uno — [video](01%20-%20Uno.mp4)\n2. Dos — [audio](02%20-%20Dos.m4a)\n");
  assert.match(indexMarkdown({ title: "X" }, [flat[0]]), /^# X\n\n1 lección\. /);
});

test("texto completo: títulos por debajo del módulo y de la lección", () => {
  const entries = [
    entry("Bienvenida", "Fundamentos", 1, 1, 1, {
      text: { desc: v2({ type: "heading", attrs: { level: 1 }, content: [{ type: "text", text: "Prompt" }] }, p("Hola")), url: "https://www.skool.com/g/c/a?md=1", resources: [{ title: "Plantilla", url: "https://example.com/p.zip" }] },
    }),
    entry("Sin texto", "Fundamentos", 1, 2, 2, { text: { desc: "", resources: null, url: "u" } }),
    entry("No leída", "Fundamentos", 1, 3, 3),
    entry("04 — Cierre", "Práctica", 2, 1, 4, { text: { desc: "Texto plano", resources: null } }),
  ];
  assert.equal(fullTextMarkdown({ title: "Agentes", url: "https://www.skool.com/g/c/a" }, entries, lessonSection),
    "# Agentes — texto completo\n\nCurso en Skool: https://www.skool.com/g/c/a\n\n" +
    "## 01 - Fundamentos\n\n" +
    "### 01 - Bienvenida\n\nLección en Skool: https://www.skool.com/g/c/a?md=1\n\n#### Prompt\n\nHola\n\n#### Recursos\n\n- [Plantilla](https://example.com/p.zip)\n\n" +
    "## 02 - Práctica\n\n" +
    "### 04 — Cierre\n\nTexto plano\n");
});

test("texto completo: curso sin módulos, y vacío si no hay texto", () => {
  const flat = [entry("Uno", "", 1, 1, 1, { text: { desc: "Hola" } })];
  assert.equal(fullTextMarkdown({ title: "B" }, flat, lessonSection), "# B — texto completo\n\n## 01 - Uno\n\nHola\n");
  assert.equal(fullTextMarkdown({ title: "B" }, [entry("Uno", "", 1, 1, 1)], lessonSection), "");
  assert.equal(fullTextMarkdown({ title: "B" }, [], lessonSection), "");
});

test("el archivo .md de cada lección no cambia", () => {
  assert.equal(lessonMarkdown({ title: "Intro", desc: v2({ type: "heading", attrs: { level: 2 }, content: [{ type: "text", text: "Paso" }] }), url: "u" }),
    "# Intro\n\nLección en Skool: u\n\n### Paso\n");
  assert.equal(lessonMarkdown({ title: "Intro", desc: "" }), "");
});
