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

// ── Verificar las órdenes ya firmadas ─────────────────────────────────────
const { verificarOrdenes } = require("../lib/oficina");

const orden = (over = {}) => ({ id: 1, accion: { tipo: "cortar", familia: "REMERA", cantidad: 40 },
  calculo: { familia: "REMERA" }, resuelta_en: "2026-11-20", ...over });

test("una orden de cortar se cumple si apareció un corte de esa familia después", () => {
  const r = verificarOrdenes([orden()], {
    cortes: [{ corte: 103, fecha: "2026-11-25", familia: "REMERA", cantidad: 300 }],
    stock: [], hoy: "2026-12-07",
  });
  assert.deepEqual(r.cumplidas.map(c => c.id), [1]);
  assert.deepEqual(r.incumplidas, []);
});

test("un corte anterior a la aprobación no la cumple", () => {
  const r = verificarOrdenes([orden()], {
    cortes: [{ corte: 99, fecha: "2026-11-10", familia: "REMERA", cantidad: 300 }],
    stock: [], hoy: "2026-12-07",
  });
  assert.deepEqual(r.cumplidas, []);
});

test("una orden sin cumplir dentro de los días de gracia todavía no se marca", () => {
  const r = verificarOrdenes([orden({ resuelta_en: "2026-12-05" })],
    { cortes: [], stock: [], hoy: "2026-12-07", diasDeGracia: 10 });
  assert.deepEqual(r.cumplidas, []);
  assert.deepEqual(r.incumplidas, []);
});

test("pasados los días de gracia, una orden que nadie ejecutó se marca incumplida", () => {
  const r = verificarOrdenes([orden({ resuelta_en: "2026-11-01" })],
    { cortes: [], stock: [], hoy: "2026-12-07", diasDeGracia: 10 });
  assert.deepEqual(r.incumplidas.map(c => c.id), [1]);
});

test("una orden de mover se cumple cuando el stock del destino subió", () => {
  const r = verificarOrdenes([{ id: 2, resuelta_en: "2026-12-01",
      accion: { tipo: "mover", sku: "1", talle: "M", hasta: "Palermo", cantidad: 4 },
      calculo: { enLocal: 0 } }],
    { cortes: [], stock: [{ sku: "1", talle: "M", local: "Palermo", cantidad: 4 }], hoy: "2026-12-07" });
  assert.deepEqual(r.cumplidas.map(c => c.id), [2]);
});

test("sin dato de cortes no se marca nada incumplido: no saber no es lo mismo que no pasó", () => {
  const r = verificarOrdenes([orden({ resuelta_en: "2026-11-01" })],
    { cortes: null, stock: [], hoy: "2026-12-07", diasDeGracia: 10 });
  assert.deepEqual(r.incumplidas, [], "sin fuente de verdad, callarse");
  assert.deepEqual(r.cumplidas, []);
});

// Una propuesta de red no tiene local de destino: el problema es que no queda en
// NINGÚN local, así que la orden a central es "mandá a la red". Con `hasta` en
// null, buscar el stock de un local llamado null da siempre 0 y la orden se
// marcaría incumplida a los diez días aunque central haya repuesto de verdad.
test("una orden de red se cumple cuando reapareció stock en cualquier local", () => {
  const red = { id: 3, resuelta_en: "2026-12-01",
    accion: { tipo: "enviar", sku: "50200", talle: "2", hasta: null, cantidad: 22 },
    calculo: { enRed: 0, enLocal: 0, local: null } };
  const r = verificarOrdenes([red], {
    cortes: [], hoy: "2026-12-07",
    stock: [{ sku: "50200", talle: "2", local: "Dot", cantidad: 9 }],
  });
  assert.deepEqual(r.cumplidas.map(c => c.id), [3]);
});

test("una orden de red sigue incumplida si el stock reapareció en otro producto", () => {
  const red = { id: 3, resuelta_en: "2026-11-01",
    accion: { tipo: "enviar", sku: "50200", talle: "2", hasta: null, cantidad: 22 },
    calculo: { enRed: 0, enLocal: 0, local: null } };
  const r = verificarOrdenes([red], {
    cortes: [], hoy: "2026-12-07", diasDeGracia: 10,
    stock: [{ sku: "99999", talle: "2", local: "Dot", cantidad: 9 }],
  });
  assert.deepEqual(r.incumplidas.map(c => c.id), [3]);
});

// ── El candado de la prosa ────────────────────────────────────────────────
const { conPropuestaNarrada } = require("../lib/oficina");

test("si el modelo devuelve un número que no está en el cálculo, se descarta su texto", () => {
  const p = { razonamiento: "quedan 3", calculo: { velocidadDia: 0.75, enLocal: 1, corte: { cantidad: 41 } } };
  const r = conPropuestaNarrada(p, "Palermo vende 0,75 por día y le quedan 97. Hay que cortar 41.");
  assert.equal(r.razonamiento, "quedan 3", "el 97 no está en el cálculo: se queda la plantilla");
});

test("un texto cuyos números están todos en el cálculo sí reemplaza la plantilla", () => {
  const p = { razonamiento: "quedan 1", calculo: { velocidadDia: 0.75, enLocal: 1, corte: { cantidad: 41 } } };
  const r = conPropuestaNarrada(p, "Palermo lo vende a 0,75 por día y le queda 1. El corte sería de 41.");
  assert.match(r.razonamiento, /0,75/);
});

// Un texto sin un solo número pasa el candado por la puerta de atrás: no miente
// ninguna cifra porque no dice ninguna. Pero reemplaza una plantilla que sí las
// mostraba, y la propuesta deja de ser verificable de un vistazo.
test("una prosa sin ningún número no reemplaza la plantilla", () => {
  const p = { razonamiento: "Dot vende 0,75 por día y le queda 1.", calculo: { velocidadDia: 0.75, enLocal: 1 } };
  const r = conPropuestaNarrada(p, "Este producto se está vendiendo muy bien y conviene reponerlo cuanto antes.");
  assert.equal(r.razonamiento, "Dot vende 0,75 por día y le queda 1.");
});

test("un texto vacío o nulo deja la plantilla intacta", () => {
  const p = { razonamiento: "quedan 1", calculo: { enLocal: 1 } };
  assert.equal(conPropuestaNarrada(p, "").razonamiento, "quedan 1");
  assert.equal(conPropuestaNarrada(p, null).razonamiento, "quedan 1");
});

test("los números de texto del cálculo no habilitan cifras: un sku no es una cantidad", () => {
  // sku "50200" y talle "2" son strings. Si el modelo escribe "quedan 2", ese 2
  // no está permitido: viene del talle, no de una cantidad.
  const p = { razonamiento: "no quedan", calculo: { sku: "50200", talle: "2", enRed: 0, velocidadDia: 0.75 } };
  const r = conPropuestaNarrada(p, "Quedan 2 unidades en la red.");
  assert.equal(r.razonamiento, "no quedan");
});
