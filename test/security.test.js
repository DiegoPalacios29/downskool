const test = require("node:test");
const assert = require("node:assert");
const fs = require("node:fs");
const path = require("node:path");
const crypto = require("node:crypto");

const root = path.join(__dirname, "..");
const read = (file) => fs.readFileSync(path.join(root, file), "utf8");

test("las bibliotecas incluidas son las documentadas", () => {
  const readme = read("src/vendor/README.md");
  for (const file of ["mux.min.js", "mediabunny.bundle.mjs"]) {
    const hash = crypto.createHash("sha256").update(fs.readFileSync(path.join(root, "src/vendor", file))).digest("hex");
    assert.ok(readme.includes(`| \`${file}\` | \`${hash}\` |`), `${file}: su huella (${hash}) no es la del README`);
  }
});

test("el manifiesto no pide más de lo documentado", () => {
  const manifest = JSON.parse(read("manifest.json"));
  // (Sin "tabs": con el permiso para skool.com basta para ver la dirección y el título de sus pestañas.)
  assert.deepEqual([...manifest.permissions].sort(), ["declarativeNetRequestWithHostAccess", "downloads", "storage", "webRequest"]);
  assert.deepEqual([...manifest.host_permissions].sort(), [
    "https://*.akamaized.net/*", "https://*.cloudfront.net/*", "https://*.loom.com/*", "https://*.mux.com/*", "https://*.skool.com/*",
    "https://*.vimeo.com/*", "https://*.vimeocdn.com/*", "https://*.wistia.com/*", "https://*.wistia.net/*",
  ]);
  // Lo opcional no concede nada hasta que la persona lo acepta.
  assert.deepEqual(manifest.optional_host_permissions, ["https://*/*"]);
  // El código de la extensión solo se inyecta en Skool.
  assert.deepEqual(manifest.content_scripts.map((script) => script.matches), [["https://*.skool.com/*"]]);
  // Sin código remoto ni mensajes de fuera.
  assert.equal(manifest.content_security_policy.extension_pages, "script-src 'self' 'wasm-unsafe-eval'; object-src 'self';");
  assert.equal(manifest.externally_connectable, undefined);
  assert.equal(manifest.web_accessible_resources, undefined);
});

test("el código propio no ejecuta texto ni inserta HTML", () => {
  const own = fs.readdirSync(path.join(root, "src")).filter((file) => /\.(js|mjs|html)$/.test(file));
  assert.ok(own.length > 8);
  for (const file of own) {
    const text = read(`src/${file}`);
    for (const risky of [/\binnerHTML\b/, /\bouterHTML\b/, /insertAdjacentHTML/, /document\.write/, /\beval\s*\(/, /new Function\s*\(/]) {
      assert.equal(risky.test(text), false, `${file}: ${risky}`);
    }
    // Las páginas solo cargan archivos de la propia extensión.
    if (file.endsWith(".html")) {
      for (const tag of text.match(/<(script|link)\b[^>]*>/g) || []) assert.equal(/(src|href)="(https?:)?\/\//.test(tag), false, `${file}: ${tag}`);
      assert.equal(/\son[a-z]+=/.test(text), false, `${file}: manejador en línea`);
    }
  }
});

test("los mensajes internos solo se aceptan de la propia extensión", () => {
  for (const file of ["src/background.js", "src/content.js"]) {
    const text = read(file);
    const listeners = text.split("chrome.runtime.onMessage.addListener").length - 1;
    const guards = text.split("sender.id !== chrome.runtime.id").length - 1;
    assert.equal(listeners, 1, file);
    assert.equal(guards, 1, file);
  }
});

test("la sesión de la persona no viaja con las descargas de la extensión", () => {
  // En la página de descargas y en el panel, toda petición va sin credenciales.
  for (const file of ["src/downloader.js", "src/popup.js"]) {
    const text = read(file);
    assert.equal(/credentials:\s*"(include|same-origin)"/.test(text), false, file);
    const fetches = text.split(/\bfetch\(/).length - 1;
    const omitted = text.split('credentials: "omit"').length - 1;
    assert.ok(fetches > 0 && omitted >= fetches, `${file}: ${fetches} peticiones, ${omitted} sin credenciales`);
  }
  // En la pestaña de Skool sí se usa la sesión, y solo con direcciones de Skool.
  const content = read("src/content.js");
  assert.equal(content.split('credentials: "include"').length - 1, 2);
  assert.ok(content.includes("target.origin !== location.origin"));
  assert.ok(content.includes("https://api2.skool.com/files/"));
});
