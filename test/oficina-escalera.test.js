// La escalera: un producto que se vende y no está en el local, y la respuesta
// según dónde esté la prenda. Todo acá es puro, así que estos tests son la red
// de seguridad real del bot — lo que no esté probado acá no está probado.
const test = require("node:test");
const assert = require("node:assert/strict");
const { escalonar, LOCALES } = require("../lib/agentes/produccion/escalera");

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
  // Sin stock en ningún local el problema es de la red, así que la clave no
  // lleva local. La de un problema de un local sí: ver el test de mover.
  assert.equal(escalonar(d)[0].clave, "falta:50200:2");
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

// ── Red vs local ────────────────────────────────────────────────────────────
// Mover es una pregunta de local: a Palermo le falta, Córdoba lo tiene parado.
// Cortar es una pregunta de RED: si no queda ni una unidad en ningún local, lo
// que importa es lo que consume la red entera, no la porción de un local.
//
// Verificado contra la base el 2026-12-07: con la velocidad por local,
// REMERA LIBERTY talle 2 —el primer candidato a corte del spec, 0,75/día en la
// red y cero unidades en los cinco locales— NO generaba propuesta, porque
// ningún local por separado llegaba al piso de 0,25. Y a los que sí pasaban se
// les proponía cortar 15 cuando la red consume 37. Las dos fallas son del tipo
// que no avisa.
test("un producto agotado en toda la red se juzga por la velocidad de la red, no de un local", () => {
  const p = escalonar(datos({
    velocidad: [
      // ninguno llega al piso de 0,25 por separado; juntos son 0,72
      { sku: "50200", talle: "2", producto: "REMERA LIBERTY", local: "Palermo", dia: 0.24 },
      { sku: "50200", talle: "2", producto: "REMERA LIBERTY", local: "Dot", dia: 0.24 },
      { sku: "50200", talle: "2", producto: "REMERA LIBERTY", local: "Abasto", dia: 0.24 },
    ],
    stock: [],
  }));
  assert.equal(p.length, 1, "una sola propuesta para la red, no una por local");
  assert.equal(p[0].calculo.velocidadDia.toFixed(2), "0.72");
  assert.equal(p[0].calculo.corte.cantidad, 39, "0,72/día × 54 días");
});

test("la propuesta de red no lleva local en la clave: el problema es de la red", () => {
  const p = escalonar(datos({
    velocidad: [
      { sku: "50200", talle: "2", producto: "REMERA LIBERTY", local: "Palermo", dia: 0.4 },
      { sku: "50200", talle: "2", producto: "REMERA LIBERTY", local: "Dot", dia: 0.4 },
    ],
    stock: [],
  }));
  assert.equal(p.length, 1);
  assert.equal(p[0].clave, "falta:50200:2");
  assert.deepEqual(p[0].calculo.localesQueVenden.sort(), ["Dot", "Palermo"]);
});

test("mover sigue siendo por local, con la clave que lleva el local", () => {
  const p = escalonar(datos({
    velocidad: [{ sku: "11167", talle: "L", producto: "REMERA ROOT", local: "Palermo", dia: 0.32 }],
    stock: [
      { sku: "11167", talle: "L", local: "Córdoba", cantidad: 6 },
      { sku: "11167", talle: "L", local: "Palermo", cantidad: 1 },
    ],
  }));
  assert.equal(p[0].escalon, 0);
  assert.equal(p[0].clave, "falta:11167:L:Palermo");
});

test("la velocidad de la red suma solo los cinco locales, nunca los canales online", () => {
  const p = escalonar(datos({
    velocidad: [
      { sku: "T", talle: "XL", producto: "REMERA T", local: "Palermo", dia: 0.3 },
      { sku: "T", talle: "XL", producto: "REMERA T", local: "Tiendanube", dia: 9.0 },
    ],
    stock: [],
  }));
  assert.equal(p.length, 1);
  assert.equal(p[0].calculo.velocidadDia, 0.3, "los 9/día de Tiendanube no entran");
});

test("si la red tiene stock pero solo en locales que no lo ceden, se pide a central por local", () => {
  const p = escalonar(datos({
    velocidad: [{ sku: "Z", talle: "M", producto: "REMERA Z", local: "Palermo", dia: 0.6 }],
    // Córdoba tiene 3: menos del mínimo para ceder, así que no hay cedente
    stock: [{ sku: "Z", talle: "M", local: "Córdoba", cantidad: 3 }],
  }));
  assert.equal(p.length, 1);
  assert.equal(p[0].escalon, 1);
  assert.equal(p[0].clave, "falta:Z:M:Palermo");
  assert.equal(p[0].calculo.enRed, 3);
});

