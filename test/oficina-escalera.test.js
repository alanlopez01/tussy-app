// La escalera: un producto que se vende y no está en el local, y la respuesta
// según dónde esté la prenda. Todo acá es puro, así que estos tests son la red
// de seguridad real del bot — lo que no esté probado acá no está probado.
const test = require("node:test");
const assert = require("node:assert/strict");
const { escalonar } = require("../lib/agentes/produccion/escalera");

const HOY = "2026-12-07";

// Un escenario mínimo al que cada test le cambia una cosa.
function datos(over = {}) {
  return {
    velocidad: [], stock: [], taller: [], crudo: null, central: null,
    duracion: { REMERA: 54, _default: 50 },
    familiasConMolde: ["REMERA", "BERMUDA", "BUZO"],
    excluidos: [], fechaFoto: HOY, hoy: HOY, piso: 0.25,
    ...over,
  };
}

test("escalón 0: si otro local lo tiene parado, se mueve", () => {
  const p = escalonar(datos({
    velocidad: [{ sku: "11167", talle: "L", producto: "REMERA ROOT", local: "Palermo", dia: 0.32 }],
    stock: [
      { sku: "11167", talle: "L", local: "Córdoba", cantidad: 6 },   // parado: no vende
      { sku: "11167", talle: "L", local: "Palermo", cantidad: 1 },   // casi sin nada
    ],
  }));
  assert.equal(p.length, 1);
  assert.equal(p[0].escalon, 0);
  assert.equal(p[0].accion.tipo, "mover");
  assert.equal(p[0].accion.desde, "Córdoba");
  assert.equal(p[0].accion.hasta, "Palermo");
  assert.equal(p[0].dirigidaA, "central", "toda la mercadería pasa por central");
});

test("escalón 1: si no hay en ningún local, la propuesta va a central", () => {
  const p = escalonar(datos({
    velocidad: [{ sku: "50200", talle: "2", producto: "REMERA LIBERTY", local: "Palermo", dia: 0.75 }],
    stock: [],
  }));
  assert.equal(p.length, 1);
  assert.equal(p[0].escalon, 1);
  assert.equal(p[0].accion.tipo, "enviar");
  assert.equal(p[0].dirigidaA, "central");
});

test("el cálculo del corte viaja desde el día uno, para que nadie recalcule al rutear", () => {
  const p = escalonar(datos({
    velocidad: [{ sku: "50200", talle: "2", producto: "REMERA LIBERTY", local: "Palermo", dia: 0.75 }],
  }));
  // 0,75/día × 54 días de duración de una remera = 40,5 → 41 enteras
  assert.equal(p[0].calculo.corte.cantidad, 41);
  assert.equal(p[0].calculo.corte.duracionDias, 54);
  assert.equal(p[0].calculo.familia, "REMERA");
});

test("si central tiene el terminado, se manda y no se corta", () => {
  const p = escalonar(datos({
    velocidad: [{ sku: "50200", talle: "2", producto: "REMERA LIBERTY", local: "Palermo", dia: 0.75 }],
    central: [{ sku: "50200", talle: "2", cantidad: 30 }],
  }));
  assert.equal(p[0].escalon, 1);
  assert.equal(p[0].accion.tipo, "enviar");
  assert.equal(p[0].calculo.central.tiene, 30);
});

test("si central no tiene nada, la propuesta nace en el escalón 4 y va a producción", () => {
  const p = escalonar(datos({
    velocidad: [{ sku: "50200", talle: "2", producto: "REMERA LIBERTY", local: "Palermo", dia: 0.75 }],
    central: [],   // dato presente y vacío: central no tiene
  }));
  assert.equal(p[0].escalon, 4);
  assert.equal(p[0].accion.tipo, "cortar");
  assert.equal(p[0].dirigidaA, "produccion");
});

test("escalón 3: si ya está cortado y en taller, no se pide de nuevo", () => {
  const p = escalonar(datos({
    velocidad: [{ sku: "50200", talle: "2", producto: "REMERA LIBERTY", local: "Palermo", dia: 0.75 }],
    central: [],
    taller: [{ familia: "REMERA", talle: "2", cantidad: 340 }],
  }));
  assert.equal(p[0].escalon, 3);
  assert.equal(p[0].accion.tipo, "avisar");
  assert.equal(p[0].calculo.taller.cantidad, 340);
  assert.match(p[0].razonamiento, /taller/i);
});

