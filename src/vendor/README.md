# Librerías incluidas

Se incluyen ya compiladas para que la extensión funcione sin pasos de build.

| Archivo | Librería | Licencia | Para qué |
| --- | --- | --- | --- |
| `mux.min.js` | [mux.js](https://github.com/videojs/mux.js) 7.0.3 | Apache-2.0 | Pasar MPEG-TS (HLS de Skool) a MP4. |
| `mediabunny.bundle.mjs` | [mediabunny](https://github.com/Vanilagy/mediabunny) 1.65.2 + `@mediabunny/mp3-encoder` 1.65.2 | MPL-2.0 (el codificador MP3 incluye [LAME](https://lame.sourceforge.io/), LGPL) | Convertir a MP4, M4A, MP3 y WAV, y unir video y audio que vienen por separado. |

`mediabunny.bundle.mjs` es un único módulo ES generado con esbuild a partir de
`tools/mediabunny-entry.mjs`, sin modificar el código de las librerías. Para
regenerarlo:

```bash
npm run vendor
```

El código fuente de mediabunny está en https://github.com/Vanilagy/mediabunny
(versión 1.65.2). El codificador MP3 usa WebAssembly en un worker, por eso el
`manifest.json` permite `'wasm-unsafe-eval'`.

## Huellas

Para comprobar que los archivos incluidos no han cambiado (`npm test` lo verifica):

| Archivo | SHA-256 |
| --- | --- |
| `mux.min.js` | `79da5742f8985d9362b14a3ca4d705eea726cea6d513d0d019c359bf4eec856b` |
| `mediabunny.bundle.mjs` | `ff8839429677baa5c2dc72088bdaff7dc8f90819890980e908f270e06255798e` |

Si se regenera `mediabunny.bundle.mjs`, hay que actualizar su huella aquí.
