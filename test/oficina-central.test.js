// El stock de central vive en el Tussy ERP (public.inventory + public.locations),
// que es OTRA base que tussy-produccion. Alan confirmó que central reparte toda
// la mercadería, pero el 2026-12-07 se verificó que NO tiene una fila en
// public.locations con stock detrás: reparte sin inventario registrado. Por eso
// CENTRAL_ERP_CODE queda sin setear a propósito, y el code NO se
// adivina por exclusión: sumar el inventario de una ubicación equivocada es
// exactamente la falla silenciosa que todo este diseño evita. Sin la var, el
// agente trata a central como "sin dato" y la propuesta nace en el escalón 1
// con la pregunta puesta, que es el camino que ya está probado.
const test = require("node:test");
const assert = require("node:assert/strict");
const { stockCentral, localesERP } = require("../lib/erp-central");

test("sin TUSSY_ERP_DATABASE_URL se retira sin romper", async () => {
  const r = await stockCentral({ CENTRAL_ERP_CODE: "central" });
  assert.equal(r.ok, false);
  assert.equal(r.filas, null, "null es 'sin dato', que no es lo mismo que 'no hay'");
  assert.match(r.error, /TUSSY_ERP_DATABASE_URL/);
});

test("sin CENTRAL_ERP_CODE no adivina una ubicación: se retira avisando", async () => {
  const r = await stockCentral({ TUSSY_ERP_DATABASE_URL: "postgresql://u:p@h/d" });
  assert.equal(r.ok, false);
  assert.equal(r.filas, null);
  // El mensaje dice el hecho, no la variable que falta: verificado el
  // 2026-12-07, central no está en public.locations y la variable queda sin
  // setear a propósito. "Falta configurar algo" mandaría a buscar un valor que
  // no existe.
  assert.match(r.error, /central no tiene stock registrado/);
});

test("filas en null y no en [] : el escalón 1 distingue 'no sé' de 'no hay'", async () => {
  // [] significaría "central no tiene nada" y mandaría la propuesta directo a
  // cortar. null significa "no se pudo mirar" y deja que lo conteste una persona.
  const r = await stockCentral({});
  assert.notDeepEqual(r.filas, []);
  assert.equal(r.filas, null);
});

test("localesERP también se retira sin la cadena de conexión", async () => {
  const r = await localesERP({});
  assert.equal(r.ok, false);
  assert.deepEqual(r.filas, []);
  assert.match(r.error, /TUSSY_ERP_DATABASE_URL/);
});
