// downskool - content script en *.skool.com
//
// Skool es una app Next.js. Cada página trae sus datos en
// <script id="__NEXT_DATA__">, en props.pageProps:
//   - course: árbol del curso. Cada nodo es { course: {id, unitType, metadata}, children }.
//     Las lecciones tienen unitType "module"; los módulos visibles son "set".
//     metadata.videoId (o videoIds) indica un video nativo de Skool y
//     metadata.videoLink / videoLinksData un video externo (YouTube, Loom...).
//     metadata.desc es el texto de la lección y metadata.resources sus adjuntos.
//   - allCourses: en la portada del Classroom, la lista de cursos de la comunidad.
//     Cada uno se abre en /<comunidad>/classroom/<name>.
//   - video: el video nativo de la lección abierta (?md=<id>), con
//     { id, playbackId, playbackToken, status }. El stream es
//     https://stream.video.skool.com/<playbackId>.m3u8?token=<playbackToken>
//     y el token caduca en unas horas.
//
// Skool cambia de lección sin recargar, así que el __NEXT_DATA__ del DOM puede
// ser de otra lección. Por eso siempre se pide una copia fresca de la página.

(() => {
  const STREAM = "https://stream.video.skool.com";
  const MEDIA_RE = /https:\/\/[^"'\s\\]+?\.(?:m3u8|mp4)(?:\?[^"'\s\\]*)?/gi;
  const LINK_RE = /https?:\/\/[^\s"'<>[\]\\]+/g;
  const EMBED_RE = /(youtube\.com|youtu\.be|loom\.com|vimeo\.com|wistia\.(com|net))/i;

  function parseNextData(doc) {
    const node = doc.getElementById("__NEXT_DATA__");
    if (!node) return null;
    try {
      return JSON.parse(node.textContent);
    } catch {
      return null;
    }
  }

  // Datos de una página de Skool y la dirección en la que acabó (Skool redirige,
  // p. ej., /classroom/<id interno> a /classroom/<id corto>?md=<primera lección>).
  async function fetchPage(url) {
    const res = await fetch(url, { credentials: "include" });
    if (!res.ok) throw new Error(`Skool respondió ${res.status}`);
    const doc = new DOMParser().parseFromString(await res.text(), "text/html");
    const data = parseNextData(doc);
    if (!data) throw new Error("Skool no devolvió los datos de la lección (¿se cerró la sesión?)");
    return { data, url: res.url || url };
  }

  const fetchNextData = async (url) => (await fetchPage(url)).data;

  function* walk(value) {
    if (!value || typeof value !== "object") return;
    yield value;
    for (const child of Array.isArray(value) ? value : Object.values(value)) yield* walk(child);
  }

  const propsOf = (data) => (data && data.props && data.props.pageProps) || data || {};

  function videoIdsOf(meta) {
    const raw = meta.videoIds || meta.videoId || "";
    const list = Array.isArray(raw) ? raw : String(raw).split(/[,\s]+/);
    return [...new Set(list.filter((x) => typeof x === "string" && x))];
  }

  function linksOf(meta) {
    const out = [];
    const add = (value) => {
      if (!value) return;
      const text = typeof value === "string" ? value : JSON.stringify(value);
      for (const m of text.matchAll(LINK_RE)) {
        const url = m[0].replace(/[.,);']+$/, "");
        if (EMBED_RE.test(url) && !out.includes(url)) out.push(url);
      }
    };
    add(meta.videoLink);
    add(meta.videoUrl);
    add(meta.videoLinksData);
    return out;
  }

  function sourceOf(meta) {
    if (videoIdsOf(meta).length) return "Skool";
    const link = linksOf(meta)[0];
    if (link) {
      if (/youtu/i.test(link)) return "YouTube";
      if (/loom/i.test(link)) return "Loom";
      if (/vimeo/i.test(link)) return "Vimeo";
      if (/wistia/i.test(link)) return "Wistia";
    }
    if (meta.videoLenMs || meta.videoThumbnail) return "Skool";
    return null;
  }

  // ---------- lista de lecciones del curso ----------

  function listLessons(data, fallbackTitle = document.title) {
    const props = propsOf(data);
    const tree = props.course;
    const lessons = [];
    let course = "";

    if (tree && typeof tree === "object" && tree.course) {
      course = (tree.course.metadata && tree.course.metadata.title) || "";
      const visit = (node, section) => {
        if (!node || typeof node !== "object") return;
        const unit = node.course || {};
        const meta = unit.metadata || {};
        let childSection = section;
        if (unit.unitType === "module") {
          lessons.push({
            id: unit.id,
            title: meta.title || "Lección",
            section,
            source: sourceOf(meta),
            locked: meta.hasAccess === 0,
            videoLink: linksOf(meta)[0] || null,
          });
        } else if (unit !== tree.course && meta.title) {
          childSection = meta.title;
        }
        for (const child of node.children || []) visit(child, childSection);
      };
      visit(tree, "");
    }

    // Las lecciones sin video (source null) también se listan: pueden traer texto.
    return {
      course: course || String(fallbackTitle || "").replace(/\s*[|·-]\s*Skool\s*$/i, ""),
      lessons,
    };
  }

  // ---------- cursos de la comunidad ----------

  // Cursos que se ven desde esta página: [{ id, title, locked, urls }]. `urls` son
  // las direcciones candidatas del curso; openCourse se queda con la que funcione.
  function listCourses(data) {
    const props = propsOf(data);
    const group = location.pathname.split("/").filter(Boolean)[0] || "";
    const base = `${location.origin}/${group}/classroom/`;
    const out = [];
    const add = (unit) => {
      const meta = (unit && unit.metadata) || {};
      if (!unit || typeof unit.id !== "string" || !meta.title || out.some((c) => c.id === unit.id)) return;
      const slugs = [unit.name, unit.id].filter((s, i, all) => typeof s === "string" && /^[\w-]+$/.test(s) && all.indexOf(s) === i);
      out.push({ id: unit.id, title: meta.title, locked: meta.hasAccess === 0, urls: slugs.map((s) => base + s) });
    };
    if (Array.isArray(props.allCourses)) {
      for (const entry of props.allCourses) add((entry && entry.course) || entry);
    } else {
      for (const obj of walk(props)) if (obj.unitType === "course") add(obj);
    }
    if (out.length || !group) return out;

    // Último recurso: los enlaces a cursos que haya en la página.
    for (const a of document.querySelectorAll(`a[href*="/${group}/classroom/"]`)) {
      const url = new URL(a.href, location.href);
      const slug = url.pathname.split("/").filter(Boolean)[2];
      const title = (a.textContent || "").trim().split("\n")[0].trim().slice(0, 120);
      if (!slug || !title || out.some((c) => c.urls[0] === base + slug)) continue;
      out.push({ id: null, title, locked: false, urls: [base + slug] });
    }
    return out;
  }

  // Abre un curso por su dirección y devuelve sus lecciones (como list-lessons).
  async function openCourse(urls, id, title) {
    let error = "Skool no devolvió las lecciones de este curso";
    for (const url of urls || []) {
      try {
        const page = await fetchPage(url);
        const data = page.data;
        const tree = propsOf(data).course;
        const root = tree && tree.course;
        if (!root) continue;
        // Tiene que ser el curso pedido: mismo id o, si no coincide, mismo título.
        const same = (x, y) => !!x && String(x).trim().toLowerCase() === String(y || "").trim().toLowerCase();
        if (id && root.id !== id && !same(title, root.metadata && root.metadata.title)) continue;
        // Las lecciones se piden sobre la dirección final del curso, sin lección elegida:
        // si se pidieran sobre una que redirige, Skool devolvería siempre la primera.
        const final = new URL(page.url);
        final.searchParams.delete("md");
        final.hash = "";
        return { ...listLessons(data, title), url: final.href };
      } catch (err) {
        error = err.message || String(err);
      }
    }
    return { course: "", lessons: [], error };
  }

  // ---------- video de una lección ----------

  function mediaFrom(data, lessonId) {
    const props = propsOf(data);
    let meta = {};
    for (const obj of walk(props.course || props)) {
      if (obj.id === lessonId && obj.metadata) {
        meta = obj.metadata;
        break;
      }
    }

    const wanted = videoIdsOf(meta);
    const players = [];
    for (const obj of walk(props)) {
      if (typeof obj.playbackId === "string" && obj.playbackId) players.push(obj);
    }
    let chosen = players.filter((p) => wanted.includes(p.id));
    // pageProps.video es el video de la lección pedida; si trae id, debe coincidir.
    const own = props.video;
    if (!chosen.length && own && own.playbackId && (!wanted.length || !own.id || wanted.includes(own.id))) {
      chosen = [own];
    }

    const urls = chosen.map((p) =>
      `${STREAM}/${encodeURIComponent(p.playbackId)}.m3u8` +
      (p.playbackToken ? `?token=${encodeURIComponent(p.playbackToken)}` : ""));
    for (const m of JSON.stringify(meta).matchAll(MEDIA_RE)) urls.push(m[0]);

    return {
      urls: [...new Set(urls)],
      embeds: linksOf(meta),
      processing: chosen.some((p) => p.status && p.status !== "ready"),
      expectsNative: wanted.length > 0,
    };
  }

  // Texto y recursos de la lección, sin procesar (los convierte lessontext.js).
  function textFrom(data, lessonId, base) {
    let meta = null;
    for (const obj of walk(propsOf(data))) {
      if (obj.id !== lessonId || !obj.metadata) continue;
      if (!meta) meta = obj.metadata;
      if (obj.metadata.desc) {
        meta = obj.metadata;
        break;
      }
    }
    meta = meta || {};
    return {
      desc: meta.desc || meta.description || "",
      resources: meta.resources || null,
      url: lessonUrl(lessonId, base),
    };
  }

  // `base` es la dirección del curso (por defecto, la página abierta).
  function lessonUrl(lessonId, base) {
    const url = new URL(base || location.href);
    url.searchParams.set("md", lessonId);
    return url.href;
  }

  chrome.runtime.onMessage.addListener((msg, _sender, sendResponse) => {
    if (msg.type === "list-lessons") {
      fetchNextData(location.href)
        .catch(() => parseNextData(document))
        .then((data) => {
          const course = listLessons(data);
          let courses = [];
          try {
            courses = listCourses(data);
          } catch (err) {
            console.warn("downskool: no se pudo leer la lista de cursos", err);
          }
          sendResponse({ ...course, courses });
        })
        .catch((err) => sendResponse({ course: "", lessons: [], courses: [], error: String(err) }));
      return true;
    }
    if (msg.type === "open-course") {
      openCourse(msg.urls, msg.id, msg.title)
        .then(sendResponse)
        .catch((err) => sendResponse({ course: "", lessons: [], error: err.message || String(err) }));
      return true;
    }
    if (msg.type === "resolve-lesson") {
      // msg.courseUrl: curso de la lección cuando no es el de la página abierta.
      fetchNextData(lessonUrl(msg.lessonId, msg.courseUrl))
        .then((data) => sendResponse({
          ok: true, ...mediaFrom(data, msg.lessonId), text: textFrom(data, msg.lessonId, msg.courseUrl),
        }))
        .catch((err) => sendResponse({ ok: false, error: err.message || String(err) }));
      return true;
    }
  });
})();
