const test = require("node:test");
const assert = require("node:assert");
const { wistiaId, WISTIA_JSON, pickWistiaAsset } = require("../src/wistia.js");

test("id del video en las distintas formas de enlace", () => {
  assert.equal(wistiaId("https://fast.wistia.net/embed/iframe/abc123xyz9?seo=false"), "abc123xyz9");
  assert.equal(wistiaId("https://miempresa.wistia.com/medias/e4a27b971d"), "e4a27b971d");
  assert.equal(wistiaId("https://fast.wistia.com/embed/medias/e4a27b971d.jsonp"), "e4a27b971d");
  assert.equal(wistiaId("https://ejemplo.com/pagina?wvideo=e4a27b971d"), "e4a27b971d");
  assert.equal(wistiaId('<div class="wistia_embed wistia_async_e4a27b971d"></div>'), "e4a27b971d");
  assert.equal(wistiaId("https://wistia.com/about"), null);
  assert.equal(wistiaId(""), null);
  assert.equal(WISTIA_JSON("e4a27b971d"), "https://fast.wistia.com/embed/medias/e4a27b971d.json");
});

const asset = (type, height, extra = {}) => ({
  type, height, width: Math.round(height * 16 / 9), container: "mp4", codec: "h264", ext: "mp4",
  status: 2, bitrate: height * 3, url: `https://embed-ssl.wistia.com/deliveries/${type}-${height}.bin`, ...extra,
});
const media = {
  assets: [
    asset("original", 2160, { codec: "prores", container: "mov", ext: "mov" }),
    asset("iphone_video", 360),
    asset("mp4_video", 224),
    asset("md_mp4_video", 540),
    asset("hd_mp4_video", 720),
    asset("hd_mp4_video", 1080),
    asset("still_image", 1080, { container: undefined, ext: "jpg", codec: undefined }),
    asset("storyboard", 2160, { ext: "jpg" }),
    asset("hls_video", 1080, { container: "m3u8", ext: "m3u8" }),
    asset("hd_mp4_video", 1440, { status: 1 }),
  ],
};

test("calidad: la más alta sin pasarse, nunca el original ni lo que no es MP4", () => {
  assert.deepEqual(pickWistiaAsset(media), { url: "https://embed-ssl.wistia.com/deliveries/hd_mp4_video-1080.bin", height: 1080 });
  assert.equal(pickWistiaAsset(media, { quality: "720" }).height, 720);
  assert.equal(pickWistiaAsset(media, { quality: 600 }).height, 540);
  assert.equal(pickWistiaAsset(media, { quality: "100" }).height, 224); // nada tan bajo: la menor
});

test("solo audio: el archivo más liviano", () => {
  assert.equal(pickWistiaAsset(media, { audioOnly: true }).height, 224);
});

test("solo hay original, URL sin protocolo y casos vacíos", () => {
  const only = { assets: [{ type: "original", url: "//embed-ssl.wistia.com/deliveries/o.bin", container: "mp4", codec: "h264", height: 720 }] };
  assert.deepEqual(pickWistiaAsset(only), { url: "https://embed-ssl.wistia.com/deliveries/o.bin", height: 720 });
  assert.equal(pickWistiaAsset({ assets: [] }), null);
  assert.equal(pickWistiaAsset(null), null);
  assert.equal(pickWistiaAsset({ assets: [asset("hls_video", 720, { container: "m3u8", ext: "m3u8" })] }), null);
});
