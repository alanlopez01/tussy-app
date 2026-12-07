// El motor. Lo puro —qué crear, qué caducar, cómo se agrupa un lote— se prueba
// acá; lo que toca la base se verifica a mano en el paso de verificación.
const test = require("node:test");
const assert = require("node:assert/strict");
const { diffPropuestas, agruparLote } = require("../lib/oficina");

const prop = (clave, over = {}) => ({ clave, titulo: "t", razonamiento: "r", escalon: 1,
  accion: { tipo: "enviar", cantidad: 10 }, calculo: {}, ...over });

test("una propuesta nueva se crea", () => {
  const d = diffPropuestas([], [prop("falta:1:M:Dot")]);
  assert.equal(d.crear.length, 1);
  assert.deepEqual(d.caducar, []);
});

test("correr dos veces no duplica: la misma clave se mantiene, no se crea de nuevo", () => {
  const pendiente = { id: 7, clave: "falta:1:M:Dot" };
  const d = diffPropuestas([pendiente], [prop("falta:1:M:Dot")]);
  assert.deepEqual(d.crear, []);
  assert.deepEqual(d.mantener, [7]);
  assert.deepEqual(d.caducar, []);
});

test("un problema que desapareció caduca solo", () => {
  const d = diffPropuestas([{ id: 7, clave: "falta:1:M:Dot" }], []);
  assert.deepEqual(d.caducar, [7]);
});

test("si el problema cambió de escalón se mantiene la propuesta, no se duplica", () => {
  // El índice único ya lo impide en la base; esto es para que el motor no lo intente.
  const d = diffPropuestas(
    [{ id: 7, clave: "falta:1:M:Dot", escalon: 1 }],
    [prop("falta:1:M:Dot", { escalon: 4 })]);
  assert.deepEqual(d.crear, []);
  assert.deepEqual(d.mantener, [7]);
});

test("el lote agrupa por familia y color, y suma por talle", () => {
  const lotes = agruparLote([
    prop("a", { accion: { tipo: "cortar", familia: "REMERA", color: "blanco", talle: "M", cantidad: 40 } }),
    prop("b", { accion: { tipo: "cortar", familia: "REMERA", color: "blanco", talle: "L", cantidad: 40 } }),
    prop("c", { accion: { tipo: "cortar", familia: "BUZO",   color: "negro",  talle: "M", cantidad: 20 } }),
  ]);
  assert.equal(lotes.length, 2);
  const remera = lotes.find(l => l.familia === "REMERA");
  assert.equal(remera.cantidad, 80);
  assert.equal(remera.detalle.length, 2);
  assert.deepEqual(remera.detalle.map(d => d.talle).sort(), ["L", "M"]);
});

test("el lote suma los talles repetidos en vez de listarlos dos veces", () => {
  const lotes = agruparLote([
    prop("a", { accion: { tipo: "cortar", familia: "REMERA", color: "blanco", talle: "M", cantidad: 40 } }),
    prop("b", { accion: { tipo: "cortar", familia: "REMERA", color: "blanco", talle: "M", cantidad: 10 } }),
  ]);
  assert.equal(lotes[0].detalle.length, 1);
  assert.equal(lotes[0].detalle[0].cantidad, 50);
});

test("solo entran al lote las propuestas de cortar", () => {
  const lotes = agruparLote([
    prop("a", { accion: { tipo: "mover", familia: "REMERA", talle: "M", cantidad: 4 } }),
    prop("b", { accion: { tipo: "enviar", familia: "REMERA", talle: "M", cantidad: 4 } }),
  ]);
  assert.deepEqual(lotes, []);
});