// ── No se ordena trabajo sobre un dato que no se pudo leer ─────────────────
// Los escalones 2 y 4 ORDENAN trabajo: estampar y cortar. "No pude mirar el
// taller" no es "el taller está vacío", y "no sé si esta familia se produce" no
// es "se produce". Verificado el 2026-12-07 contra la base: sin
// PRODUCCION_DATABASE_URL el agente no puede leer ni el taller ni las familias,
// y pasaba [] por los dos — con central en cero eso manda a cortar prendas que
// pueden estar cortadas, o que no se producen porque se compran.
//
// (El crudo es otra cosa y sigue cayendo a cortar: no es un dato que falle, es
// un dato que todavía no existe. El escalón 2 arranca en enero.)

test("si no se pudo mirar el taller no se ordena cortar: lo revisa una persona", () => {
  const p = escalonar(datos({
    velocidad: [{ sku: "50200", talle: "2", producto: "REMERA LIBERTY", local: "Dot", dia: 0.6 }],
    central: [],        // central se pudo mirar y no tiene
    taller: null,       // el taller NO se pudo mirar
  }));
  assert.equal(p.length, 1);
  assert.notEqual(p[0].accion.tipo, "cortar");
  assert.equal(p[0].escalon, 3);
  assert.equal(p[0].dirigidaA, "produccion");
  assert.match(p[0].razonamiento, /no se pudo (mirar|leer) el taller/i);
  // El corte ya está calculado y viaja: cuando alguien confirme, no se recalcula.
  assert.equal(p[0].calculo.corte.cantidad, 32);   // 0.6 × 54
});

test("si no se sabe si la familia se produce, tampoco se ordena cortar", () => {
  const p = escalonar(datos({
    velocidad: [{ sku: "900", talle: "U", producto: "GORRA TRUCKER", local: "Dot", dia: 0.9 }],
    central: [], taller: [], familiasConMolde: null,
  }));
  assert.equal(p.length, 1);
  assert.notEqual(p[0].accion.tipo, "cortar");
  assert.equal(p[0].calculo.seProduce, null);
  assert.match(p[0].razonamiento, /no se (pudo|sabe)/i);
});

test("con los datos completos sí se ordena cortar", () => {
  const p = escalonar(datos({
    velocidad: [{ sku: "50200", talle: "2", producto: "REMERA LIBERTY", local: "Dot", dia: 0.6 }],
    central: [], taller: [], familiasConMolde: ["REMERA"],
  }));
  assert.equal(p[0].accion.tipo, "cortar");
  assert.equal(p[0].escalon, 4);
});

// El piso es un umbral del negocio, no una identidad de punto flotante. Siete
// unidades en 28 días son 0,25/día vendan los locales 3+2+2 o 2+2+3, pero la
// suma de flotantes del primer reparto da 0.24999999999999997 y el producto se
// caía sin que nada lo dijera. Verificado el 2026-12-07: REMERA 0000001 talle S
// —7 unidades, cero stock en los cinco locales— aparecía y desaparecía de la
// bandeja entre corridas según cómo quedaran repartidas las ventas.
test("un producto justo en el piso entra, reparta como reparta entre locales", () => {
  const vende = (local, u) => ({ sku: "0000001", talle: "S", producto: "REMERA ALFA", local, dia: u / 28 });
  const repartos = [
    [["Córdoba", 3], ["Dot", 2], ["Palermo", 2]],
    [["Dot", 2], ["Palermo", 2], ["Córdoba", 3]],
    [["Palermo", 7]],
  ];
  for (const r of repartos) {
    const p = escalonar(datos({ velocidad: r.map(([l, u]) => vende(l, u)) }));
    assert.equal(p.length, 1, `el reparto ${JSON.stringify(r.map(x => x[1]))} tiene que proponer`);
    assert.equal(p[0].calculo.velocidadDia, 0.25);
  }
});

test("justo por debajo del piso sigue sin entrar", () => {
  // 6 unidades en 28 días son 0,214/día: eso no es redondeo, es menos.
  const p = escalonar(datos({
    velocidad: [{ sku: "0000001", talle: "S", producto: "REMERA ALFA", local: "Dot", dia: 6 / 28 }],
  }));
  assert.deepEqual(p, []);
});

// ── Lo que la revisión encontró: el bot afirmando con voz de hecho ────────
// Las cinco son de la misma forma. Un dato que no se pudo leer, o que no se
// pudo cruzar, se convertía en un cero y el cero se publicaba como "no hay".

test("si falta un local en la foto, no se afirma que no queda en ningún local", () => {
  // La ingesta escribe local por local: si la fuente de Palermo falla, los otros
  // cuatro igual escriben con la fecha de hoy. max(fecha) da hoy, diasDeAtraso
  // da 0, y las 3.428 unidades de Palermo se leen como cero.
  const p = escalonar(datos({
    velocidad: [{ sku: "50200", talle: "2", producto: "REMERA LIBERTY", local: "Dot", dia: 0.5 }],
    stock: [], central: [], taller: [],
    localesFoto: ["Abasto", "Dot", "La Plata", "Córdoba"],   // falta Palermo
  }));
  assert.deepEqual(p, [], "sin la foto completa no se puede afirmar que no queda nada");
});

