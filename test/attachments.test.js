const test = require("node:test");
const assert = require("node:assert");
const {
  urlExtension, looksLikeFile, isPage, asciiName, cleanFileName, attachmentName, isSafeName, hasKnownType, isJunk,
  imageName, uniqueName,
} = require("../src/attachments.js");
const { resourceList, parseResources, imageUrls, lessonMarkdown } = require("../src/lessontext.js");

test("qué enlaces parecen archivos para descargar", () => {
  assert.equal(looksLikeFile("https://example.com/files/Plantilla%20final.zip?sig=abc"), true);
  assert.equal(looksLikeFile("https://cdn.example.com/a/b/flujo.json"), true);
  assert.equal(looksLikeFile("https://example.com/guia.PDF"), true);
  assert.equal(looksLikeFile("https://example.com/captura.png"), true);
  assert.equal(looksLikeFile("https://www.notion.so/Guia-123abc"), false);
  assert.equal(looksLikeFile("https://drive.google.com/file/d/1AbC/view"), false);
  assert.equal(looksLikeFile("https://example.com/pagina.html"), false);
  assert.equal(looksLikeFile("https://example.com/"), false);
  assert.equal(looksLikeFile("no es una dirección"), false);
  // Programas y scripts: nunca por enlace.
  assert.equal(looksLikeFile("https://example.com/instalar.bat"), false);
  assert.equal(looksLikeFile("https://example.com/script.js"), false);
  assert.equal(looksLikeFile("https://example.com/tool.py"), false);
  assert.equal(urlExtension("https://example.com/a.b/c.tar.gz?x=1"), "gz");
});

test("una página disfrazada de archivo", () => {
  assert.equal(isPage("text/html; charset=utf-8", "manual.pdf"), true);
  assert.equal(isPage("application/xhtml+xml", "README.md"), true);
  assert.equal(isPage("application/pdf", "manual.pdf"), false);
  assert.equal(isPage("", "manual.pdf"), false);
  assert.equal(isPage("text/html", "pagina.html"), false);
});

test("nombre de un adjunto", () => {
  assert.equal(attachmentName({ title: "Plantilla final" }, "https://x.com/f/abc123.zip", 1), "Plantilla final.zip");
  assert.equal(attachmentName({ title: "Manual.pdf" }, "https://x.com/f/9f8e7d", 2), "Manual.pdf");
  assert.equal(attachmentName({ title: "Manual.pdf" }, "https://x.com/f/9f8e7d.pdf", 2), "Manual.pdf");
  // Un punto en el título que no es la extensión del archivo.
  assert.equal(attachmentName({ title: "Guía v2.5" }, "https://x.com/g.pdf", 1), "Guía v2.5.pdf");
  assert.equal(attachmentName({ title: 'Flujo: "ventas" / n8n?' }, "https://x.com/a.json", 1), "Flujo ventas n8n.json");
  // La extensión no se repite aunque no sea de las conocidas.
  assert.equal(attachmentName({ title: "clip.mkv" }, "https://x.com/v/clip.mkv", 1), "clip.mkv");
  assert.equal(attachmentName({ title: "backup.tar.gz" }, "https://x.com/b.gz", 1), "backup.tar.gz");
  // El nombre real del archivo da la extensión cuando el título no la trae.
  assert.equal(attachmentName({ title: "Contrato", fileName: "contrato-v3.docx" }, "https://x.com/f/9f8e7d", 1), "Contrato.docx");
  assert.equal(attachmentName({ title: "", fileName: "otro.docx" }, "https://x.com/f/9f8e7d", 1), "otro.docx");
  // Si nada la trae, la del tipo de contenido que entregó el servidor.
  assert.equal(attachmentName({ title: "Manual" }, "https://x.com/f/9f8e7d", 1, "application/pdf"), "Manual.pdf");
  assert.equal(attachmentName({ title: "" }, "https://x.com/files/Mi%20archivo.docx", 3), "Mi archivo.docx");
  assert.equal(attachmentName({}, "https://x.com/files/9f8e7d", 3), "adjunto 3");
  assert.equal(attachmentName({ title: "" }, "", 4), "adjunto 4");
});

test("los nombres largos conservan la extensión y no acaban en punto, espacio ni guion", () => {
  const long = `${"a".repeat(200)}.pdf`;
  assert.equal(cleanFileName(long), `${"a".repeat(116)}.pdf`);
  assert.equal(cleanFileName("informe final. "), "informe final");
  assert.equal(cleanFileName("  ..oculto"), "oculto");
  assert.equal(cleanFileName("raro.exe–"), "raro.exe");
  assert.equal(cleanFileName(`${"b".repeat(118)}. x`).endsWith("."), false);
});

