# Seguridad

## Avisar de un problema

Si encuentras un fallo de seguridad en downskool, por favor no lo publiques en un issue
abierto. Usa **Security → Report a vulnerability** en este repositorio de GitHub (aviso
privado). Cuenta qué versión usas, en qué navegador, y los pasos para reproducirlo.

Se corrige en la última versión publicada; no hay versiones antiguas con soporte.

## Qué se considera un problema

downskool trata como no fiable todo lo que viene de un curso (títulos, enlaces, nombres y
contenido de los archivos) y de las páginas que visita. Interesa especialmente cualquier
forma de que ese contenido consiga:

- ejecutar código en la extensión o en el equipo (por ejemplo, a través del archivo `.bat`
  de yt-dlp o de un adjunto guardado automáticamente);
- escribir fuera de la carpeta de destino;
- hacer que la extensión envíe la sesión de Skool u otros datos a un tercero;
- descargar contenido al que la cuenta no tiene acceso.

## Qué no es un problema de seguridad

- Que un curso bloqueado no se pueda descargar: es intencionado.
- Que el navegador o Windows avisen al guardar o abrir el archivo `.bat`.

## Cómo comprobar lo que instalas

- Descarga solo desde los *Releases* de este repositorio y compara la huella SHA-256 del
  `.zip` con la publicada en la nota de la versión.
- El código va sin compilar ni minimizar, salvo dos bibliotecas de terceros, cuya versión
  y huella están en [`src/vendor/README.md`](src/vendor/README.md).