test("con la foto completa la propuesta de red sale igual", () => {
  const p = escalonar(datos({
    velocidad: [{ sku: "50200", talle: "2", producto: "REMERA LIBERTY", local: "Dot", dia: 0.5 }],
    stock: [], central: [], taller: [],
    localesFoto: LOCALES,
  }));
  assert.equal(p.length, 1);
});

test("un talle que el taller no conoce no se informa como taller vacío", () => {
  // tussy-produccion solo maneja XS a XXL; el ERP usa además 1, 2, 3, 4 y 36 a 46.
  // Buscar "REMERA|2" no encuentra nada y eso NO es que no haya remeras cortadas.
  const p = escalonar(datos({
    velocidad: [{ sku: "50200", talle: "2", producto: "REMERA LIBERTY", local: "Dot", dia: 0.6 }],
    stock: [], central: [],
    taller: [{ familia: "REMERA", talle: "M", cantidad: 340 }, { familia: "REMERA", talle: "L", cantidad: 280 }],
  }));
  assert.notEqual(p[0].accion.tipo, "cortar");
  assert.equal(p[0].escalon, 3);
  assert.match(p[0].razonamiento, /620/, "informa el total de la familia, que sí se puede cruzar");
});

test("un talle que el taller sí conoce y está en cero sí manda a cortar", () => {
  const p = escalonar(datos({
    velocidad: [{ sku: "1", talle: "M", producto: "REMERA LIBERTY", local: "Dot", dia: 0.6 }],
    stock: [], central: [],
    taller: [{ familia: "REMERA", talle: "M", cantidad: 0 }, { familia: "REMERA", talle: "L", cantidad: 280 }],
  }));
  assert.equal(p[0].accion.tipo, "cortar");
});

test("unidades del mismo sku sin talle registrado impiden afirmar que no queda", () => {
  const p = escalonar(datos({
    velocidad: [{ sku: "50200", talle: "2", producto: "REMERA LIBERTY", local: "Dot", dia: 0.6 }],
    stock: [{ sku: "50200", talle: null, local: "Palermo", cantidad: 9 }],
    central: [], taller: [{ familia: "REMERA", talle: "2", cantidad: 0 }],
  }));
  assert.notEqual(p[0].accion.tipo, "cortar");
  assert.match(p[0].razonamiento, /9 unidades.*sin talle/i);
});

test("un local parado no se promete dos veces", () => {
  // Córdoba tiene 10 y no las vende. Palermo y Dot las necesitan: la suma de las
  // dos movidas no puede pasar de 10.
  const p = escalonar(datos({
    velocidad: [
      { sku: "X", talle: "M", producto: "REMERA X", local: "Palermo", dia: 0.5 },
      { sku: "X", talle: "M", producto: "REMERA X", local: "Dot", dia: 0.5 },
    ],
    stock: [{ sku: "X", talle: "M", local: "Córdoba", cantidad: 10 }],
  }));
  const movidas = p.filter(x => x.accion.tipo === "mover");
  const total = movidas.reduce((a, m) => a + m.accion.cantidad, 0);
  assert.ok(total <= 10, `prometió ${total} de las 10 que hay en Córdoba`);
});

test("un producto renombrado en la ventana no se parte en dos propuestas", () => {
  // ventas agrupa por producto_norm: si el producto cambió de nombre en los 28
  // días, el mismo sku+talle en el mismo local devuelve dos filas. Partían la
  // velocidad al medio y generaban dos propuestas con la MISMA clave.
  const p = escalonar(datos({
    velocidad: [
      { sku: "Y", talle: "L", producto: "REMERA LIBERTY", local: "Dot", dia: 0.2 },
      { sku: "Y", talle: "L", producto: "REMERA LIBERTY BLANCA", local: "Dot", dia: 0.2 },
    ],
    stock: [{ sku: "Y", talle: "L", local: "Dot", cantidad: 1 }],
    central: [], taller: [{ familia: "REMERA", talle: "L", cantidad: 0 }],
  }));
  assert.equal(p.length, 1, "una sola propuesta, no dos con la misma clave");
  assert.equal(p[0].calculo.velocidadDia, 0.4, "la velocidad es la suma, no la mitad");
});

test("una orden de cortar dice que no hay dato de tela en vez de callarlo", () => {
  // El spec: "Si no hay dato de tela, la propuesta lo dice en vez de callarlo".
  // Sin el puente producto↔molde no se puede saber de qué tela es este modelo,
  // así que se firma un corte sin saber si hay con qué hacerlo. Que se vea.
  const p = escalonar(datos({
    velocidad: [{ sku: "1", talle: "M", producto: "REMERA LIBERTY", local: "Dot", dia: 0.6 }],
    stock: [], central: [], taller: [{ familia: "REMERA", talle: "M", cantidad: 0 }],
  }));
  assert.equal(p[0].accion.tipo, "cortar");
  assert.match(p[0].razonamiento, /tela/i);
  assert.equal(p[0].calculo.tela.cantidad, null);
});
