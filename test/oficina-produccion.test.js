// Lo que se prueba sin base: que el cliente se retire solo cuando no hay env var,
// y que una contraseña con caracteres que rompen la URL no tumbe la conexión.
// Es el mismo caso que ya pasó con el ERP (lib/erp.js): un '#' en la contraseña
// abre el fragmento de la URL y pg contesta un "Invalid URL" que no dice nada.
const test = require("node:test");
const assert = require("node:assert/strict");
const { cadenaConexionProduccion, prendasEnTaller, familiasConMolde } = require("../lib/produccion");

test("una cadena válida pasa intacta", () => {
  const c = "postgresql://u:simple@host:5432/db";
  assert.equal(cadenaConexionProduccion(c), c);
});

test("una contraseña con # se escapa sin tocar el resto", () => {
  const out = cadenaConexionProduccion("postgresql://user:pa#ss@host:5432/db");
  assert.equal(out, "postgresql://user:pa%23ss@host:5432/db");
  assert.doesNotThrow(() => new URL(out));
});

test("sin PRODUCCION_DATABASE_URL se retira sin romper", async () => {
  const r = await prendasEnTaller({});
  assert.equal(r.ok, false);
  assert.deepEqual(r.filas, []);
  assert.match(r.error, /PRODUCCION_DATABASE_URL/);
});

test("las familias sin env var vienen vacías y lo dicen, no mienten con una lista", async () => {
  const r = await familiasConMolde({});
  assert.equal(r.ok, false);
  assert.deepEqual(r.familias, []);
  assert.match(r.error, /PRODUCCION_DATABASE_URL/);
});

// Las dos bases nombran las familias distinto y hay que normalizarlas de forma
// DISTINTA, no con la misma función:
//   · el ERP guarda el producto comercial completo y la familia es la primera
//     palabra:            "PANTALON CARGO"  → PANTALON
//   · tussy-produccion guarda la familia entera en tipos_prenda.nombre, a veces
//     con tilde y a veces en dos palabras:  "Pantalón" → PANTALON
//                                           "Crop top" → CROPTOP
// Con una sola función de primera-palabra, "Pantalón" da PANTALÓN y "Crop top"
// da CROP: dos de las diez familias no cruzan, y el efecto es que los
// pantalones y los croptops quedan marcados como "no se producen" y no generan
// nunca una orden de corte. Falla en silencio, que es la peor.
const { familiaDeProducto, familiaDeTipo } = require("../lib/produccion");

test("la familia de un producto del ERP es su primera palabra, sin tildes", () => {
  assert.equal(familiaDeProducto("REMERA LIBERTY"), "REMERA");
  assert.equal(familiaDeProducto("PANTALÓN CARGO"), "PANTALON");
  assert.equal(familiaDeProducto("  buzo oversize  "), "BUZO");
  assert.equal(familiaDeProducto(""), "");
  assert.equal(familiaDeProducto(null), "");
});

test("la familia de un tipo_prenda es el nombre entero, sin tildes ni espacios", () => {
  assert.equal(familiaDeTipo("Pantalón"), "PANTALON");
  assert.equal(familiaDeTipo("Crop top"), "CROPTOP");
  assert.equal(familiaDeTipo("Remera"), "REMERA");
  assert.equal(familiaDeTipo("Musculosa"), "MUSCULOSA");
});

test("las diez familias de tussy-produccion cruzan con las del ERP", () => {
  // Izquierda: tipos_prenda.nombre tal como está en la base (2026-12-07).
  // Derecha: la primera palabra de los productos del ERP, tal como aparece en ventas.
  const tipos = ["Bermuda", "Buzo", "Camisa", "Campera", "Crop top", "Jean",
                 "Musculosa", "Pantalón", "Polo", "Remera", "Short"];
  const delERP = ["BERMUDA", "BUZO", "CAMISA", "CAMPERA", "CROPTOP", "JEAN",
                  "MUSCULOSA", "PANTALON", "POLO", "REMERA", "SHORT"];
  assert.deepEqual(tipos.map(familiaDeTipo), delERP);
});

test("normalizar algo ya normalizado no lo cambia", () => {
  for (const f of ["REMERA", "PANTALON", "CROPTOP"]) {
    assert.equal(familiaDeProducto(f), f);
    assert.equal(familiaDeTipo(f), f);
  }
});
