// downskool - content script en *.skool.com
//
// Skool es una app Next.js. Cada página trae sus datos en
// <script id="__NEXT_DATA__">, en props.pageProps:
//   - course: árbol del curso. Cada nodo es { course: {id, unitType, metadata}, children }.
//     Las lecciones tienen unitType "module"; los módulos visibles son "set".
//     metadata.videoId (o videoIds) indica un video nativo de Skool y
//     metadata.videoLink / videoLinksData un video externo (YouTube, Loom...).
//     metadata.desc es el texto de la lección y metadata.resources sus adjuntos.
//     Un adjunto subido a Skool no trae enlace: se pide uno temporal a la API
//     (POST https://api2.skool.com/files/<id>/download-url), como hace la página.
//   - allCourses: en la portada del Classroom, la lista de cursos de la comunidad.
//     Cada uno se abre en /<comunidad>/classroom/<name>. Un curso al que se tiene
//     acceso trae metadata.hasAccess = 1; uno bloqueado no trae ese campo, y su
//     condición va en minAccessLevel (nivel necesario), lockFreeTrial (no disponible
//     durante la prueba gratuita) y minTier (suscripción necesaria).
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
  // Solo se piden páginas de la propia Skool: la dirección llega de los datos del
  // curso, y la petición lleva la sesión de la persona.
  async function fetchPage(url) {
    const target = new URL(url, location.href);
    if (target.origin !== location.origin) throw new Error("esa dirección no es de esta página de Skool");
    const res = await fetch(target.href, { credentials: "include" });
    // Tampoco si Skool redirige a otro sitio.
    if (res.url && new URL(res.url).origin !== location.origin) throw new Error("Skool redirigió a otro sitio");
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
      id: (tree && tree.course && tree.course.id) || null,
      course: course || String(fallbackTitle || "").replace(/\s*[|·-]\s*Skool\s*$/i, ""),
      lessons,
    };
  }

  // ---------- comunidad ----------

  // Nombre corto de la comunidad en la dirección: skool.com/<comunidad>/classroom...
  const communitySlug = () => (location.pathname.split("/")[1] || "").toLowerCase();

  /**
   * Nombre de la comunidad de Skool, para la carpeta que agrupa sus cursos. En los
   * datos de la página, la comunidad es el objeto cuyo nombre corto coincide con el
   * de la dirección. Si no aparece, se usa ese nombre corto, con espacios y mayúsculas.
   */
  function communityName(data, slug = communitySlug()) {
    const shown = (group) => {
      const meta = group && typeof group === "object" && group.metadata;
      const name = meta && (meta.displayName || meta.display_name);
      return typeof name === "string" && name.trim() ? name.trim() : "";
    };
    const props = propsOf(data);
    // Si los datos traen el nombre corto de su comunidad, tiene que ser el de la
    // dirección (al cambiar de comunidad sin recargar, los datos pueden ser de la anterior).
    const matches = (group) => !slug || typeof group.name !== "string" || group.name.toLowerCase() === slug;
    for (const key of ["currentGroup", "group"]) {
      const name = shown(props[key]);
      if (name && matches(props[key])) return name;
    }
    if (slug) {
      for (const obj of walk(props)) {
        if (typeof obj.name === "string" && obj.name.toLowerCase() === slug && shown(obj)) return shown(obj);
      }
    }
    // Sin el dato: el nombre de la dirección, pero solo en las páginas de cursos de
    // una comunidad (en /settings o /discovery no hay comunidad).
    if (location.pathname.split("/")[2] !== "classroom") return "";
    return slug.split("-").filter(Boolean).map((word) => word[0].toUpperCase() + word.slice(1)).join(" ");
  }

  // ---------- cursos de la comunidad ----------

  /**
   * Si un curso de la lista está bloqueado, según sus datos.
   * @returns {{ locked: boolean, reason: string, unknown: boolean }}  unknown: los
   *   datos no dicen si hay acceso (habrá que comprobarlo abriendo el curso).
   */
  function courseLock(meta) {
    if (meta.hasAccess) return { locked: false, reason: "", unknown: false };
    const why = [];
    const level = Number(meta.minAccessLevel) || 0;
    if (level > 0) why.push(`se desbloquea en el nivel ${level}`);
    if (meta.minTier) why.push("requiere una suscripción superior");
    if (meta.lockFreeTrial) why.push("no disponible durante la prueba gratuita");
    // Bloqueado si trae una condición o dice expresamente que no hay acceso. Si no
    // trae ni el campo de acceso ni condición alguna, no se sabe: se comprobará.
    if (why.length > 0 || meta.hasAccess === 0) return { locked: true, reason: why.join("; ") || "aún no tienes acceso", unknown: false };
    return { locked: false, reason: "", unknown: true };
  }

  // Cursos que se ven desde esta página: [{ id, title, locked, reason, unknown, urls }].
  // `urls` son las direcciones candidatas del curso; openCourse se queda con la que funcione.
  function listCourses(data) {
    const props = propsOf(data);
    const group = location.pathname.split("/").filter(Boolean)[0] || "";
    const base = `${location.origin}/${group}/classroom/`;
    const out = [];
    // `trusted`: los datos vienen de la lista de cursos de la portada, donde se sabe
    // cómo marca Skool el acceso (que falte el campo significa bloqueado). En otro
    // caso solo cuenta un "sin acceso" expreso; si falta el dato, se comprobará.
    const add = (unit, trusted) => {
      const meta = (unit && unit.metadata) || {};
      if (!unit || typeof unit.id !== "string" || !meta.title || out.some((c) => c.id === unit.id)) return;
      const slugs = [unit.name, unit.id].filter((s, i, all) => typeof s === "string" && /^[\w-]+$/.test(s) && all.indexOf(s) === i);
      const lock = trusted ? courseLock(meta)
        : meta.hasAccess === 0 ? { locked: true, reason: "aún no tienes acceso", unknown: false }
          : { locked: false, reason: "", unknown: !meta.hasAccess };
      out.push({ id: unit.id, title: meta.title, ...lock, urls: slugs.map((s) => base + s) });
    };
    if (Array.isArray(props.allCourses)) {
      for (const entry of props.allCourses) add((entry && entry.course) || entry, true);
    } else {
      for (const obj of walk(props)) if (obj.unitType === "course") add(obj, false);
    }
    if (out.length || !group) return out;

    // Último recurso: los enlaces a cursos que haya en la página.
    for (const a of document.querySelectorAll(`a[href*="/${group}/classroom/"]`)) {
      const url = new URL(a.href, location.href);
      const slug = url.pathname.split("/").filter(Boolean)[2];
      const title = (a.textContent || "").trim().split("\n")[0].trim().slice(0, 120);
      if (!slug || !title || out.some((c) => c.urls[0] === base + slug)) continue;
      out.push({ id: null, title, locked: false, reason: "", unknown: true, urls: [base + slug] });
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

  /**
   * Comprueba si de un curso se puede descargar algo, abriéndolo.
   * @returns {Promise<{ state: "empty"|"check"|"unknown", checks?: string[] }>}
   *   empty: el curso se abrió y no tiene lecciones a las que se tenga acceso;
   *   check: direcciones de su primer y su último video nativo, para ver si Skool
   *   las entrega; unknown: no se pudo abrir o no se puede saber así.
   */
  async function probeCourse(urls, id, title) {
    const course = await openCourse(urls, id, title);
    if (course.error) return { state: "unknown" }; // no se pudo leer: no es lo mismo que bloqueado
    const open = (course.lessons || []).filter((lesson) => !lesson.locked);
    if (!open.length) return { state: "empty" };
    const native = open.filter((lesson) => lesson.source === "Skool");
    const checks = [];
    // Dos lecciones, por si alguna tiene una restricción propia.
    for (const lesson of [...new Set([native[0], native[native.length - 1]])].filter(Boolean)) {
      const data = await fetchNextData(lessonUrl(lesson.id, course.url));
      const media = mediaFrom(data, lesson.id);
      if (media.urls.length) checks.push(media.urls[0]);
    }
    return checks.length ? { state: "check", checks } : { state: "unknown" };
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

  // Enlace temporal para bajar un archivo subido a Skool. Es lo que pide la
  // página al pulsar un adjunto; la respuesta es la dirección, como texto o JSON.
  async function fileUrl(fileId) {
    if (!/^[\w-]{6,}$/.test(String(fileId || ""))) throw new Error("identificador de archivo no válido");
    const res = await fetch(`https://api2.skool.com/files/${encodeURIComponent(fileId)}/download-url?expire=28800`, {
      method: "POST", credentials: "include",
    });
    if (!res.ok) throw new Error(`Skool respondió ${res.status} al pedir el archivo`);
    const body = (await res.text()).trim();
    let url = body;
    try {
      // Si es JSON, la dirección es el primer texto https que traiga, esté donde esté.
      const data = JSON.parse(body);
      url = "";
      for (const value of walk({ data })) {
        const found = Object.values(value).find((v) => typeof v === "string" && /^https:\/\//.test(v));
        if (found) {
          url = found;
          break;
        }
      }
      if (!url && typeof data === "string") url = data;
    } catch { /* la respuesta es la dirección tal cual */ }
    if (!/^https:\/\/[^\s]+$/.test(String(url))) throw new Error("Skool no devolvió el enlace del archivo");
    return String(url);
  }

  // `base` es la dirección del curso (por defecto, la página abierta).
  function lessonUrl(lessonId, base) {
    const url = new URL(base || location.href);
    url.searchParams.set("md", lessonId);
    return url.href;
  }

  // ---------- no dormirse a mitad de una descarga ----------

  // El navegador pone en reposo las pestañas que llevan un rato en segundo plano, y
  // una pestaña en reposo no contesta: la descarga se quedaría esperando. Mientras
  // hay una descarga en curso, esta pestaña mantiene un "bloqueo web": el navegador
  // no congela una página que tiene uno. La página de descargas lo renueva cada
  // pocos minutos; si deja de hacerlo (se cerró), se suelta solo.
  const awake = new Map(); // quién lo pidió → temporizador que lo suelta
  // Los bloqueos son de todo el sitio y la página puede listarlos: el nombre es al azar,
  // para que no diga qué extensión lo tiene ni qué está haciendo.
  const lockName = (crypto.randomUUID && crypto.randomUUID()) || `l${Date.now()}${Math.random().toString(36).slice(2)}`;
  let unlock = null;
  function keepAwake(on, who) {
    clearTimeout(awake.get(who));
    awake.delete(who);
    if (on && awake.size < 20) awake.set(who, setTimeout(() => keepAwake(false, who), 12 * 60 * 1000));
    if (awake.size && !unlock) {
      const held = new Promise((resolve) => {
        unlock = resolve;
      });
      if (navigator.locks) navigator.locks.request(lockName, { mode: "shared" }, () => held).catch(() => {});
    } else if (!awake.size && unlock) {
      unlock();
      unlock = null;
    }
  }

  chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
    // Solo se atiende a la propia extensión.
    if (!sender || sender.id !== chrome.runtime.id || !msg) return undefined;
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
          let community = "";
          try {
            community = communityName(data);
          } catch (err) {
            console.warn("downskool: no se pudo leer el nombre de la comunidad", err);
          }
          sendResponse({ ...course, courses, community });
        })
        .catch((err) => sendResponse({ course: "", lessons: [], courses: [], error: String(err) }));
      return true;
    }
    if (msg.type === "keep-awake") {
      keepAwake(!!msg.on, String(msg.id || "").slice(0, 64));
      sendResponse({ ok: true, holders: awake.size });
      return undefined;
    }
    if (msg.type === "open-course") {
      openCourse(msg.urls, msg.id, msg.title)
        .then(sendResponse)
        .catch((err) => sendResponse({ course: "", lessons: [], error: err.message || String(err) }));
      return true;
    }
    if (msg.type === "probe-course") {
      probeCourse(msg.urls, msg.id, msg.title)
        .then(sendResponse)
        .catch(() => sendResponse({ state: "unknown" }));
      return true;
    }
    if (msg.type === "file-url") {
      fileUrl(msg.fileId)
        .then((url) => sendResponse({ ok: true, url }))
        .catch((err) => sendResponse({ ok: false, error: err.message || String(err) }));
      return true;
    }
    if (msg.type === "resolve-lesson") {
      // msg.courseUrl: curso de la lección cuando no es el de la página abierta.
      fetchNextData(lessonUrl(msg.lessonId, msg.courseUrl))
        .then((data) => {
          // La página pedida tiene que traer esa lección: si no, es de otro curso (o
          // de otra página) y no hay que dar por buena una respuesta vacía.
          let found = false;
          for (const obj of walk(propsOf(data))) {
            if (obj.id === msg.lessonId) {
              found = true;
              break;
            }
          }
          if (!found) throw new Error("Skool no devolvió esta lección; abre el curso en la pestaña de Skool e inténtalo de nuevo");
          sendResponse({ ok: true, ...mediaFrom(data, msg.lessonId), text: textFrom(data, msg.lessonId, msg.courseUrl) });
        })
        .catch((err) => sendResponse({ ok: false, error: err.message || String(err) }));
      return true;
    }
  });
})();
