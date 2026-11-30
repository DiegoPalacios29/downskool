// Los scripts clásicos de una misma página comparten el ámbito global: si dos
// declaran el mismo nombre con function/const/let/class, el segundo no carga
// (SyntaxError) y la página se queda en blanco. Node no lo detecta por sí solo.
const test = require("node:test");
const assert = require("node:assert");
const fs = require("node:fs");
const path = require("node:path");

const SRC = path.join(__dirname, "..", "src");

function scriptsOf(page) {
  const html = fs.readFileSync(path.join(SRC, page), "utf8");
  return [...html.matchAll(/<script src="([^"]+)"/g)].map((m) => m[1]);
}

for (const page of ["popup.html", "downloader.html"]) {
  test(`${page}: sus scripts existen y no repiten nombres globales`, () => {
    const scripts = scriptsOf(page);
    assert.ok(scripts.length > 0);
    const owner = new Map();
    for (const file of scripts) {
      const full = path.join(SRC, file);
      assert.ok(fs.existsSync(full), `${page} carga ${file}, que no existe`);
      if (file.startsWith("vendor/")) continue;
      const source = fs.readFileSync(full, "utf8");
      for (const m of source.matchAll(/^(?:async\s+)?(?:function\s+|const\s+|let\s+|class\s+)([A-Za-z_$][\w$]*)/gm)) {
        assert.ok(!owner.has(m[1]), `"${m[1]}" está declarado en ${owner.get(m[1])} y en ${file}`);
        owner.set(m[1], file);
      }
    }
  });

  test(`${page}: los id que usa su script existen en la página`, () => {
    const html = fs.readFileSync(path.join(SRC, page), "utf8");
    const ids = new Set([...html.matchAll(/\bid="([^"]+)"/g)].map((m) => m[1]));
    const script = fs.readFileSync(path.join(SRC, page.replace(".html", ".js")), "utf8");
    for (const m of script.matchAll(/\$\("([^"]+)"\)/g)) {
      assert.ok(ids.has(m[1]), `${page.replace(".html", ".js")} usa #${m[1]}, que no está en ${page}`);
    }
  });
}