test("solo se guardan solos los tipos permitidos", () => {
  for (const ok of ["Manual.pdf", "Plantilla final.zip", "flujo.json", "captura.PNG", "audio.mp3", "clase.mp4", "notas", "Guía.docx", "Plantilla v2.0", "Informe 3.5", "文档.pdf"]) {
    assert.equal(isSafeName(ok), true, ok);
  }
  for (const bad of [
    "Instalador.exe", "script.ps1", "run.hta", "factura.pdf.js", "macro.xlsm", "tool.py", "acceso.lnk", "setup.msi",
    "abrir.command", "app.application", "x.bat", "y.sh", "raro.exe–", "raro.exe.", "", "página.htm",
    "dibujo.svg", "文档.exe", "instalar.exe\u200b",
  ]) {
    assert.equal(isSafeName(bad), false, bad);
  }
  // Lo que va tras el último punto es la extensión, por larga o rara que sea.
  for (const bad of [
    "config.application-reference-ms", "enlace.appref-ms", "panel.settingcontent-ms", "tema.themepack", "x.search-connector-ms",
    "datos.xml", "plano.svg", "informe.pdf.docm", "macro.docm", "hoja.xlsm", "yt-dlp.conf",
    "manual\u202efdp.exe", "oculto\u200b.pdf", "programa.exe ", "programa.exe. ", "programa.exe\u00a0",
  ]) {
    assert.equal(isSafeName(bad), false, JSON.stringify(bad));
  }
  // Un punto dentro del título no es una extensión: tras él queda texto con espacios.
  for (const ok of ["1. Bienvenida", "Ejercicios semana 1. Introducción", "Notas del Sr. Pérez", "v2.0 final", "03 - Clase 1.2 Intro - adjunto 1", "Equipo \u{1F468}\u200d\u{1F4BB}.pdf"]) {
    assert.equal(isSafeName(ok), true, ok);
  }
  // Los emojis compuestos (con su "unidor" invisible) quedan enteros.
  assert.equal(cleanFileName("Equipo \u{1F468}\u200d\u{1F4BB}.pdf"), "Equipo \u{1F468}\u200d\u{1F4BB}.pdf");
  // Nombres reservados por Windows y caracteres invisibles se limpian al dar el nombre.
  assert.equal(cleanFileName("CON.pdf"), "_CON.pdf");
  assert.equal(cleanFileName("nul"), "_nul");
  assert.equal(cleanFileName("Manual\u202e\u200b.pdf"), "Manual.pdf");
  // Un programa subido con título de documento: el nombre final manda.
  assert.equal(isSafeName(attachmentName({ title: "Manual" }, "https://x.com/f/abc.exe", 1)), false);
  assert.equal(isSafeName(attachmentName({ title: "Manual.pdf" }, "https://x.com/f/abc.exe", 1)), false);
  assert.equal(isSafeName(attachmentName({ title: "Manual", fileName: "manual.pdf" }, "https://x.com/f/abc", 1)), true);
});

test("un nombre sin tipo conocido puede llevar además la extensión del servidor", () => {
  for (const known of ["Manual.pdf", "flujo.JSON", "captura.png", "backup.tar.7z"]) assert.equal(hasKnownType(known), true, known);
  // "Guía v2.5" se guarda como "Guía v2.5.pdf": al buscarlo vale cualquier extensión.
  for (const open of ["Guía v2.5", "Plantilla v2.0", "notas", "raro.xyz", ""]) assert.equal(hasKnownType(open), false, open);
});

test("archivos del sistema que no son adjuntos", () => {
  for (const junk of [".DS_Store", "._Manual.pdf", "desktop.ini", "Thumbs.db", "video.mp4.crswap", "a.crdownload", "x.tmp"]) {
    assert.equal(isJunk(junk), true, junk);
  }
  for (const real of ["Manual.pdf", "notas", "Plantilla v2.0", "imagen 1.png"]) assert.equal(isJunk(real), false, real);
});

test("el nombre simplificado conserva la extensión", () => {
  assert.equal(asciiName("Guía práctica.pdf"), "Guia practica.pdf");
  assert.equal(asciiName("文档.pdf"), "archivo.pdf");
  assert.equal(asciiName("Práctica"), "Practica");
  assert.equal(asciiName("文档", "video"), "video");
  assert.equal(asciiName("01 – Intro. "), "01 - Intro");
  assert.equal(asciiName("raro.exe–"), "raro.exe");
});

