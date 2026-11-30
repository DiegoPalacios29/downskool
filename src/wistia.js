// downskool - videos de Wistia.
//
// Los datos de un video están en https://fast.wistia.com/embed/medias/<id>.json:
// media.assets es la lista de archivos disponibles, cada uno con type, url,
// container, codec, height, y status (2 = listo). Las URL terminan en .bin, pero
// el contenido es el archivo real (MP4 para los assets de video).

// Id del video a partir de un enlace o de un embed de Wistia.
function wistiaId(link) {
  const text = String(link || "");
  const m = text.match(/wistia\.(?:com|net)\/(?:medias|embed\/(?:iframe|medias|playlists))\/([a-z0-9]{6,})/i)
    || text.match(/[?&]wvideo=([a-z0-9]{6,})/i)
    || text.match(/wistia_async_([a-z0-9]{6,})/i);
  return m ? m[1] : null;
}

const WISTIA_JSON = (id) => `https://fast.wistia.com/embed/medias/${encodeURIComponent(id)}.json`;

/**
 * Elige el archivo MP4 a descargar.
 * @param {object} media  cfg.media del JSON de Wistia.
 * @param {object} [opts]
 * @param {string|number} [opts.quality]  "best" o la altura máxima (1080, 720...).
 * @param {boolean} [opts.audioOnly]  solo se quiere el audio: basta el más liviano.
 * @returns {{ url: string, height: number }|null}
 */
function pickWistiaAsset(media, { quality = "best", audioOnly = false } = {}) {
  const usable = ((media && media.assets) || []).filter((a) =>
    a && typeof a.url === "string" && /^(https?:)?\/\//.test(a.url) &&
    (a.status === undefined || a.status === null || a.status === 2) &&
    !/preview|storyboard|still|thumbnail|captions/i.test(a.type || "") &&
    !/m3u8/i.test(`${a.container || ""} ${a.ext || ""}`) &&
    (/mp4/i.test(`${a.container || ""} ${a.ext || ""}`) || /mp4/i.test(a.type || "")));
  if (!usable.length) return null;

  // El "original" puede venir en cualquier códec: solo se usa si no hay otro.
  const encoded = usable.filter((a) => a.type !== "original" && (!a.codec || /h264|avc/i.test(a.codec)));
  const pool = (encoded.length ? encoded : usable)
    .map((a) => ({ url: a.url.replace(/^(http:)?\/\//, "https://"), height: Number(a.height) || 0, bitrate: Number(a.bitrate) || 0 }))
    .sort((x, y) => y.height - x.height || y.bitrate - x.bitrate);

  if (audioOnly) return pool[pool.length - 1];
  const max = quality === "best" ? Infinity : Number(quality) || Infinity;
  const pick = pool.find((a) => a.height <= max) || pool[pool.length - 1];
  return { url: pick.url, height: pick.height };
}

const DownskoolWistia = { wistiaId, WISTIA_JSON, pickWistiaAsset };
if (typeof module !== "undefined") module.exports = DownskoolWistia;
else self.DownskoolWistia = DownskoolWistia;