test("una familia que no se produce nunca llega a cortar", () => {
  const p = escalonar(datos({
    velocidad: [{ sku: "900", talle: "U", producto: "GORRA TRUCKER", local: "Dot", dia: 0.9 }],
    central: [],
  }));
  assert.equal(p.length, 1);
  assert.equal(p[0].escalon, 1, "se repone, no se corta");
  assert.notEqual(p[0].accion.tipo, "cortar");
  assert.equal(p[0].calculo.seProduce, false);
});

test("sin dato de familias no se filtra nada, pero la propuesta lo dice", () => {
  const p = escalonar(datos({
    velocidad: [{ sku: "900", talle: "U", producto: "GORRA TRUCKER", local: "Dot", dia: 0.9 }],
    central: [], familiasConMolde: null,
  }));
  assert.equal(p[0].calculo.seProduce, null);
});

test("por debajo del piso de velocidad no se propone nada", () => {
  const p = escalonar(datos({
    velocidad: [{ sku: "50200", talle: "2", producto: "REMERA LIBERTY", local: "Palermo", dia: 0.1 }],
  }));
  assert.deepEqual(p, []);
});

test("las filas sin talle no generan propuesta: dos de ellas tendrían la misma clave", () => {
  const p = escalonar(datos({
    velocidad: [
      { sku: "1", talle: "", producto: "REMERA A", local: "Dot", dia: 0.9 },
      { sku: "2", talle: null, producto: "REMERA B", local: "Dot", dia: 0.9 },
      { sku: "3", talle: "   ", producto: "REMERA C", local: "Dot", dia: 0.9 },
    ],
  }));
  assert.deepEqual(p, []);
});

test("las cantidades son enteras aunque el stock venga fraccionario", () => {
  const p = escalonar(datos({
    velocidad: [{ sku: "11167", talle: "L", producto: "REMERA ROOT", local: "Palermo", dia: 0.33 }],
    stock: [
      { sku: "11167", talle: "L", local: "Abasto", cantidad: 6.45 },
      { sku: "11167", talle: "L", local: "Palermo", cantidad: 0.5 },
    ],
  }));
  assert.ok(Number.isInteger(p[0].accion.cantidad), `no entera: ${p[0].accion.cantidad}`);
  assert.ok(p[0].accion.cantidad >= 1);
});

test("un producto excluido a mano no vuelve a aparecer", () => {
  const p = escalonar(datos({
    velocidad: [{ sku: "50200", talle: "2", producto: "REMERA LIBERTY", local: "Palermo", dia: 0.75 }],
    excluidos: ["50200|2"],
  }));
  assert.deepEqual(p, []);
});

test("la clave es la identidad del problema, así dos corridas iguales no duplican", () => {
  const d = datos({
    velocidad: [{ sku: "50200", talle: "2", producto: "REMERA LIBERTY", local: "Palermo", dia: 0.75 }],
  });
  assert.equal(escalonar(d)[0].clave, escalonar(d)[0].clave);
  assert.equal(escalonar(d)[0].clave, "falta:50200:2:Palermo");
});

test("un producto se ordena por velocidad, no por días de cobertura", () => {
  const p = escalonar(datos({
    velocidad: [
      { sku: "A", talle: "M", producto: "REMERA LENTA", local: "Dot", dia: 0.26 },
      { sku: "B", talle: "M", producto: "REMERA RAPIDA", local: "Dot", dia: 0.75 },
    ],
  }));
  assert.deepEqual(p.map(x => x.accion.sku), ["B", "A"]);
});

test("si la foto de stock no es de hoy, cada propuesta lo dice", () => {
  const p = escalonar(datos({
    velocidad: [{ sku: "50200", talle: "2", producto: "REMERA LIBERTY", local: "Palermo", dia: 0.75 }],
    fechaFoto: "2026-12-05", hoy: HOY,
  }));
  assert.equal(p[0].calculo.foto.fecha, "2026-12-05");
  assert.equal(p[0].calculo.foto.diasDeAtraso, 2);
  assert.match(p[0].razonamiento, /2 días/);
});

test("un local que lo vende y lo tiene de sobra no genera nada", () => {
  const p = escalonar(datos({
    velocidad: [{ sku: "50200", talle: "2", producto: "REMERA LIBERTY", local: "Palermo", dia: 0.5 }],
    stock: [{ sku: "50200", talle: "2", local: "Palermo", cantidad: 40 }],
  }));
  assert.deepEqual(p, []);
});