test("nombre de las imágenes y nombres repetidos", () => {
  assert.equal(imageName("https://assets.skool.com/f/abc.jpg?w=800", 1), "imagen 1.jpg");
  assert.equal(imageName("https://assets.skool.com/f/abc", 2), "imagen 2.png");
  assert.equal(imageName("https://assets.skool.com/f/logo.svg", 3), "imagen 3.png"); // un SVG no se guarda como tal
  const used = new Set();
  assert.equal(uniqueName("Plantilla.zip", used), "Plantilla.zip");
  assert.equal(uniqueName("plantilla.zip", used), "plantilla (2).zip");
  assert.equal(uniqueName("Plantilla.zip", used), "Plantilla (3).zip");
  assert.equal(uniqueName("notas", used), "notas");
  assert.equal(uniqueName("notas", used), "notas (2)");
  // Sin reservar: el nombre solo queda ocupado si luego se guarda.
  assert.equal(uniqueName("libre.pdf", used, { reserve: false }), "libre.pdf");
  assert.equal(uniqueName("libre.pdf", used, { reserve: false }), "libre.pdf");
  assert.equal(uniqueName("Plantilla.zip", used, { reserve: false }), "Plantilla (4).zip");
});

test("recursos: enlaces, archivos subidos, su identificador y su nombre real", () => {
  const raw = JSON.stringify([
    { title: "Plantilla", downloadUrl: "https://example.com/p.zip" },
    { title: "Manual.pdf", file_id: "0a1b2c3d4e5f" },
    { title: "Otro", fileId: "abcdef123456", file_name: "otro.docx" },
    { title: "Sin nada" },
    // Una miniatura no es el enlace del archivo.
    { title: "Con miniatura", file_id: "ffff00001111", thumbnail: "https://example.com/t.png" },
    // Un "id" suelto cuenta si hay título...
    { title: "Por id", id: "aaaa22223333" },
    // ...y sin enlace conocido ni archivo, vale cualquier dirección que traiga.
    { title: "Enlace raro", destino: "https://example.com/x" },
  ]);
  assert.deepEqual(resourceList(raw), [
    { title: "Plantilla", url: "https://example.com/p.zip", fileId: "", fileName: "" },
    { title: "Manual.pdf", url: "", fileId: "0a1b2c3d4e5f", fileName: "" },
    { title: "Otro", url: "", fileId: "abcdef123456", fileName: "otro.docx" },
    { title: "Sin nada", url: "", fileId: "", fileName: "" },
    { title: "Con miniatura", url: "", fileId: "ffff00001111", fileName: "" },
    { title: "Por id", url: "", fileId: "aaaa22223333", fileName: "" },
    { title: "Enlace raro", url: "https://example.com/x", fileId: "", fileName: "" },
  ]);
  // Un contenedor con solo "id" no es un adjunto: se mira lo que lleva dentro.
  assert.deepEqual(resourceList({ id: "contenedor01", items: [{ title: "Dentro", url: "https://example.com/d.pdf" }] }),
    [{ title: "Dentro", url: "https://example.com/d.pdf", fileId: "", fileName: "" }]);
  // La forma anterior (solo título y enlace) no cambia.
  assert.deepEqual(parseResources(raw).slice(0, 2), [{ title: "Plantilla", url: "https://example.com/p.zip" }, { title: "Manual.pdf", url: "" }]);
  assert.deepEqual(resourceList(null), []);
});

test("imágenes del texto y enlaces a lo guardado junto a la lección", () => {
  const img = (src) => ({ type: "image", attrs: { src, alt: "captura" } });
  const p = (...content) => ({ type: "paragraph", content });
  const desc = `[v2]${JSON.stringify([p({ type: "text", text: "Mira:" }), p(img("https://a.com/1.png")), p(img("https://a.com/2.jpg"), img("https://a.com/1.png"))])}`;
  assert.deepEqual(imageUrls(desc), ["https://a.com/1.png", "https://a.com/2.jpg"]);
  assert.deepEqual(imageUrls("texto plano con https://a.com/1.png"), []);
  assert.deepEqual(imageUrls(""), []);

  const resources = [{ title: "Plantilla", url: "https://example.com/p.zip" }, { title: "Manual.pdf", file_id: "0a1b2c3d4e5f" }, { title: "Web", url: "https://example.com/pagina" }];
  const local = { files: { 0: "Plantilla.zip", 1: "Manual.pdf" }, images: { "https://a.com/1.png": "imagen%201.png" } };
  assert.equal(lessonMarkdown({ title: "Intro", desc, resources }, local),
    "# Intro\n\nMira:\n\n![captura](imagen%201.png)\n\n![captura](https://a.com/2.jpg)![captura](imagen%201.png)\n\n## Recursos\n\n" +
    "- [Plantilla](Plantilla.zip) (original: https://example.com/p.zip)\n- [Manual.pdf](Manual.pdf)\n- [Web](https://example.com/pagina)\n");
  // Sin nada guardado, el texto es el de siempre.
  assert.equal(lessonMarkdown({ title: "Intro", desc: "", resources }),
    "# Intro\n\n## Recursos\n\n- [Plantilla](https://example.com/p.zip)\n- Manual.pdf (archivo adjunto: descárgalo desde la lección en Skool)\n- [Web](https://example.com/pagina)\n");
});
