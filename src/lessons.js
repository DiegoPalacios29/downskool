// downskool - de la lista de lecciones de un curso (content.js) a los elementos
// de la cola de descargas. Lo usan el panel y la página de descargas.

// Por qué una lección no se puede descargar (o null si sí se puede).
function blockedReason(lesson) {
  if (lesson.locked) return "Bloqueada: no tienes acceso a esta lección";
  return null;
}

// Posición de cada lección dentro de su módulo (para nombrar los archivos en
// orden) y si es de solo texto: si Skool marca videos en alguna lección del
// curso, las que no lo tienen son de solo texto.
function prepareLessons(lessons) {
  const anyVideo = lessons.some((l) => l.source);
  let lastSection = null, sectionNumber = 0, numberInSection = 0;
  for (const lesson of lessons) {
    if (lesson.section !== lastSection) {
      lastSection = lesson.section;
      sectionNumber++;
      numberInSection = 0;
    }
    lesson.sectionNumber = sectionNumber;
    lesson.numberInSection = ++numberInSection;
    lesson.textOnly = anyVideo && !lesson.source;
  }
}

// Lo que la cola necesita de una lección. `index` es su posición en el curso.
const toItem = (l, index, extra = {}) => ({
  kind: "lesson", lessonId: l.id, title: l.title, number: index + 1,
  section: l.section, sectionNumber: l.sectionNumber, numberInSection: l.numberInSection,
  source: l.source, videoLink: l.videoLink, textOnly: l.textOnly, ...extra,
});

/**
 * Elementos de la cola al descargar un curso entero: todas las lecciones a las
 * que se tiene acceso; las de solo texto, solo si se va a guardar el texto.
 * @param {object[]} lessons  lecciones del curso, en orden.
 * @param {{ text: boolean, course: string, courseUrl: string }} options
 */
function courseItems(lessons, { text, course, courseUrl }) {
  prepareLessons(lessons);
  const items = [];
  lessons.forEach((lesson, i) => {
    if (blockedReason(lesson) || (lesson.textOnly && !text)) return;
    items.push(toItem(lesson, i, { course, courseUrl }));
  });
  return items;
}

// Todas las lecciones del curso, en orden, para el índice (incluye las que no se
// van a descargar). Mismos campos que un elemento de la cola, más `locked`.
function outlineOf(lessons) {
  prepareLessons(lessons);
  return lessons.map((lesson, i) => ({ ...toItem(lesson, i), locked: !!lesson.locked }));
}

const DownskoolLessons = { blockedReason, prepareLessons, toItem, courseItems, outlineOf };
if (typeof module !== "undefined") module.exports = DownskoolLessons;
else self.DownskoolLessons = DownskoolLessons;