test("no se vacía el local que cede por debajo de lo que él mismo vende", () => {
  const p = escalonar(datos({
    velocidad: [
      { sku: "X", talle: "M", producto: "REMERA X", local: "Palermo", dia: 0.6 },
      { sku: "X", talle: "M", producto: "REMERA X", local: "Dot", dia: 0.05 },  // Dot casi no vende
    ],
    stock: [
      { sku: "X", talle: "M", local: "Dot", cantidad: 6 },
      { sku: "X", talle: "M", local: "Palermo", cantidad: 0 },
    ],
  }));
  assert.equal(p[0].escalon, 0);
  assert.ok(p[0].accion.cantidad <= 6, "no puede mover más de lo que hay");
  assert.ok(p[0].calculo.cede.leQueda >= 0, "no puede dejar al que cede en negativo");
});

test("un producto no puede estar a la vez en mover y en cortar", () => {
  // Criterio 12 del spec. Sale por construcción —la escalera se detiene en el
  // primer escalón que puede probar— pero es la clase de invariante que se
  // rompe sola el día que alguien agrega un escalón, así que se fija acá.
  const p = escalonar(datos({
    velocidad: [
      { sku: "A", talle: "M", producto: "REMERA A", local: "Palermo", dia: 0.6 },
      { sku: "A", talle: "M", producto: "REMERA A", local: "Dot", dia: 0.02 },
      { sku: "B", talle: "L", producto: "REMERA B", local: "Palermo", dia: 0.6 },
    ],
    stock: [{ sku: "A", talle: "M", local: "Dot", cantidad: 30 }],   // A sí, B no
    central: [],
  }));
  const porProblema = new Map();
  for (const x of p) {
    assert.ok(!porProblema.has(x.clave), `dos propuestas para ${x.clave}`);
    porProblema.set(x.clave, x.accion.tipo);
  }
  const deA = p.filter(x => x.accion.sku === "A");
  assert.equal(deA.length, 1, "A tiene un solo destino");
  assert.equal(deA[0].accion.tipo, "mover", "A lo tiene Dot parado");
  assert.equal(p.find(x => x.accion.sku === "B").accion.tipo, "cortar", "B no está en ningún lado");
});

test("los canales online no aparecen nunca, ni si se cuelan en la velocidad", () => {
  const p = escalonar(datos({
    velocidad: [
      { sku: "T", talle: "XL", producto: "REMERA T", local: "Tiendanube", dia: 2.5 },
      { sku: "T", talle: "XL", producto: "REMERA T", local: "MercadoLibre", dia: 1.1 },
    ],
  }));
  assert.deepEqual(p, [], "Tiendanube y MELI no tienen stock: todo agotamiento ahí es falso");
});

const { duracionPorFamilia } = require("../lib/agentes/produccion/escalera");

const vida = (producto, dias, maxQ = 10) => ({
  producto, talle: "M", fInicio: "2026-09-01",
  fFin: new Date(Date.parse("2026-09-01") + dias * 86400000).toISOString().slice(0, 10),
  maxQ,
});

test("la duración es la mediana de los ciclos de la familia, no el promedio", () => {
  // Con un outlier gigante el promedio se va a 100 y la mediana se queda en 50.
  const d = duracionPorFamilia([
    vida("REMERA A", 48), vida("REMERA B", 50), vida("REMERA C", 52),
    vida("REMERA D", 54), vida("REMERA E", 300),
  ]);
  assert.equal(d.REMERA, 52);
});

test("una familia con pocos casos no inventa un número propio", () => {
  const d = duracionPorFamilia([vida("CAMPERA A", 39), vida("CAMPERA B", 44)]);
  assert.equal(d.CAMPERA, undefined, "2 casos no alcanzan");
  assert.ok(d._default > 0, "pero siempre hay un default");
});

test("el default es la mediana de todo lo medible, no una constante escrita a mano", () => {
  const d = duracionPorFamilia([
    vida("REMERA A", 10), vida("REMERA B", 20), vida("REMERA C", 30),
    vida("BUZO A", 40), vida("BUZO B", 50),
  ]);
  assert.equal(d._default, 30);
});

test("los ciclos de muy pocas unidades no cuentan: una sola venta no mide nada", () => {
  const d = duracionPorFamilia([
    ...Array.from({ length: 6 }, (_, i) => vida("REMERA X" + i, 50, 10)),
    ...Array.from({ length: 6 }, (_, i) => vida("REMERA Y" + i, 2, 1)),   // 1 unidad
  ]);
  assert.equal(d.REMERA, 50, "los ciclos de 1 unidad no deberían arrastrar la mediana");
});

test("sin ninguna medición devuelve solo el fallback y lo dice", () => {
  const d = duracionPorFamilia([]);
  assert.deepEqual(Object.keys(d), ["_default"]);
  assert.equal(d._default, 50);
});
