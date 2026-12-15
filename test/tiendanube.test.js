// La lista de IPs permitidas de Tiendanube: desde el 20-dic-2026 toda app del
// Portal de Socios tiene que tener la lista cargada y el bloqueo ACTIVADO, y con
// el bloqueo activado toda llamada desde una IP fuera de la lista se rechaza con
// 403 Forbidden. Nuestras functions corren en Vercel y no tienen IP de salida
// fija, así que lo único registrable es la red (ASN) del proveedor. Para saber si
// esa entrada cubre de verdad a todos los servidores hay que mirar el encabezado
// de cada respuesta: el panel "IPs recientes fuera de la lista" del Portal de
// Socios sólo tiene en cuenta las entradas de IP y no sirve para verificar una
// entrada de red.
//
// La trampa que fija el primer test: una app con la lista VACÍA no se evalúa y
// sus respuestas no traen ninguno de los dos encabezados. La ausencia del
// encabezado no significa "todo bien", significa "no hay nada cargado".
const test = require("node:test");
const assert = require("node:assert/strict");
const { revisarAllowlist } = require("../lib/tiendanube");

const respuesta = headers => ({ headers: new Headers(headers) });

test("sin encabezado no avisa: la lista está vacía y la app no se evalúa", () => {
  const avisos = [];
  const r = revisarAllowlist(respuesta({}), "stock", m => avisos.push(m));
  assert.equal(r.decision, null);
  assert.equal(r.avisado, false);
  assert.deepEqual(avisos, []);
});

test("allowed no avisa", () => {
  const avisos = [];
  const r = revisarAllowlist(respuesta({ "x-ip-allowlist": "allowed" }), "stock", m => avisos.push(m));
  assert.equal(r.decision, "allowed");
  assert.equal(r.avisado, false);
  assert.deepEqual(avisos, []);
});

test("would-block avisa y devuelve la IP de salida real del servidor", () => {
  const avisos = [];
  const r = revisarAllowlist(respuesta({
    "x-ip-allowlist": "would-block",
    "x-ip-allowlist-client-ip": "203.0.113.45",
  }), "ingesta de pedidos", m => avisos.push(m));
  assert.equal(r.decision, "would-block");
  assert.equal(r.ip, "203.0.113.45");
  assert.equal(r.avisado, true);
  assert.equal(avisos.length, 1);
  assert.match(avisos[0], /would-block/);
  assert.match(avisos[0], /203\.0\.113\.45/);
  assert.match(avisos[0], /ingesta de pedidos/);
});

test("blocked avisa aunque Tiendanube no haya podido verificar la IP", () => {
  const avisos = [];
  const r = revisarAllowlist(respuesta({ "x-ip-allowlist": "blocked" }), "stock", m => avisos.push(m));
  assert.equal(r.decision, "blocked");
  assert.equal(r.ip, null);
  assert.equal(r.avisado, true);
  assert.match(avisos[0], /no verificable/);
});

test("una respuesta sin headers no rompe la llamada", () => {
  assert.doesNotThrow(() => revisarAllowlist(undefined, "stock", () => {}));
  assert.doesNotThrow(() => revisarAllowlist({}, "stock", () => {}));
  assert.equal(revisarAllowlist({}, "stock", () => {}).avisado, false);
});
