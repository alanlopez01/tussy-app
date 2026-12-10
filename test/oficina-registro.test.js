// Los 22 escritorios son dato, no código: la pantalla 3D del proyecto 2 los va a
// consumir tal cual. Lo que se prueba acá es que el dato esté sano, porque un id
// repetido hace que un agente escriba las propuestas de otro.
const test = require("node:test");
const assert = require("node:assert/strict");
const { AGENTES, agentePorId } = require("../lib/agentes/registro");

test("son 22 escritorios, uno por sub-área", () => {
  assert.equal(AGENTES.length, 22);
});

test("los ids son únicos", () => {
  const ids = AGENTES.map(a => a.id);
  assert.equal(new Set(ids).size, 22);
});

test("el id es area.sub-area en minúsculas y con guiones", () => {
  for (const a of AGENTES) {
    assert.match(a.id, /^[a-z-]+\.[a-z-]+$/, `id raro: ${a.id}`);
  }
});

test("hoy hay un solo escritorio ocupado y es Qué falta", () => {
  const activos = AGENTES.filter(a => a.estado === "activo");
  assert.deepEqual(activos.map(a => a.id), ["produccion.que-falta"]);
  assert.equal(AGENTES.filter(a => a.estado === "vacante").length, 21);
});

test("las seis áreas del negocio están todas", () => {
  const areas = [...new Set(AGENTES.map(a => a.area))].sort();
  assert.deepEqual(areas,
    ["Administración", "Comercial", "Data-Analytic", "Producción", "Producto", "Sistemas"]);
});

test("agentePorId encuentra y no inventa", () => {
  assert.equal(agentePorId("produccion.que-falta").nombre, "Qué falta");
  assert.equal(agentePorId("no.existe"), undefined);
});
