const test = require("node:test");
const assert = require("node:assert");
const { blockedReason, prepareLessons, toItem, courseItems } = require("../src/lessons.js");

const lesson = (id, section, source, extra = {}) => ({ id, title: `Lección ${id}`, section, source, locked: false, videoLink: null, ...extra });

test("numeración por módulo y lecciones de solo texto", () => {
  const lessons = [
    lesson("a", "Uno", "Skool"), lesson("b", "Uno", null), lesson("c", "Dos", "YouTube"), lesson("d", "Dos", "Skool"), lesson("e", "", "Skool"),
  ];
  prepareLessons(lessons);
  assert.deepEqual(lessons.map((l) => [l.sectionNumber, l.numberInSection, l.textOnly]),
    [[1, 1, false], [1, 2, true], [2, 1, false], [2, 2, false], [3, 1, false]]);
});

test("curso sin módulos y curso donde Skool no marca ningún video", () => {
  const flat = [lesson("a", "", "Skool"), lesson("b", "", null)];
  prepareLessons(flat);
  assert.deepEqual(flat.map((l) => [l.sectionNumber, l.numberInSection]), [[1, 1], [1, 2]]);
  // Si ninguna lección trae video detectado, ninguna se trata como de solo texto.
  const unknown = [lesson("a", "", null), lesson("b", "", null)];
  prepareLessons(unknown);
  assert.deepEqual(unknown.map((l) => l.textOnly), [false, false]);
});

test("elemento de la cola", () => {
  const lessons = [lesson("a", "Uno", "Skool"), lesson("b", "Uno", "YouTube", { videoLink: "https://youtu.be/x" })];
  prepareLessons(lessons);
  assert.deepEqual(toItem(lessons[1], 1, { course: "Curso", courseUrl: "https://www.skool.com/g/classroom/abc" }), {
    kind: "lesson", lessonId: "b", title: "Lección b", number: 2, section: "Uno", sectionNumber: 1, numberInSection: 2,
    source: "YouTube", videoLink: "https://youtu.be/x", textOnly: false,
    course: "Curso", courseUrl: "https://www.skool.com/g/classroom/abc",
  });
});

test("curso entero: sin las bloqueadas, y las de solo texto solo si se guarda el texto", () => {
  const make = () => [
    lesson("a", "Uno", "Skool"), lesson("b", "Uno", null), lesson("c", "Uno", "Skool", { locked: true }), lesson("d", "Dos", "Skool"),
  ];
  assert.equal(blockedReason(make()[2]), "Bloqueada: no tienes acceso a esta lección");
  assert.equal(blockedReason(make()[0]), null);
  const options = { course: "Curso", courseUrl: "u" };
  const withText = courseItems(make(), { ...options, text: true });
  assert.deepEqual(withText.map((i) => i.lessonId), ["a", "b", "d"]);
  // La numeración cuenta todas las lecciones del curso, aunque alguna no se baje.
  assert.deepEqual(withText.map((i) => [i.number, i.sectionNumber, i.numberInSection]), [[1, 1, 1], [2, 1, 2], [4, 2, 1]]);
  assert.deepEqual(courseItems(make(), { ...options, text: false }).map((i) => i.lessonId), ["a", "d"]);
  assert.deepEqual(courseItems([], { ...options, text: true }), []);
});
