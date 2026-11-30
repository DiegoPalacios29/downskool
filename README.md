# downskool

Extensión de Chrome y Edge (Manifest V3), gratuita y de código abierto, para descargar
los videos de los cursos de [Skool](https://www.skool.com) **a los que ya tienes acceso**.

## Qué hace

- **Modo curso:** al abrir la sección *Classroom* de un curso, el panel lista todas las
  lecciones con video, agrupadas por módulo. Marcas o desmarcas las que quieras
  (o usas "Todos") y pulsas **Descargar seleccionados**.
- **Formato:** video **MP4**, o solo audio en **MP3**, **M4A** (AAC, sin recodificar) o
  **WAV**. Para solo audio se baja la versión más liviana del stream, así es más rápido.
- **Calidad:** máxima, 1080p, 720p, 480p o 360p (la más cercana sin pasarse).
- **Cola de descargas:** se abre una pestaña que baja los videos, con el progreso y el
  estado de cada lección. Se guardan por módulo:
  `Descargas/<Comunidad>/<Curso>/01 - <Módulo>/01 - <Lección>.mp4`.
- **A la vez:** baja 1, 2 o 3 lecciones al mismo tiempo.
- **Pausar y cancelar:** la cola se puede pausar y reanudar, o cancelar. Al cancelar no
  quedan archivos a medias y lo ya descargado se conserva. Una pausa larga puede hacer
  que caduque el enlace de un video a medias: esa lección dará error y basta repetirla.
- **Todos los cursos:** en la portada del *Classroom* el panel lista los cursos de la
  comunidad; marcas los que quieras y se descargan uno tras otro, cada uno en su carpeta.
  Los cursos bloqueados salen tachados, sin casilla y con el motivo en rojo (por ejemplo,
  «se desbloquea en el nivel 4»): downskool solo descarga contenido al que ya tienes acceso.
- **Saltar lo ya descargado:** al repetir la descarga de un curso no se vuelven a bajar
  los videos, adjuntos e imágenes que ya están; solo lo nuevo. El texto de cada lección
  se actualiza en vez de duplicarse. En una carpeta elegida se mira la carpeta; en
  Descargas, el historial de descargas del navegador (solo cuenta el archivo que está
  justo en el destino de ahora y sigue en disco). Esa comprobación puede tardar unos
  segundos al empezar, y la primera vez downskool baja y borra un archivo de prueba
  diminuto para saber dónde está tu carpeta de Descargas. Si no se puede abrir una
  lección para revisar su texto y sus adjuntos, se avisa en vez de darla por buena.
  Al terminar, **Reintentar lo que falló** vuelve a intentar solo las lecciones con
  error, canceladas, sin revisar o con algún adjunto o transcripción pendiente. De cada
  una no se vuelve
  a bajar lo que el intento anterior ya guardó, el índice conserva lo de las demás y, si
  cerraste la pestaña de Skool, basta con tener otra abierta.
- **Índice del curso:** al terminar (o al cancelar, con lo que se alcanzó a bajar) se crea
  `00 - Índice.md` en la carpeta del curso, con los módulos y lecciones en orden y enlaces
  al video y al texto de cada una. Si repites la descarga, el índice se reemplaza (en una
  carpeta elegida conserva los enlaces a lo que ya estaba descargado).
- **Todo el texto en un documento:** opcional; `00 - Texto completo.md` reúne el texto de
  todas las lecciones del curso, también de las que no descargues en esa ocasión.
- **Transcripción (opcional):** marca *Guardar la transcripción* y elige el formato:
  texto (`.txt`), Markdown (`.md`) o subtítulos (`.srt`, `.vtt`). downskool guarda los
  subtítulos que trae el propio video: si el video no tiene subtítulos, no hay
  transcripción (no se transcribe el audio). El texto queda como
  `<Lección> - transcripción.txt` y los subtítulos con el mismo nombre que el video, para
  que el reproductor los cargue solo. Funciona con el video propio de Skool; los de
  YouTube, Vimeo, Loom o Wistia no la traen por esta vía.
- **Carpeta de la comunidad:** los cursos de una misma comunidad de Skool van juntos,
  dentro de una carpeta con su nombre: `<Destino>/<Comunidad>/<Curso>/…`. Se puede
  desactivar en el panel. Si ya tenías cursos descargados sueltos en una carpeta elegida,
  muévelos dentro de la carpeta de la comunidad para que **Saltar lo ya descargado** los
  reconozca. En Descargas no sirve moverlos (ahí se reconocen por el historial del
  navegador, que recuerda la ruta original): para esos cursos, desmarca la casilla.
- **Adjuntos que quedan en Descargas:** para guardar un archivo en la carpeta elegida,
  downskool tiene que poder leerlo, y hay servidores que no lo permiten (por ejemplo, un
  `.zip` alojado en el sitio de quien creó el curso). En ese caso lo baja el navegador,
  que solo sabe guardar en Descargas. Al terminar, la página ofrece **Traerlos a la
  carpeta**: te pide permiso solo para esos servidores, guarda los archivos en la carpeta
  del curso y borra la copia de Descargas (solo el archivo, y solo si el que guardó en la
  carpeta tiene el mismo tamaño; la carpeta vacía que queda en Descargas la puedes borrar
  tú). El permiso se retira al terminar, salvo que marques **Recordar este permiso**. Si
  ni con permiso se pueden leer, se quedan en Descargas y la página lo dice.
- **Guardar en:** una subcarpeta de Descargas (escribe su nombre, p. ej. `Cursos`) o
  cualquier otra carpeta del disco (pega su ruta, p. ej.
  `C:\Users\tú\Documents\Cursos`). Ver [Carpeta de destino](#carpeta-de-destino).
- **Texto de la lección:** junto a cada video se guarda un `.md` con lo que el creador
  escribió debajo (explicación, enlaces, prompts) y la lista de recursos adjuntos. Las
  lecciones que solo tienen texto también aparecen en la lista, con la etiqueta *Texto*.
- **Adjuntos:** se descargan los archivos de cada lección (PDF, plantillas, `.json`...) y
  las imágenes de su texto, y el `.md` los enlaza. Los enlaces a páginas (Notion, Drive, un
  sitio web) se quedan como enlaces, y los programas (`.exe`, `.bat`...) no se bajan solos.
  Si Skool no entrega algún archivo, la cola lo dice y el `.md` lo deja indicado.
- **Una carpeta por lección:** cada lección en su carpeta, con su video, su texto y sus
  adjuntos: `<Curso>/01 - <Módulo>/01 - <Lección>/`. Si la desactivas, todo va junto y
  los adjuntos llevan delante el nombre de la lección.
- **YouTube con doble clic:** los videos de YouTube se bajan con
  [yt-dlp](https://github.com/yt-dlp/yt-dlp) (gratuito). downskool deja en la carpeta del
  curso el archivo `00 - Descargar videos de YouTube.bat`: haces doble clic y se descargan
  solos, con el mismo formato y calidad y junto a las demás lecciones. También muestra los
  comandos para copiar y pegar, como antes.
- **Modo lección:** si un video no aparece en la lista, reprodúcelo unos segundos. La
  extensión detecta el stream en la red y lo muestra en *Video de esta lección*.
- **Videos de una publicación** (por ejemplo, la grabación de un directo que alguien subió
  a la comunidad): abre la publicación, dale a reproducir unos segundos y abre el panel.
  Aparece en *Video de esta página* con su botón **Descargar**. Si el video trae
  subtítulos, la casilla de la transcripción también sirve aquí.

| Origen del video | Soporte |
| --- | --- |
| Videos nativos de Skool (`stream.video.skool.com`, HLS) | ✅ en el navegador; el MP4 se escribe a medida que baja, así que la duración del video no importa |
| Vimeo | ✅ en el navegador (une video y audio en un MP4); si Vimeo lo bloquea, se ofrece el comando de yt-dlp |
| Loom | ✅ en el navegador (si el video es público o tienes acceso); si falla, comando de yt-dlp |
| Wistia | ✅ en el navegador (MP4 en la calidad elegida); si falla, comando de yt-dlp |
| MP4 directos | ✅ |
| YouTube | ✅ con yt-dlp (el navegador no puede: YouTube lo impide y cambia sus protecciones a menudo) |
| Lecciones sin acceso (🔒) o streams cifrados / DRM | ❌ |

### Carpeta de destino

Chrome solo deja a las extensiones guardar dentro de la carpeta de descargas, y no
permite salir de ella con accesos directos (`mklink`, `ln -s`). Para guardar en otra
carpeta, downskool usa el permiso de carpetas de Chrome:

1. En el panel, pega la ruta en **Guardar en** (se recuerda).
2. La primera vez, la pestaña de descargas muestra el botón **Elegir la carpeta**:
   selecciónala en la ventana que se abre y acepta el permiso de edición.
3. Las siguientes veces downskool la recuerda. Si Chrome vuelve a pedir el permiso,
   basta un clic en **Permitir guardar en la carpeta**.

La carpeta tiene que existir, y Chrome no acepta carpetas del sistema ni la raíz de
Documentos, Escritorio o Descargas (una subcarpeta sí). Con **Guardar en Descargas esta
vez** se usa `Descargas/<nombre de la carpeta>/`.

### Cursos largos: que la descarga no se quede parada

Los navegadores ponen en reposo las pestañas que llevan un rato en segundo plano, y una
pestaña en reposo deja de trabajar. downskool necesita dos despiertas: la de descargas y
la de Skool. Para que un curso largo llegue al final:

- Mientras descarga, las dos pestañas le piden al navegador que no las ponga en reposo.
- Ninguna espera es infinita. Si una conexión se queda colgada, downskool la corta y la
  reintenta; si solo va lenta, la deja seguir.
- Si la pestaña de Skool no contesta, primero mira si sigue ahí. Si solo va lenta, le da
  más tiempo; si está dormida, la recarga y sigue.
- Si la pestaña de Skool se cerró o no vuelve, la cola se pone **en pausa** y lo avisa, en
  vez de dar por fallado todo lo que falta: abre el curso en Skool en otra pestaña y pulsa
  **Reanudar**.
- Si pasa un rato sin avanzar, la página lo dice.
- Si aun así se corta (se cerró el navegador, se suspendió el equipo), vuelve a lanzar la
  descarga con **Saltar lo que ya está descargado**: sigue donde se quedó.

Ayuda dejar la ventana de descargas abierta y que el equipo no se suspenda. En Edge puedes
además añadir `www.skool.com` a **No poner nunca estos sitios en suspensión**, en
`edge://settings/system`.

### YouTube con yt-dlp

**Con doble clic.** Al terminar la cola, si el curso tiene videos de YouTube (o alguno de
Vimeo o Loom que el navegador no pudo bajar), downskool crea
`00 - Descargar videos de YouTube.bat`:

- Con una carpeta elegida, lo guarda él mismo en la carpeta de cada curso.
- En Descargas, lo guardas con el botón **Guardar «00 - Descargar videos de
  YouTube.bat»** de la página de descargas (el navegador pide confirmación para ese tipo
  de archivo: elige **Conservar**).

Haz doble clic en el archivo. Si Windows muestra un aviso de seguridad, elige **Ejecutar**
(o **Más información** y luego **Ejecutar de todas formas**). La primera vez se ofrece a
instalar yt-dlp y FFmpeg; después, cierra la ventana y vuelve a hacer doble clic. Los
videos quedan junto a su lección. Con una carpeta elegida, si repites la descarga del
curso con **Saltar lo ya descargado**, downskool los reconoce y los enlaza en el índice
(en Descargas no puede verlos: solo conoce lo que bajó el navegador).

El archivo solo se crea en Windows.

Es un archivo de comandos de texto que crea downskool; puedes abrirlo con el Bloc de notas
para ver lo que hace. Los títulos y enlaces del curso van siempre entre comillas, y un
enlace que no sea una dirección normal se deja fuera, para que nada de lo que escribió
quien creó el curso pueda ejecutarse como un comando.

**A mano.** Si prefieres no usar el archivo:

1. Instala yt-dlp y FFmpeg una sola vez, en el Símbolo del sistema:

   ```bash
   winget install yt-dlp.yt-dlp
   ```

   ```bash
   winget install Gyan.FFmpeg
   ```

2. Cierra y vuelve a abrir el Símbolo del sistema.
3. Al terminar la cola, downskool muestra el comando de cada video de YouTube. Pulsa
   **Copiar**, pégalo en el Símbolo del sistema y pulsa Enter.

Descargar videos de YouTube va contra sus condiciones de uso: hazlo solo con contenido
que tengas derecho a guardar.

## Instalación (modo desarrollador)

1. Descarga el `.zip` de la última versión en
   [Releases](https://github.com/DiegoPalacios29/downskool/releases/latest) y
   descomprímelo: queda una carpeta `downskool`. (O clona este repositorio.)
2. Abre `chrome://extensions` (o `edge://extensions` en Edge) y activa **Modo de desarrollador**.
3. Pulsa **Cargar descomprimida** (**Cargar desempaquetada** en Edge) y elige la carpeta `downskool`.
4. Abre (o recarga con F5) la página de un curso en Skool y pulsa el icono de downskool.

Para actualizar: descarga la versión nueva, sustituye la carpeta y pulsa el botón
**Recargar** de la extensión (si clonaste el repositorio, `git pull` y **Recargar**).

Cada versión publicada lleva en su nota la huella SHA-256 del `.zip`, para comprobar la
descarga. En Windows (PowerShell): `Get-FileHash downskool-vX.Y.Z.zip -Algorithm SHA256`.

## Desarrollo

```bash
npm test         # pruebas del lector HLS, yt-dlp, Wistia, destino, texto, adjuntos e índice
npm run vendor   # regenera src/vendor/mediabunny.bundle.mjs
npm run zip      # genera downskool.zip para distribuir
```

Estructura:

- `src/background.js`: service worker. Detecta streams `.m3u8`/`.mp4` en la red y añade
  el Referer de Skool a las descargas de la extensión.
- `src/content.js`: lee `__NEXT_DATA__` de Skool para listar cursos y lecciones y resolver el video de cada una.
- `src/popup.*`: panel con las opciones y la lista de lecciones o de cursos.
- `src/downloader.*`: cola de descargas (varias lecciones a la vez, pausa y cancelación), descarga HLS
  en paralelo y escritura directa a disco.
- `src/wistia.js`: elige el archivo de un video de Wistia.
- `src/dest.js`: interpreta el destino escrito en el panel.
- `src/lessontext.js`: convierte el texto de una lección a Markdown.
- `src/lessons.js`: numeración de las lecciones y elementos de la cola.
- `src/courseindex.js`: índice del curso y documento con todo el texto.
- `src/attachments.js`: qué adjuntos se descargan y con qué nombre.
- `src/convert.mjs`: conversión de formatos y unión de video + audio con mediabunny.
- `src/hls.js`: lector de listas HLS (master y media, fMP4, rangos de bytes, calidad).
- `src/ytdlp.js`: comandos de yt-dlp.
- `src/captions.js`: transcripción a partir de los subtítulos del video (WebVTT).
- `src/vendor/`: librerías incluidas (ver [su README](src/vendor/README.md)).

### Cómo encuentra los videos

Skool es una app Next.js y cada página trae sus datos en `<script id="__NEXT_DATA__">`:

- `props.pageProps.course` es el árbol del curso. Las lecciones tienen `unitType: "module"`;
  `metadata.videoId` indica un video nativo y `metadata.videoLink` uno externo.
  `metadata.desc` es el texto de la lección (`[v2]` + JSON del editor, o texto plano) y
  `metadata.resources` sus archivos y enlaces adjuntos. Un archivo subido a Skool no
  trae enlace: se pide uno temporal con `POST https://api2.skool.com/files/<id>/download-url`.
- En la portada del Classroom, `props.pageProps.allCourses` es la lista de cursos; cada uno
  se abre en `/<comunidad>/classroom/<name>`. Un curso al que tienes acceso trae
  `metadata.hasAccess: 1`; uno bloqueado no trae ese campo, y su condición va en
  `minAccessLevel` (nivel), `lockFreeTrial` (prueba gratuita) y `minTier` (suscripción).
- Al abrir una lección (`?md=<id>`), `props.pageProps.video` trae `playbackId` y
  `playbackToken`, y el stream es
  `https://stream.video.skool.com/<playbackId>.m3u8?token=<playbackToken>`.
  El token caduca en unas horas, así que downskool pide cada lección justo antes de
  descargarla.

> Skool no publica la estructura de sus datos, y puede cambiarla. Si la lista del curso
> sale vacía, el modo lección (reproducir el video) sigue funcionando. Abre un issue
> con la URL del tipo de página donde falla.

## Seguridad y privacidad

**Qué datos usa y adónde van.** downskool no tiene servidores propios, no lleva analítica
ni publicidad y no envía nada a su autor ni a terceros. Solo habla con:

- Skool, con tu sesión ya abierta, para leer las lecciones de los cursos a los que tienes
  acceso y pedir sus archivos.
- Los servidores donde están los videos (Skool/Mux, Vimeo, Loom, Wistia) y los adjuntos
  de cada lección, para descargarlos. A esos no les manda tu sesión de Skool.

Qué guarda en el navegador, y nada más:

- Tus preferencias del panel, incluida la carpeta de destino que escribiste.
- La ruta de tu carpeta de Descargas (para reconocer lo ya descargado) y el permiso para
  escribir en las carpetas que elegiste.
- Mientras el navegador está abierto: la lista de descargas en curso y las direcciones de
  video vistas en la pestaña de Skool. La lista se borra al terminar; si cierras su página
  antes, al cerrar el navegador.

Todo eso se borra al quitar la extensión.

**Permisos que pide y para qué.**

| Permiso | Para qué |
| --- | --- |
| `https://*.skool.com/*` | Leer las lecciones en la pestaña de Skool y bajar su video. |
| `*.mux.com`, `*.vimeo.com`, `*.vimeocdn.com`, `*.akamaized.net`, `*.loom.com`, `*.cloudfront.net`, `*.wistia.com`, `*.wistia.net` | Descargar los videos alojados en Mux, Vimeo, Loom y Wistia (sus redes de distribución incluidas). No se inyecta nada en esas páginas. |
| `downloads` | Guardar archivos en Descargas, consultar el historial para reconocer lo ya descargado, y borrar una descarga que resultó no ser el archivo (o la copia de Descargas al traerla a tu carpeta). |
| `storage` | Recordar las opciones del panel. |
| `webRequest` | "Modo lección": anotar la dirección del video que carga la pestaña de Skool, solo de los servidores de video de la fila anterior. No modifica ni bloquea nada. |
| `declarativeNetRequestWithHostAccess` | Añadir la cabecera `Referer` de Skool a las descargas que hace la propia extensión, como haría el reproductor. |
| Opcional: `https://*/*` | No concede nada al instalar. Solo se usa si pulsas **Traerlos a la carpeta**, y solo para los servidores que se te muestran en ese momento. Se retira al terminar, salvo que marques que lo recuerde. |

**Lo que viene de un curso no se ejecuta.** Los títulos, enlaces y archivos de un curso los
pone quien lo creó, así que se tratan como datos que no son de fiar:

- Solo se guardan solos archivos de tipos conocidos (documentos, datos, imágenes, audio,
  video). Programas, scripts, accesos directos, SVG, XML y documentos de Office con macros
  (`.docm`, `.xlsm`…) nunca. Los formatos antiguos de Office (`.doc`, `.xls`, `.ppt`) sí se
  guardan; pueden llevar macros, que Office bloquea por defecto en archivos descargados.
- Solo se piden direcciones `https` cuyo servidor tiene un nombre público: no se piden
  direcciones numéricas, de tu equipo ni con nombres de red local. (No es un cortafuegos:
  lo que resuelva o redirija el propio navegador queda fuera de su alcance.)
- Los nombres de archivo y carpeta se limpian, y nada se escribe fuera de la carpeta de
  destino.
- En el archivo `.bat` de YouTube y en las líneas para copiar y pegar, todo dato del curso
  va entre comillas y los enlaces se reconstruyen o se descartan. Si un nombre o un
  enlace lleva símbolos que una terminal podría interpretar, esa línea no se ofrece.
- Las páginas de la extensión no cargan código de internet ni muestran HTML de los cursos.

**Código de terceros.** Dos bibliotecas, incluidas en el repositorio y sin cargar nada en
tiempo de ejecución: ver [`src/vendor/README.md`](src/vendor/README.md), con su versión y
su huella SHA-256 (`npm test` comprueba que no han cambiado).

**Descárgala solo de este repositorio.** Cada versión publicada en *Releases* lleva la
huella SHA-256 de su `.zip`. Para avisar de un problema de seguridad, ver
[`SECURITY.md`](SECURITY.md).

## Uso responsable

Usa downskool solo con contenido que tienes derecho a ver, para verlo sin conexión.
No redistribuyas cursos de otras personas. Respeta los términos de Skool y de los
creadores.

Proyecto independiente, sin relación con Skool ni con otras extensiones.
