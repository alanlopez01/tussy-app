# La oficina virtual — Proyecto 1: el motor y el primer empleado

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Un agente que todas las mañanas detecta qué producto se agotó y se seguía vendiendo, y deja una propuesta para aprobar o descartar, con el cálculo a la vista.

**Architecture:** Tres capas separadas a propósito. Las **consultas** devuelven filas crudas de Postgres. La **escalera** es una función pura que convierte filas en propuestas — ahí vive toda la lógica y ahí están todos los tests, sin base de datos. El **motor** persiste, deduplica y resuelve. La pantalla y el cron son clientes del motor. Esta separación no es estética: los tests del repo son unitarios con `node --test` y sin base, así que la lógica tiene que ser pura para poder probarse.

**Tech Stack:** Node 22 CommonJS, `@neondatabase/serverless` (base propia), `pg` (bases externas de solo lectura), Vercel Functions, React 19 + react-router, `node --test`.

**Spec:** `docs/superpowers/specs/2026-12-07-oficina-motor-design.md` (aprobado 2026-12-07)

---

## Global Constraints

- **No se escribe en ninguna base que no sea la propia (Neon, `DATABASE_URL`).** `tussy-produccion` y el Tussy ERP son de solo lectura. Ningún camino de código hace INSERT, UPDATE, DELETE ni DDL contra ellas.
- **No se toca el webhook de ventas** (`api/tussy-erp/ventas.js`) ni las fuentes de stock (Dragonfish, Tiendanube, MercadoLibre).
- **Los números salen de SQL, nunca del modelo.** Velocidad, duración, cobertura y cantidades se calculan en consultas o en funciones puras sobre filas. El modelo, si se usa, solo reescribe prosa y recibe el `calculo` ya cerrado.
- **Solo los cinco locales físicos**: `Abasto`, `Dot`, `Palermo`, `La Plata`, `Córdoba`. Tiendanube y MercadoLibre existen en `ventas` pero no en `stock`; incluirlos da "quedan 0" falso para todo el catálogo online.
- **El `LEFT JOIN` contra `stock` es obligatorio.** Un producto agotado en los cinco locales no tiene fila en `stock`; con `JOIN` desaparece justo el caso que se busca.
- **Aprobar no ejecuta nada.** No existe ningún sistema donde apretar un botón corte una prenda o mueva mercadería. Aprobar firma una orden.
- **Toda la mercadería pasa por central.** Ningún local le manda a otro directo; las propuestas de mover se dirigen al encargado de central.
- **CommonJS**, comentarios y nombres en castellano, mismo tono que `lib/bancos.js` y `lib/kalyz.js`: el comentario explica *por qué*, no *qué*.
- **Env nueva:** `PRODUCCION_DATABASE_URL`. Si falta, el agente corre igual y lo dice; nunca rompe.
- **Nada de secretos en el código ni en los commits.**

## Review Focus

Cinco cosas que el spec da por sentadas, que ningún test de tarea toca solo, y que si fallan hacen que el bot informe mal en silencio — que es la única forma de falla que importa acá, porque nadie vuelve a abrir una bandeja que miente.

1. **La foto de `stock` del día puede faltar o estar vieja.** El cron de ingesta corre a las 3:05 y puede fallar; `max(fecha)` entonces devuelve ayer o anteayer y el bot informa el agotamiento de un día que no es hoy. Debe comparar la fecha de la foto contra hoy y decirlo en la propuesta, no asumir. → test en la Tarea 5.
2. **`talle` vacío o nulo.** En la última foto hay 103 filas con `talle` nulo. Dos productos distintos con talle vacío generan la misma `clave` y se pisan entre sí por el índice único. Las filas sin talle no deben generar propuesta. → test en la Tarea 3.
3. **Hay cantidades fraccionarias en `stock`** (Abasto informa 278.600,45 unidades). Una orden de corte por 12,4 remeras no existe. Toda cantidad de una propuesta es entera. → test en la Tarea 3.
4. **Resolver dos veces la misma propuesta.** Doble click en Aprobar, o el cron corriendo mientras alguien aprueba. La segunda resolución no debe cambiar nada ni crear una orden nueva. El candado es el `WHERE estado = 'pendiente'` del UPDATE, así que lo que hay que probar es Postgres y no un doble de `sql`: → **verificación contra la base** en la Tarea 6, paso 5, no test unitario.
5. **`tussy-produccion` caída o sin env var.** Los escalones 0 y 1 no dependen de ella y tienen que seguir saliendo; lo que falta se informa como "sin dato", nunca como "no hay". → test en las Tareas 2 y 5.

---

## File Structure

| Archivo | Responsabilidad |
|---|---|
| `scripts/db-schema-oficina.js` | **Crear.** DDL de `agentes` y `propuestas` + siembra de los 22 escritorios. Idempotente, como `db-schema-telas.js`. |
| `lib/agentes/registro.js` | **Crear.** Los 22 escritorios como dato puro, y el `require` del módulo de cada agente activo. |
| `lib/agentes/produccion/escalera.js` | **Crear.** **Puro.** Filas → propuestas. Toda la lógica de los cinco escalones, la cantidad, la duración y el lote. |
| `lib/agentes/produccion/que-falta.js` | **Crear.** El agente: corre las consultas y le pasa las filas a la escalera. SQL y nada más. |
| `lib/produccion.js` | **Crear.** Cliente de solo lectura de `tussy-produccion`. Espeja `lib/kalyz.js`. |
| `lib/oficina.js` | **Crear.** El motor: correr, deduplicar, caducar, resolver, verificar. |
| `api/oficina.js` | **Crear.** `planta`, `propuestas`, `calculo`, `resolver`, `correr`, `cron`. |
| `web/src/pages/Oficina.jsx` | **Crear.** La lista de escritorios y las propuestas pendientes. Fea a propósito. |
| `web/src/App.jsx` | **Modificar.** Una entrada en `NAV`, un ícono en `TRAZOS`, una `Route`. |
| `vercel.json` | **Modificar.** Un rewrite y un cron. |
| `test/oficina-escalera.test.js` | **Crear.** El grueso de los tests: la escalera. |
| `test/oficina-motor.test.js` | **Crear.** Dedup, caducar, resolver, lote. |
| `test/oficina-produccion.test.js` | **Crear.** El cliente se retira solo cuando falta la env var. |

---

## Tarea 0: Verificar si central tiene inventario en el ERP

No es código: es la pregunta que decide si el escalón 1 es una consulta o una pregunta a una persona, y se contesta antes de escribir el agente.

**Files:** ninguno.

- [ ] **Paso 1: Preguntarle a Alan y verificar contra el ERP**

`lib/stock.js:206` mapea los cinco locales a `public.locations.code` del Tussy ERP, y `lib/stock.js:239` lee su stock de `public.inventory`. La pregunta es si central existe ahí.

Con `TUSSY_ERP_DATABASE_URL` disponible (está en Vercel, no en el `.env` local), correr:

```sql
SELECT code, name FROM public.locations ORDER BY name;
SELECT loc.code, count(*) variantes, sum(i.quantity) unidades
  FROM public.inventory i JOIN public.locations loc ON loc.id = i.location_id
 GROUP BY 1 ORDER BY 3 DESC;
```

- [ ] **Paso 2: Anotar el resultado en el spec**

Dos caminos, y los dos están previstos:

- **Central es un `location` con inventario** → el escalón 1 es una consulta real. Se suma su `code` a una constante nueva en `lib/produccion.js` (no a `ERP_CODE_POR_LOCAL`, que alimenta la tabla `stock` de los locales de venta y no hay que tocarla) y la Tarea 5 agrega la consulta. El escalón 1 pasa a distinguir `enviar` de `cortar` sin preguntar.
- **Central no tiene inventario** → queda como está escrito: la propuesta se dirige a central con la pregunta puesta y la respuesta rutea.

Escribir cuál de los dos es en la sección 9, decisión A1 del spec, con la fecha. **El resto del plan no cambia en ninguno de los dos casos**; solo la Tarea 5 agrega o no una consulta.

---

## Tarea 1: El esquema y los 22 escritorios

**Files:**
- Crear: `lib/agentes/registro.js`
- Crear: `scripts/db-schema-oficina.js`
- Test: `test/oficina-registro.test.js`

**Interfaces:**
- Consume: nada.
- Produce: `AGENTES` (array de 22 `{ id, area, subArea, nombre, estado }`), `agentePorId(id)`, `modulosActivos()`.

- [ ] **Paso 1: Escribir el test que falla**

`test/oficina-registro.test.js`:

```js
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
```

- [ ] **Paso 2: Correr el test y ver que falla**

Run: `npm test`
Expected: FAIL — `Cannot find module '../lib/agentes/registro'`

- [ ] **Paso 3: Escribir `lib/agentes/registro.js`**

```js
// Los 22 escritorios de la oficina. Es una lista, no una jerarquía: el área es
// una columna. La pantalla 3D del proyecto 2 va a leer esto para saber dónde
// poner cada escritorio, así que el orden importa menos que la estabilidad de
// los ids: un id que cambia mueve un mueble y rompe propuestas viejas.
const AGENTES = [
  // Administración
  { id: "administracion.finanzas",        area: "Administración", subArea: "Finanzas",              nombre: "Finanzas" },
  { id: "administracion.rrhh",            area: "Administración", subArea: "RRHH",                  nombre: "RRHH" },
  { id: "administracion.contable",        area: "Administración", subArea: "Contable e impositivo", nombre: "Contable e impositivo" },
  { id: "administracion.rentabilidades",  area: "Administración", subArea: "Rentabilidades",        nombre: "Rentabilidades" },
  { id: "administracion.data-entry",      area: "Administración", subArea: "Data-Entry",            nombre: "Data-Entry" },
  // Comercial
  { id: "comercial.marketing",            area: "Comercial",      subArea: "Marketing",             nombre: "Marketing" },
  { id: "comercial.ventas",               area: "Comercial",      subArea: "Ventas",                nombre: "Ventas" },
  { id: "comercial.ecommerce",            area: "Comercial",      subArea: "e-commerce",            nombre: "e-commerce" },
  { id: "comercial.respuestas",           area: "Comercial",      subArea: "Respuestas de canales", nombre: "Respuestas de canales" },
  // Producto
  { id: "producto.pricing",               area: "Producto",       subArea: "Pricing",               nombre: "Pricing" },
  { id: "producto.imagenes",              area: "Producto",       subArea: "Imágenes",              nombre: "Imágenes" },
  { id: "producto.seo",                   area: "Producto",       subArea: "SEO",                   nombre: "SEO" },
  { id: "producto.costos",                area: "Producto",       subArea: "Costos",                nombre: "Costos" },
  // Data-Analytic
  { id: "data-analytic.analisis",         area: "Data-Analytic",  subArea: "Análisis",              nombre: "Análisis" },
  // Producción
  { id: "produccion.costos-productivos",  area: "Producción",     subArea: "Costos productivos",    nombre: "Costos productivos" },
  { id: "produccion.nuevos-productos",    area: "Producción",     subArea: "Nuevos productos",      nombre: "Nuevos productos" },
  { id: "produccion.tela",                area: "Producción",     subArea: "Tela en stock",         nombre: "Tela en stock" },
  { id: "produccion.que-falta",           area: "Producción",     subArea: "Qué falta",             nombre: "Qué falta", estado: "activo" },
  { id: "produccion.reposiciones",        area: "Producción",     subArea: "Reposiciones",          nombre: "Reposiciones" },
  // Sistemas
  { id: "sistemas.seguridad",             area: "Sistemas",       subArea: "Seguridad",             nombre: "Seguridad" },
  { id: "sistemas.optimizacion",          area: "Sistemas",       subArea: "Optimización",          nombre: "Optimización" },
  { id: "sistemas.herramientas",          area: "Sistemas",       subArea: "Nuevas herramientas",   nombre: "Nuevas herramientas" },
].map(a => ({ estado: "vacante", ...a }));

const porId = new Map(AGENTES.map(a => [a.id, a]));
const agentePorId = id => porId.get(id);

// El módulo de cada agente ocupado. Se carga con require y no con un import
// dinámico porque el resto del repo es CommonJS y Vercel lo empaqueta mejor.
const MODULOS = {
  "produccion.que-falta": () => require("./produccion/que-falta"),
};

function modulosActivos() {
  return AGENTES.filter(a => a.estado === "activo" && MODULOS[a.id])
                .map(a => MODULOS[a.id]());
}

module.exports = { AGENTES, agentePorId, modulosActivos };
```

- [ ] **Paso 4: Correr el test y ver que pasa**

Run: `npm test`
Expected: PASS, 6 tests.

- [ ] **Paso 5: Escribir el script de esquema**

`scripts/db-schema-oficina.js`:

```js
// Las dos tablas de la oficina virtual. Idempotente: se puede correr de nuevo
// sin perder propuestas, y resembrar los escritorios no borra su estado.
// Uso: node scripts/db-schema-oficina.js
const fs = require("fs");
for (const line of fs.readFileSync(".env.development.local", "utf8").split("\n")) {
  const m = line.match(/^([A-Z_]+)="?([^"]*)"?$/);
  if (m && !process.env[m[1]]) process.env[m[1]] = m[2];
}
const { neon } = require("@neondatabase/serverless");
const { AGENTES } = require("../lib/agentes/registro");
const sql = neon(process.env.DATABASE_URL);

async function main() {
  await sql`CREATE TABLE IF NOT EXISTS agentes (
    id             text PRIMARY KEY,
    area           text NOT NULL,
    sub_area       text NOT NULL,
    nombre         text NOT NULL,
    estado         text NOT NULL DEFAULT 'vacante',
    config         jsonb NOT NULL DEFAULT '{}'::jsonb,
    aprueba        text[] NOT NULL DEFAULT '{alan}',
    ultima_corrida timestamptz,
    ultimo_error   text,
    duracion_ms    integer,
    actualizado_en timestamptz NOT NULL DEFAULT now()
  )`;

  // clave es la identidad estable del problema, no de la propuesta: dos corridas
  // que ven el mismo agotamiento tienen que producir la misma clave. El índice
  // parcial es el que garantiza que correr el bot dos veces no duplique; el
  // invariante real es "una sola propuesta pendiente por problema".
  await sql`CREATE TABLE IF NOT EXISTS propuestas (
    id            bigserial PRIMARY KEY,
    agente        text NOT NULL REFERENCES agentes(id),
    clave         text NOT NULL,
    titulo        text NOT NULL,
    razonamiento  text NOT NULL,
    accion        jsonb NOT NULL,
    calculo       jsonb NOT NULL,
    estado        text NOT NULL DEFAULT 'pendiente',
    escalon       integer,
    dirigida_a    text,
    creada_en     timestamptz NOT NULL DEFAULT now(),
    resuelta_en   timestamptz,
    resuelta_por  text,
    nota          text
  )`;
  await sql`CREATE UNIQUE INDEX IF NOT EXISTS propuestas_una_pendiente
            ON propuestas (agente, clave) WHERE estado = 'pendiente'`;
  await sql`CREATE INDEX IF NOT EXISTS propuestas_agente_estado
            ON propuestas (agente, estado, creada_en DESC)`;

  // Resembrar no pisa lo que una persona cambió: estado, config y aprueba se
  // dejan como están. Solo se actualizan los nombres.
  for (const a of AGENTES) {
    await sql`INSERT INTO agentes (id, area, sub_area, nombre, estado)
              VALUES (${a.id}, ${a.area}, ${a.subArea}, ${a.nombre}, ${a.estado})
              ON CONFLICT (id) DO UPDATE SET
                area = EXCLUDED.area, sub_area = EXCLUDED.sub_area,
                nombre = EXCLUDED.nombre, actualizado_en = now()`;
  }

  const [n] = await sql`SELECT count(*)::int n FROM agentes`;
  const [p] = await sql`SELECT count(*)::int n FROM propuestas WHERE estado = 'pendiente'`;
  console.log(`oficina lista: ${n.n} escritorios, ${p.n} propuestas pendientes.`);
}

main().catch(e => { console.error(e.message); process.exit(1); });
```

- [ ] **Paso 6: Correrlo dos veces y verificar que es idempotente**

Run: `node scripts/db-schema-oficina.js && node scripts/db-schema-oficina.js`
Expected: las dos veces `oficina lista: 22 escritorios, 0 propuestas pendientes.`, sin error.

- [ ] **Paso 7: Commit**

```bash
git add lib/agentes/registro.js scripts/db-schema-oficina.js test/oficina-registro.test.js
git commit -m "Oficina: las dos tablas y los 22 escritorios"
```

---

## Tarea 2: El cliente de solo lectura de `tussy-produccion`

**Files:**
- Crear: `lib/produccion.js`
- Test: `test/oficina-produccion.test.js`

**Interfaces:**
- Consume: nada.
- Produce:
  - `cadenaConexionProduccion(cadena) -> string`
  - `async prendasEnTaller(env?) -> { ok, filas: [{ familia, talle, cantidad }], error }`
  - `async prendasEnCrudo(env?) -> { ok, filas: [{ familia, talle, cantidad }], error }`
  - `async familiasConMolde(env?) -> { ok, familias: string[], error }`
  - `async cortesDesde(fecha, env?) -> { ok, filas: [{ corte, fecha, familia, cantidad }], error }`

- [ ] **Paso 1: Escribir el test que falla**

`test/oficina-produccion.test.js`:

```js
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
```

- [ ] **Paso 2: Correr el test y ver que falla**

Run: `npm test`
Expected: FAIL — `Cannot find module '../lib/produccion'`

- [ ] **Paso 3: Escribir `lib/produccion.js`**

```js
// Lectura de tussy-produccion (Supabase, proyecto propio). SOLO LECTURA.
//
// Dos cosas de esa base hay que entender antes de usar estos números:
//
// · prendas_stock es una vista sobre prendas_movimientos. La ubicación 'taller'
//   es dato limpio, porque un envío a un taller se registra siempre. La
//   ubicación 'disponible' NO es un stock de crudos: al 2026-12-07 hay 57.957
//   unidades ahí, pero las 630 recepciones vuelven todas con destino
//   'disponible', los movimientos 'finalizado' son cero y no hay ni un envío de
//   Estampado. O sea que entran al pool y nunca salen: ese número es el
//   acumulado de todo lo cortado, no lo que hay en el depósito. Por eso
//   prendasEnCrudo existe pero el agente la trata como "sin dato" hasta que se
//   registre la salida (enero).
//
// · Esta base piensa en MOLDES (BERMUDA BASIC, OXFORD SPANDEX) y el ERP en
//   PRODUCTOS COMERCIALES (REMERA LIBERTY). No hay nada que los una. Lo único
//   que cruza hoy es la familia, vía tipos_prenda, así que estas funciones
//   devuelven familia y no modelo. Cuando exista el puente producto↔molde la
//   precisión sube sin cambiar las firmas.
//
// Necesita PRODUCCION_DATABASE_URL: un usuario de SOLO LECTURA. Si no está,
// cada función se retira avisando y el agente corre igual con menos contexto.

function cadenaConexionProduccion(cadena) {
  try { new URL(cadena); return cadena; } catch { /* sigue abajo */ }
  const m = cadena.match(/^(postgresql?:\/\/)([^:@/]+):(.*)@([^@]+)$/);
  if (!m) return cadena;                       // que falle con su propio mensaje
  const [, esquema, usuario, pass, resto] = m;
  return `${esquema}${usuario}:${encodeURIComponent(pass)}@${resto}`;
}

// La familia del ERP es la primera palabra del producto en MAYÚSCULAS
// ("REMERA LIBERTY" → "REMERA"). tipos_prenda las escribe capitalizadas y en
// singular ("Remera"), así que se normaliza de los dos lados.
const familiaDe = s => String(s || "").trim().toUpperCase().split(/\s+/)[0] || "";

async function consultar(sqlTexto, params, env) {
  if (!env.PRODUCCION_DATABASE_URL) {
    return { ok: false, rows: [], error: "falta PRODUCCION_DATABASE_URL" };
  }
  const { Client } = require("pg");
  const client = new Client({
    connectionString: cadenaConexionProduccion(env.PRODUCCION_DATABASE_URL),
    ssl: { rejectUnauthorized: false },   // el pooler de Supabase presenta su propio certificado
    connectionTimeoutMillis: 15000,
    statement_timeout: 30000,
    query_timeout: 30000,
    application_name: "tussy-app/oficina",
  });
  try {
    await client.connect();
    const { rows } = await client.query(sqlTexto, params);
    return { ok: true, rows, error: null };
  } catch (e) {
    return { ok: false, rows: [], error: e.message };
  } finally {
    await client.end().catch(() => {});
  }
}

// Prendas cortadas que están hoy en un taller, por familia y talle. Dato limpio.
async function prendasEnTaller(env = process.env) {
  const r = await consultar(`
    SELECT upper(tp.nombre) familia, t.codigo talle, sum(ps.cantidad)::int cantidad
      FROM prendas_stock ps
      JOIN cortes_modelos cm ON cm.id = ps.corte_modelo_id
      JOIN modelos mo        ON mo.id = cm.modelo_id
      JOIN tipos_prenda tp   ON tp.id = mo.tipo_prenda_id
      JOIN talles t          ON t.id  = ps.talle_id
     WHERE ps.ubicacion_tipo = 'taller'
     GROUP BY 1, 2 HAVING sum(ps.cantidad) > 0`, [], env);
  return { ok: r.ok, filas: r.rows.map(f => ({ familia: familiaDe(f.familia), talle: f.talle, cantidad: Number(f.cantidad) })), error: r.error };
}

// Mismo shape, ubicación 'disponible'. Ver la advertencia del encabezado: hoy
// este número no sirve para decidir. Existe para que el día que se registre la
// salida el agente solo tenga que empezar a creerle.
async function prendasEnCrudo(env = process.env) {
  const r = await consultar(`
    SELECT upper(tp.nombre) familia, t.codigo talle, sum(ps.cantidad)::int cantidad
      FROM prendas_stock ps
      JOIN cortes_modelos cm ON cm.id = ps.corte_modelo_id
      JOIN modelos mo        ON mo.id = cm.modelo_id
      JOIN tipos_prenda tp   ON tp.id = mo.tipo_prenda_id
      JOIN talles t          ON t.id  = ps.talle_id
     WHERE ps.ubicacion_tipo = 'disponible'
     GROUP BY 1, 2 HAVING sum(ps.cantidad) > 0`, [], env);
  return { ok: r.ok, filas: r.rows.map(f => ({ familia: familiaDe(f.familia), talle: f.talle, cantidad: Number(f.cantidad) })), error: r.error };
}

// Las familias que efectivamente se producen. Lo que no está acá se compra
// (GORRA, BOLSO, MOCHILA, CARTERA, PIN) y no puede generar una orden de corte.
async function familiasConMolde(env = process.env) {
  const r = await consultar(
    `SELECT DISTINCT upper(tp.nombre) familia
       FROM modelos mo JOIN tipos_prenda tp ON tp.id = mo.tipo_prenda_id
      WHERE mo.activo`, [], env);
  return { ok: r.ok, familias: r.rows.map(f => familiaDe(f.familia)), error: r.error };
}

// Cortes cerrados desde una fecha, para verificar si una orden aprobada se cumplió.
async function cortesDesde(fecha, env = process.env) {
  const r = await consultar(`
    SELECT c.numero::int corte, c.fecha::text fecha, upper(tp.nombre) familia,
           coalesce(sum(cp.cantidad), 0)::int cantidad
      FROM cortes c
      JOIN cortes_modelos cm ON cm.corte_id = c.id
      JOIN modelos mo        ON mo.id = cm.modelo_id
      JOIN tipos_prenda tp   ON tp.id = mo.tipo_prenda_id
      LEFT JOIN cortes_prendas cp ON cp.corte_modelo_id = cm.id
     WHERE NOT c.anulado AND c.fecha >= $1
     GROUP BY 1, 2, 3 ORDER BY c.fecha`, [fecha], env);
  return { ok: r.ok, filas: r.rows.map(f => ({ ...f, familia: familiaDe(f.familia), cantidad: Number(f.cantidad) })), error: r.error };
}

module.exports = {
  cadenaConexionProduccion, familiaDe,
  prendasEnTaller, prendasEnCrudo, familiasConMolde, cortesDesde,
};
```

- [ ] **Paso 4: Correr el test y ver que pasa**

Run: `npm test`
Expected: PASS.

- [ ] **Paso 5: Probar contra la base real**

Con `PRODUCCION_DATABASE_URL` en `.env.development.local`:

```bash
node -e '
const fs=require("fs");
for(const l of fs.readFileSync(".env.development.local","utf8").split("\n")){
  const m=l.match(/^([A-Z_]+)="?([^"]*)"?$/); if(m&&!process.env[m[1]])process.env[m[1]]=m[2];}
const p=require("./lib/produccion");
(async()=>{
  console.log("familias:", (await p.familiasConMolde()).familias.sort().join(", "));
  const t=await p.prendasEnTaller();
  console.log("taller:", t.filas.length, "combos,", t.filas.reduce((a,f)=>a+f.cantidad,0), "unidades");
})();'
```
Expected: las familias incluyen REMERA, BERMUDA, BUZO, CAMPERA, CAMISA, JEAN, POLO, MUSCULOSA, PANTALÓN; el taller suma cerca de 12.436 unidades.

- [ ] **Paso 6: Commit**

```bash
git add lib/produccion.js test/oficina-produccion.test.js
git commit -m "Oficina: cliente de solo lectura de tussy-produccion"
```

---

## Tarea 3: La escalera (la lógica, pura)

El corazón del empleado. Entra en filas, sale en propuestas, sin tocar la base. Acá están casi todos los tests.

**Files:**
- Crear: `lib/agentes/produccion/escalera.js`
- Test: `test/oficina-escalera.test.js`

**Interfaces:**
- Consume: `familiaDe` de `lib/produccion.js`.
- Produce:
  - `escalonar(datos) -> propuesta[]`, donde
    `datos = { velocidad, stock, taller, crudo, central, duracion, familiasConMolde, excluidos, fechaFoto, hoy, piso }`
    - `velocidad: [{ sku, talle, producto, local, dia }]` — unidades/día por local
    - `stock: [{ sku, talle, local, cantidad }]` — la foto más reciente
    - `taller: [{ familia, talle, cantidad }]`
    - `crudo: [{ familia, talle, cantidad }] | null` — `null` = sin dato
    - `central: [{ sku, talle, cantidad }] | null` — `null` = sin dato (Tarea 0)
    - `duracion: { REMERA: 54, _default: 50 }` — días por familia
    - `familiasConMolde: string[] | null` — `null` = sin dato, no se filtra
    - `excluidos: string[]` — claves `"sku|talle"` marcadas "no reponer nunca"
    - `fechaFoto`, `hoy`: `"YYYY-MM-DD"`
    - `piso`: velocidad mínima para que valga la pena, default `0.25`
  - cada propuesta: `{ clave, titulo, razonamiento, escalon, dirigidaA, accion, calculo }`
  - `PISO_VELOCIDAD`, `PARADO_MAX`, `COBERTURA_MIN`

- [ ] **Paso 1: Escribir el test que falla**

`test/oficina-escalera.test.js`:

```js
// La escalera: un producto que se vende y no está en el local, y la respuesta
// según dónde esté la prenda. Todo acá es puro, así que estos tests son la red
// de seguridad real del bot — lo que no esté probado acá no está probado.
const test = require("node:test");
const assert = require("node:assert/strict");
const { escalonar } = require("../lib/agentes/produccion/escalera");

const LOCALES = ["Abasto", "Dot", "Palermo", "La Plata", "Córdoba"];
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
```

- [ ] **Paso 2: Correr el test y ver que falla**

Run: `npm test`
Expected: FAIL — `Cannot find module '../lib/agentes/produccion/escalera'`

- [ ] **Paso 3: Escribir `lib/agentes/produccion/escalera.js`**

```js
// La escalera de "Qué falta". Pura: entra en filas, sale en propuestas.
//
// El disparador es siempre el mismo —un producto que se vende y no está en el
// local— y lo que cambia es la respuesta, según dónde esté la prenda:
//
//   0  otro local lo tiene parado        → mover (vía central)
//   1  hay que reponer desde central     → avisar al encargado
//   2  hay crudo                         → estampar y mandar   (enero)
//   3  ya está cortado y en taller       → no pedir, avisar que viene
//   4  nada                              → cortar
//
// Dos decisiones que conviene no deshacer sin leer el spec:
//
// · La propuesta nace en el escalón más profundo que se puede PROBAR con datos.
//   Cuando falta el dato de central, el escalón 1 es lo más profundo honesto, y
//   el cálculo del corte viaja igual en `calculo`: si central contesta "no hay",
//   rutear la propuesta no recalcula nada. Nadie pregunta dos veces.
//
// · La clave incluye el local. Es la identidad del problema ("a Palermo le falta
//   la 50200 talle 2"), no del producto: dos locales sin la misma remera son dos
//   problemas con dos destinos distintos.
const { familiaDe } = require("../../produccion");

const LOCALES = ["Abasto", "Dot", "Palermo", "La Plata", "Córdoba"];
const PISO_VELOCIDAD = 0.25;   // menos de una unidad cada cuatro días no mueve la aguja
const PARADO_MAX = 0.08;       // vender menos que esto es estar parado
const COBERTURA_MIN = 5;       // días de stock por debajo de los cuales hace falta
const DURACION_FALLBACK = 50;  // días, si no hay medición para la familia

const k = (sku, talle) => `${sku}|${talle}`;
const entero = n => Math.max(0, Math.round(Number(n) || 0));
const dias = (a, b) => Math.round((Date.parse(b) - Date.parse(a)) / 86400000);

function escalonar(d) {
  const piso = d.piso ?? PISO_VELOCIDAD;
  const esLocal = l => LOCALES.includes(l);
  const excluidos = new Set(d.excluidos || []);
  const familias = d.familiasConMolde ? new Set(d.familiasConMolde.map(familiaDe)) : null;

  // Índices. Solo locales físicos: un agotamiento en Tiendanube o MELI es falso,
  // porque esos canales no tienen filas en stock.
  const stockPorLocal = new Map();   // "sku|talle" -> Map(local -> cantidad)
  const stockRed = new Map();        // "sku|talle" -> total en la red
  for (const s of d.stock || []) {
    if (!esLocal(s.local)) continue;
    const key = k(s.sku, s.talle);
    if (!stockPorLocal.has(key)) stockPorLocal.set(key, new Map());
    stockPorLocal.get(key).set(s.local, Number(s.cantidad) || 0);
    stockRed.set(key, (stockRed.get(key) || 0) + (Number(s.cantidad) || 0));
  }
  const velPorLocal = new Map();     // "sku|talle" -> Map(local -> dia)
  for (const v of d.velocidad || []) {
    if (!esLocal(v.local)) continue;
    const key = k(v.sku, v.talle);
    if (!velPorLocal.has(key)) velPorLocal.set(key, new Map());
    velPorLocal.get(key).set(v.local, Number(v.dia) || 0);
  }
  const taller = new Map((d.taller || []).map(t => [k(familiaDe(t.familia), t.talle), Number(t.cantidad) || 0]));
  const crudo = d.crudo ? new Map(d.crudo.map(c => [k(familiaDe(c.familia), c.talle), Number(c.cantidad) || 0])) : null;
  const central = d.central ? new Map(d.central.map(c => [k(c.sku, c.talle), Number(c.cantidad) || 0])) : null;

  const atraso = d.fechaFoto && d.hoy ? Math.max(0, dias(d.fechaFoto, d.hoy)) : 0;
  const foto = { fecha: d.fechaFoto || null, diasDeAtraso: atraso };

  const out = [];
  for (const v of d.velocidad || []) {
    if (!esLocal(v.local)) continue;
    const talle = String(v.talle ?? "").trim();
    // Sin talle no hay propuesta: dos productos con talle vacío comparten clave
    // y el índice único los hace pisarse. Mejor callarse que mezclarlos.
    if (!talle || !String(v.sku ?? "").trim()) continue;
    const dia = Number(v.dia) || 0;
    if (dia < piso) continue;

    const key = k(v.sku, talle);
    if (excluidos.has(key)) continue;

    const enLocal = stockPorLocal.get(key)?.get(v.local) || 0;
    const cobertura = dia > 0 ? enLocal / dia : Infinity;
    if (cobertura >= COBERTURA_MIN) continue;    // le queda de sobra

    const familia = familiaDe(v.producto);
    const duracionDias = Number(d.duracion?.[familia]) || Number(d.duracion?._default) || DURACION_FALLBACK;
    const seProduce = familias ? familias.has(familia) : null;
    const corte = { cantidad: entero(dia * duracionDias), duracionDias, velocidad: dia };

    const base = {
      calculo: {
        sku: v.sku, talle, producto: v.producto, familia, local: v.local,
        velocidadDia: dia, enLocal, coberturaDias: Number.isFinite(cobertura) ? Math.round(cobertura * 10) / 10 : null,
        enRed: stockRed.get(key) || 0, seProduce, corte, foto,
      },
    };
    const nota = atraso > 0 ? ` La foto de stock es de hace ${atraso} ${atraso === 1 ? "día" : "días"}.` : "";

    // ── escalón 0: otro local lo tiene parado ───────────────────────────────
    const cede = mejorCedente(key, v.local, stockPorLocal, velPorLocal);
    if (cede) {
      const falta = Math.max(1, entero(dia * 30) - entero(enLocal));
      // No se vacía al que cede por debajo de lo que él mismo consume en 30 días.
      const reserva = entero((velPorLocal.get(key)?.get(cede.local) || 0) * 30);
      const puede = Math.max(0, entero(cede.cantidad) - reserva);
      const cantidad = Math.min(falta, puede);
      if (cantidad >= 1) {
        out.push({
          ...base,
          clave: `falta:${v.sku}:${talle}:${v.local}`,
          escalon: 0,
          dirigidaA: "central",
          titulo: `${v.local} necesita ${v.producto} talle ${talle} y ${cede.local} lo tiene parado`,
          accion: { tipo: "mover", sku: v.sku, talle, producto: v.producto, desde: cede.local, hasta: v.local, cantidad },
          razonamiento:
            `${v.local} vende ${v.producto} talle ${talle} a ${fmt(dia)} por día y le ${enLocal === 1 ? "queda 1" : `quedan ${entero(enLocal)}`}. ` +
            `${cede.local} tiene ${entero(cede.cantidad)} y no las vende (${fmt(cede.dia)} por día). ` +
            `Mover ${cantidad} le deja a ${cede.local} ${entero(cede.cantidad) - cantidad}.` + nota,
          calculo: { ...base.calculo, cede: { local: cede.local, tiene: entero(cede.cantidad), vendeDia: cede.dia, leQueda: entero(cede.cantidad) - cantidad } },
        });
        continue;
      }
    }

    // ── escalones 1 a 4: no hay en ningún local ─────────────────────────────
    const enCentral = central ? (central.get(key) || 0) : null;
    const enTaller = taller.get(k(familia, talle)) || 0;
    const enCrudo = crudo ? (crudo.get(k(familia, talle)) || 0) : null;
    const pedir = Math.max(1, entero(dia * 30));

    // 1 — central tiene, o no se sabe si tiene: en los dos casos central actúa.
    if (enCentral === null || enCentral > 0 || seProduce === false) {
      out.push({
        ...base,
        clave: `falta:${v.sku}:${talle}:${v.local}`,
        escalon: 1,
        dirigidaA: "central",
        titulo: `${v.local} se quedó sin ${v.producto} talle ${talle}`,
        accion: { tipo: "enviar", sku: v.sku, talle, producto: v.producto, hasta: v.local, cantidad: pedir },
        razonamiento: razonFalta(v, talle, dia, enLocal, stockRed.get(key) || 0) +
          (enCentral === null
            ? ` No hay dato de lo que tiene central: si no hay, hace falta cortar ${corte.cantidad}.`
            : ` Central tiene ${enCentral}.`) +
          (seProduce === false ? ` Esta familia no se produce, se compra.` : "") + nota,
        calculo: { ...base.calculo, central: { tiene: enCentral }, taller: { cantidad: enTaller }, crudo: { cantidad: enCrudo } },
      });
      continue;
    }

    // 3 — ya está cortado y está en un taller: no se pide de nuevo.
    if (enTaller > 0) {
      out.push({
        ...base,
        clave: `falta:${v.sku}:${talle}:${v.local}`,
        escalon: 3,
        dirigidaA: "produccion",
        titulo: `${v.producto} talle ${talle} ya está cortado y en taller`,
        accion: { tipo: "avisar", sku: v.sku, talle, producto: v.producto, cantidad: enTaller },
        razonamiento: razonFalta(v, talle, dia, enLocal, stockRed.get(key) || 0) +
          ` Hay ${enTaller} prendas de ${familia.toLowerCase()} talle ${talle} en taller: no hace falta cortar, hace falta que vuelvan.` + nota,
        calculo: { ...base.calculo, central: { tiene: enCentral }, taller: { cantidad: enTaller }, crudo: { cantidad: enCrudo } },
      });
      continue;
    }

    // 2 — hay crudo: estampar. Solo cuando el dato existe y es confiable.
    if (enCrudo !== null && enCrudo > 0) {
      out.push({
        ...base,
        clave: `falta:${v.sku}:${talle}:${v.local}`,
        escalon: 2,
        dirigidaA: "central",
        titulo: `Estampar ${v.producto} talle ${talle} para ${v.local}`,
        accion: { tipo: "estampar", sku: v.sku, talle, producto: v.producto, familia, cantidad: pedir },
        razonamiento: razonFalta(v, talle, dia, enLocal, stockRed.get(key) || 0) +
          ` Hay ${enCrudo} prendas en crudo de ${familia.toLowerCase()} talle ${talle}: alcanza para estampar ${pedir}.` + nota,
        calculo: { ...base.calculo, central: { tiene: enCentral }, taller: { cantidad: enTaller }, crudo: { cantidad: enCrudo } },
      });
      continue;
    }

    // 4 — no hay nada en ningún lado: cortar.
    out.push({
      ...base,
      clave: `falta:${v.sku}:${talle}:${v.local}`,
      escalon: 4,
      dirigidaA: "produccion",
      titulo: `Cortar ${v.producto} talle ${talle}`,
      accion: { tipo: "cortar", sku: v.sku, talle, producto: v.producto, familia, cantidad: corte.cantidad },
      razonamiento: razonFalta(v, talle, dia, enLocal, stockRed.get(key) || 0) +
        ` No hay ni en central, ni en crudo, ni en taller. A ${fmt(dia)} por día y ${duracionDias} días de duración de una ${familia.toLowerCase()}, el corte es de ${corte.cantidad}.` + nota,
      calculo: { ...base.calculo, central: { tiene: enCentral }, taller: { cantidad: enTaller }, crudo: { cantidad: enCrudo } },
    });
  }

  // Por velocidad, no por días de cobertura: entre cuarenta productos todos en
  // cero, el que vende 0,75 por día pesa tres veces más que el que vende 0,25.
  return out.sort((a, b) => b.calculo.velocidadDia - a.calculo.velocidadDia);
}

// El local que más conviene que ceda: tiene unidades y no las vende.
function mejorCedente(key, destino, stockPorLocal, velPorLocal) {
  let mejor = null;
  for (const [local, cantidad] of stockPorLocal.get(key) || []) {
    if (local === destino || cantidad < 5) continue;
    const dia = velPorLocal.get(key)?.get(local) || 0;
    if (dia >= PARADO_MAX) continue;
    if (!mejor || cantidad > mejor.cantidad) mejor = { local, cantidad, dia };
  }
  return mejor;
}

const fmt = n => Number(n).toLocaleString("es-AR", { minimumFractionDigits: 2, maximumFractionDigits: 2 });

function razonFalta(v, talle, dia, enLocal, enRed) {
  return `${v.local} vende ${v.producto} talle ${talle} a ${fmt(dia)} por día y le ` +
         `${enLocal === 1 ? "queda 1" : `quedan ${entero(enLocal)}`}. ` +
         (enRed > 0 ? `En la red quedan ${entero(enRed)}, pero en locales que no lo venden en cantidad.`
                    : `No queda ninguna en los cinco locales.`);
}

module.exports = { escalonar, PISO_VELOCIDAD, PARADO_MAX, COBERTURA_MIN, LOCALES };
```

- [ ] **Paso 4: Correr el test y ver que pasa**

Run: `npm test`
Expected: PASS, todos los tests de la escalera en verde.

- [ ] **Paso 5: Commit**

```bash
git add lib/agentes/produccion/escalera.js test/oficina-escalera.test.js
git commit -m "Oficina: la escalera de Que falta, con sus tests"
```

---

## Tarea 4: La duración medida por familia

El spec dice que el horizonte es un dato, no una constante. Esta es la medición.

**Files:**
- Modificar: `lib/agentes/produccion/escalera.js` (sumar `duracionPorFamilia`)
- Test: `test/oficina-escalera.test.js` (sumar un bloque)

**Interfaces:**
- Produce: `duracionPorFamilia(vidas, { minCasos = 5 } = {}) -> { REMERA: 54, _default: 50 }`
  - `vidas: [{ producto, talle, fInicio, fFin, maxQ }]` — un ciclo de vida por producto+talle

- [ ] **Paso 1: Escribir el test que falla**

Agregar a `test/oficina-escalera.test.js`:

```js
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
```

- [ ] **Paso 2: Correr el test y ver que falla**

Run: `npm test`
Expected: FAIL — `duracionPorFamilia is not a function`

- [ ] **Paso 3: Implementar en `lib/agentes/produccion/escalera.js`**

```js
// Cuánto dura una prenda, medido y no supuesto. La ventana de fotos de stock
// arranca el 2026-07-30, así que hoy hay unos 45 ciclos completos: poco, pero es
// medición, y crece todos los meses sin que nadie toque nada.
//
// Mediana y no promedio: un producto que quedó colgado 300 días en un depósito
// arrastra el promedio y no dice nada del resto. Y los ciclos de menos de 5
// unidades se descartan, porque vender la única que había no mide una duración.
const MIN_UNIDADES_CICLO = 5;

function mediana(xs) {
  if (!xs.length) return null;
  const s = [...xs].sort((a, b) => a - b);
  const m = Math.floor(s.length / 2);
  return s.length % 2 ? s[m] : Math.round((s[m - 1] + s[m]) / 2);
}

function duracionPorFamilia(vidas, { minCasos = 5 } = {}) {
  const porFamilia = new Map();
  const todas = [];
  for (const v of vidas || []) {
    if ((Number(v.maxQ) || 0) < MIN_UNIDADES_CICLO) continue;
    const d = dias(v.fInicio, v.fFin);
    if (!Number.isFinite(d) || d <= 0) continue;
    const f = familiaDe(v.producto);
    if (!porFamilia.has(f)) porFamilia.set(f, []);
    porFamilia.get(f).push(d);
    todas.push(d);
  }
  const out = { _default: mediana(todas) ?? DURACION_FALLBACK };
  for (const [f, ds] of porFamilia) {
    if (ds.length >= minCasos) out[f] = mediana(ds);
  }
  return out;
}
```

Y agregar `duracionPorFamilia` a `module.exports`.

- [ ] **Paso 4: Correr el test y ver que pasa**

Run: `npm test`
Expected: PASS.

- [ ] **Paso 5: Commit**

```bash
git add lib/agentes/produccion/escalera.js test/oficina-escalera.test.js
git commit -m "Oficina: la duracion de una prenda sale de la medicion, no de una constante"
```

---

## Tarea 5: Las consultas del agente

**Files:**
- Crear: `lib/agentes/produccion/que-falta.js`

**Interfaces:**
- Consume: `escalonar`, `duracionPorFamilia` (Tarea 3 y 4); `prendasEnTaller`, `prendasEnCrudo`, `familiasConMolde` (Tarea 2).
- Produce: `{ id, area, subArea, nombre, analizar(ctx) }` donde `ctx = { sql, hoy, config }` y `analizar` devuelve `{ propuestas, avisos }`.

- [ ] **Paso 1: Escribir el agente**

```js
// El agente "Qué falta". Acá solo hay SQL: la lógica está en escalera.js, que es
// pura y tiene los tests. La división no es estética — los tests del repo corren
// sin base de datos, así que todo lo que decide tiene que poder probarse sin una.
//
// LAS DOS TRAMPAS, que ya hicieron fallar la primera versión de esto:
//
// · Solo los cinco locales físicos. Tiendanube y MercadoLibre están en ventas
//   pero NO en stock, así que cualquier consulta que no los excluya informa
//   "quedan 0" para todo el catálogo online. La primera versión devolvía puras
//   filas de Tiendanube con "0 días de cobertura" y hubiera inundado la bandeja
//   de falsas alarmas todos los días hasta que nadie la abriera más.
//
// · El LEFT JOIN contra stock es obligatorio. Un producto agotado en los cinco
//   locales no tiene fila en stock; con un JOIN normal desaparece justo el caso
//   que se busca. Probado: con inner join la consulta devuelve CERO filas.
const { escalonar, duracionPorFamilia, LOCALES } = require("./escalera");
const { prendasEnTaller, prendasEnCrudo, familiasConMolde } = require("../../produccion");

const VENTANA_VELOCIDAD = 28;   // días

async function analizar(ctx) {
  const { sql, hoy } = ctx;
  const avisos = [];

  const [fotoRow] = await sql`SELECT max(fecha)::text fecha FROM stock`;
  const fechaFoto = fotoRow?.fecha || null;
  if (!fechaFoto) return { propuestas: [], avisos: ["la tabla stock está vacía"] };

  const [velocidad, stock, vidas, taller, crudo, familias, excluidos] = await Promise.all([
    // Velocidad por sku+talle+local. Las ventas tienen historia desde 2024, así
    // que este número es el sólido de los dos.
    sql`SELECT sku, talle, producto_norm AS producto, local,
               (sum(cantidad) / ${VENTANA_VELOCIDAD}::numeric)::float AS dia
          FROM ventas
         WHERE fecha >= ${hoy}::date - ${VENTANA_VELOCIDAD}
           AND cantidad > 0 AND sku <> '' AND coalesce(talle, '') <> ''
           AND local = ANY(${LOCALES})
         GROUP BY 1, 2, 3, 4`,
    sql`SELECT sku, talle, local, sum(cantidad)::float AS cantidad
          FROM stock
         WHERE fecha = ${fechaFoto} AND local = ANY(${LOCALES})
         GROUP BY 1, 2, 3`,
    // Un ciclo de vida por producto+talle: desde el primer día que apareció con
    // stock hasta el último. Se cuentan solo los que nacieron dentro de la
    // ventana de fotos y ya no aparecen: los demás están cortados por el borde.
    sql`WITH d AS (
           SELECT producto_norm, talle, fecha, sum(cantidad) q
             FROM stock
            WHERE local = ANY(${LOCALES}) AND cantidad > 0
            GROUP BY 1, 2, 3)
         SELECT producto_norm AS producto, talle,
                min(fecha)::text AS "fInicio", max(fecha)::text AS "fFin",
                max(q)::float AS "maxQ"
           FROM d
          GROUP BY 1, 2
         HAVING max(fecha) < ${fechaFoto}::date - 7
            AND min(fecha) > (SELECT min(fecha) + 7 FROM stock)`,
    prendasEnTaller(),
    prendasEnCrudo(),
    familiasConMolde(),
    sql`SELECT accion->>'sku' sku, accion->>'talle' talle
          FROM propuestas
         WHERE agente = ${id} AND estado = 'descartada' AND nota = 'no-reponer-nunca'`,
  ]);

  if (!taller.ok) avisos.push(`sin dato de taller: ${taller.error}`);
  if (!familias.ok) avisos.push(`sin dato de familias que se producen: ${familias.error}`);
  if (Date.parse(hoy) - Date.parse(fechaFoto) > 86400000) {
    avisos.push(`la foto de stock es del ${fechaFoto}, no de hoy`);
  }

  const propuestas = escalonar({
    velocidad, stock,
    taller: taller.ok ? taller.filas : [],
    // El pool de 'disponible' todavía no es un stock (ver lib/produccion.js):
    // hasta que se registre la salida, el escalón 2 no se evalúa y lo contesta
    // una persona. `null` significa "sin dato", que no es lo mismo que "no hay".
    crudo: null,
    // Central: `null` mientras no se sepa si tiene inventario en el ERP (Tarea 0
    // del plan). Con `null` la propuesta nace en el escalón 1 con el corte ya
    // calculado, así rutearla después no recalcula nada.
    central: null,
    familiasConMolde: familias.ok ? familias.familias : null,
    duracion: duracionPorFamilia(vidas),
    excluidos: excluidos.map(e => `${e.sku}|${e.talle}`),
    fechaFoto, hoy,
    piso: Number(ctx.config?.piso) || undefined,
  });

  return { propuestas, avisos };
}

const id = "produccion.que-falta";
module.exports = { id, area: "Producción", subArea: "Qué falta", nombre: "Qué falta", analizar, VENTANA_VELOCIDAD };
```

- [ ] **Paso 2: Correrlo contra la base real y mirar la salida**

```bash
node -e '
const fs=require("fs");
for(const l of fs.readFileSync(".env.development.local","utf8").split("\n")){
  const m=l.match(/^([A-Z_]+)="?([^"]*)"?$/); if(m&&!process.env[m[1]])process.env[m[1]]=m[2];}
const {neon}=require("@neondatabase/serverless");
const sql=neon(process.env.DATABASE_URL);
const a=require("./lib/agentes/produccion/que-falta");
const hoy=new Date(Date.now()-3*3600*1000).toISOString().slice(0,10);
(async()=>{
  const {propuestas,avisos}=await a.analizar({sql,hoy,config:{}});
  console.log("avisos:",avisos);
  console.log("propuestas:",propuestas.length);
  for(const p of propuestas.slice(0,10))
    console.log(` [${p.escalon}] ${p.accion.tipo.padEnd(8)} ${p.titulo}\n     ${p.razonamiento}`);
})();'
```

Verificar a mano, y si algo no cuadra NO seguir:
- Ninguna propuesta menciona Tiendanube ni MercadoLibre.
- Ninguna propuesta tiene `talle` vacío.
- Todas las `cantidad` son enteras y mayores que cero.
- Los productos del escalón 4 coinciden con los que la consulta del spec encontró: REMERA LIBERTY t2, REMERA AMBERLINE tS, REMERA ROOT tM.
- Si falta `PRODUCCION_DATABASE_URL`, hay avisos y **siguen saliendo propuestas**.

- [ ] **Paso 3: Verificar que el inner join rompe, para que quede claro por qué va el LEFT JOIN**

```bash
node -e '
const fs=require("fs");
for(const l of fs.readFileSync(".env.development.local","utf8").split("\n")){
  const m=l.match(/^([A-Z_]+)="?([^"]*)"?$/); if(m&&!process.env[m[1]])process.env[m[1]]=m[2];}
const {neon}=require("@neondatabase/serverless");const sql=neon(process.env.DATABASE_URL);
const L=["Abasto","Dot","Palermo","La Plata","Córdoba"];
(async()=>{
 const base=`WITH vel AS (SELECT sku,talle,sum(cantidad)/28.0 dia FROM ventas
   WHERE fecha>=current_date-28 AND cantidad>0 AND sku<>$$$$ AND coalesce(talle,$$$$)<>$$$$
   AND local=ANY($1) GROUP BY 1,2),
 red AS (SELECT sku,talle,sum(cantidad) q FROM stock
   WHERE fecha=(SELECT max(fecha) FROM stock) AND local=ANY($1) GROUP BY 1,2)`;
 const izq=await sql.query(base+` SELECT count(*)::int n FROM vel v LEFT JOIN red r USING (sku,talle) WHERE coalesce(r.q,0)=0 AND v.dia>=0.25`,[L]);
 const inner=await sql.query(base+` SELECT count(*)::int n FROM vel v JOIN red r USING (sku,talle) WHERE r.q=0 AND v.dia>=0.25`,[L]);
 console.log("LEFT JOIN:",izq[0].n," INNER JOIN:",inner[0].n);
})();'
```
Expected: LEFT JOIN devuelve varias decenas, INNER JOIN devuelve 0. Si el inner devuelve lo mismo que el left, algo cambió en la tabla `stock` y hay que volver a leer la sección 8 del spec antes de seguir.

- [ ] **Paso 4: Commit**

```bash
git add lib/agentes/produccion/que-falta.js
git commit -m "Oficina: las consultas de Que falta, solo locales fisicos y LEFT JOIN"
```

---

## Tarea 6: El motor

**Files:**
- Crear: `lib/oficina.js`
- Test: `test/oficina-motor.test.js`

**Interfaces:**
- Consume: `AGENTES`, `modulosActivos` (Tarea 1).
- Produce:
  - `diffPropuestas(pendientes, nuevas) -> { crear, caducar, mantener }` (**pura**)
  - `agruparLote(propuestas) -> [{ familia, color, cantidad, detalle }]` (**pura**)
  - `async correrAgente(sql, modulo, { hoy }) -> { id, creadas, caducadas, avisos, error, duracionMs }`
  - `async correrTodos(sql, { hoy }) -> resultado[]`
  - `async resolverPropuesta(sql, { id, decision, usuario, cantidad, nota }) -> { ok, propuesta, yaEstaba }`
  - `async planta(sql) -> { agentes, pendientesPorAgente }`

- [ ] **Paso 1: Escribir el test que falla**

`test/oficina-motor.test.js`:

```js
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
```

- [ ] **Paso 2: Correr el test y ver que falla**

Run: `npm test`
Expected: FAIL — `Cannot find module '../lib/oficina'`

- [ ] **Paso 3: Escribir `lib/oficina.js`**

```js
// El motor de la oficina. Corre los agentes, guarda sus propuestas y resuelve
// las que una persona decide.
//
// Dos invariantes que sostienen todo:
//
// · Una sola propuesta PENDIENTE por problema. La garantiza el índice parcial
//   propuestas_una_pendiente, no este código: si el cron se solapa con un
//   reintento, la base rechaza la segunda y acá se ignora el conflicto.
//
// · Resolver es idempotente. Un doble click en Aprobar no firma dos órdenes: el
//   UPDATE lleva `WHERE estado = 'pendiente'` y si no afectó ninguna fila, la
//   respuesta lo dice con yaEstaba en true en vez de fingir que resolvió.
const { AGENTES, modulosActivos } = require("./agentes/registro");

const hoyAR = () => new Date(Date.now() - 3 * 3600 * 1000).toISOString().slice(0, 10);

// Pura: qué crear y qué caducar, comparando lo pendiente con lo que el agente ve
// ahora. La clave es la identidad del problema, así que comparar claves alcanza.
function diffPropuestas(pendientes, nuevas) {
  const vivas = new Set(nuevas.map(n => n.clave));
  const porClave = new Map(pendientes.map(p => [p.clave, p]));
  return {
    crear: nuevas.filter(n => !porClave.has(n.clave)),
    mantener: pendientes.filter(p => vivas.has(p.clave)).map(p => p.id),
    caducar: pendientes.filter(p => !vivas.has(p.clave)).map(p => p.id),
  };
}

// Pura: cortar en cantidad rinde más, así que producción no ve un sku suelto sino
// el lote. Mientras no exista el puente producto↔molde se agrupa por familia y
// color, que es lo que se puede probar con los datos de hoy.
function agruparLote(propuestas) {
  const lotes = new Map();
  for (const p of propuestas) {
    if (p.accion?.tipo !== "cortar") continue;
    const familia = p.accion.familia || "";
    const color = p.accion.color || "";
    const key = `${familia}|${color}`;
    if (!lotes.has(key)) lotes.set(key, { familia, color, cantidad: 0, detalle: new Map() });
    const l = lotes.get(key);
    const q = Math.max(0, Math.round(Number(p.accion.cantidad) || 0));
    l.cantidad += q;
    l.detalle.set(p.accion.talle, (l.detalle.get(p.accion.talle) || 0) + q);
  }
  return [...lotes.values()].map(l => ({
    familia: l.familia, color: l.color, cantidad: l.cantidad,
    detalle: [...l.detalle].map(([talle, cantidad]) => ({ talle, cantidad })),
  })).sort((a, b) => b.cantidad - a.cantidad);
}

async function correrAgente(sql, modulo, { hoy = hoyAR() } = {}) {
  const t0 = Date.now();
  const [fila] = await sql`SELECT config FROM agentes WHERE id = ${modulo.id}`;
  try {
    const { propuestas, avisos } = await modulo.analizar({ sql, hoy, config: fila?.config || {} });
    const pendientes = await sql`SELECT id, clave, escalon FROM propuestas
                                  WHERE agente = ${modulo.id} AND estado = 'pendiente'`;
    const { crear, caducar } = diffPropuestas(pendientes, propuestas);

    for (const p of crear) {
      // ON CONFLICT DO NOTHING: si el cron se solapó con otra corrida, el índice
      // parcial ya rechazó la gemela y no hay nada que arreglar acá.
      await sql`INSERT INTO propuestas
          (agente, clave, titulo, razonamiento, accion, calculo, escalon, dirigida_a)
        VALUES (${modulo.id}, ${p.clave}, ${p.titulo}, ${p.razonamiento},
                ${JSON.stringify(p.accion)}::jsonb, ${JSON.stringify(p.calculo)}::jsonb,
                ${p.escalon ?? null}, ${p.dirigidaA ?? null})
        ON CONFLICT DO NOTHING`;
    }
    if (caducar.length) {
      await sql`UPDATE propuestas SET estado = 'caducada', resuelta_en = now()
                 WHERE id = ANY(${caducar}) AND estado = 'pendiente'`;
    }

    const duracionMs = Date.now() - t0;
    await sql`UPDATE agentes SET ultima_corrida = now(), ultimo_error = ${avisos.length ? avisos.join(" · ") : null},
                                 duracion_ms = ${duracionMs}, estado = 'activo', actualizado_en = now()
               WHERE id = ${modulo.id}`;
    return { id: modulo.id, creadas: crear.length, caducadas: caducar.length, avisos, error: null, duracionMs };
  } catch (e) {
    // Un agente que falla no tumba a los otros, y deja dicho por qué.
    await sql`UPDATE agentes SET ultima_corrida = now(), ultimo_error = ${e.message},
                                 estado = 'con_error', duracion_ms = ${Date.now() - t0}, actualizado_en = now()
               WHERE id = ${modulo.id}`;
    return { id: modulo.id, creadas: 0, caducadas: 0, avisos: [], error: e.message, duracionMs: Date.now() - t0 };
  }
}

async function correrTodos(sql, opciones = {}) {
  const out = [];
  for (const modulo of modulosActivos()) out.push(await correrAgente(sql, modulo, opciones));
  return out;
}

// Resolver una propuesta. Las decisiones:
//   aprobar            → firma la orden
//   descartar          → no va
//   no-reponer-nunca   → descarta y suma el producto a la lista de exclusión
//   sin-stock          → central dice que no tiene: re-dirige a producción, sin
//                        crear una propuesta nueva ni recalcular nada
async function resolverPropuesta(sql, { id, decision, usuario, cantidad, nota }) {
  const [p] = await sql`SELECT * FROM propuestas WHERE id = ${id}`;
  if (!p) return { ok: false, error: "no existe esa propuesta" };
  if (p.estado !== "pendiente") return { ok: true, yaEstaba: true, propuesta: p };

  const [agente] = await sql`SELECT aprueba FROM agentes WHERE id = ${p.agente}`;
  if (!(agente?.aprueba || []).includes(usuario)) {
    return { ok: false, error: "no tenés habilitado aprobar las propuestas de este escritorio" };
  }

  if (decision === "sin-stock") {
    // El cálculo del corte ya viajaba en `calculo` desde que nació la propuesta:
    // rutear no recalcula, solo cambia de destinatario y de acción.
    const corte = p.calculo?.corte || {};
    const accion = { tipo: "cortar", sku: p.calculo?.sku, talle: p.calculo?.talle,
                     producto: p.calculo?.producto, familia: p.calculo?.familia,
                     cantidad: Math.max(1, Math.round(Number(cantidad ?? corte.cantidad) || 1)) };
    const [out] = await sql`UPDATE propuestas
        SET escalon = 4, dirigida_a = 'produccion', accion = ${JSON.stringify(accion)}::jsonb,
            nota = ${nota || "central no tiene"}
      WHERE id = ${id} AND estado = 'pendiente' RETURNING *`;
    return { ok: true, yaEstaba: !out, propuesta: out || p, ruteada: Boolean(out) };
  }

  const estado = decision === "aprobar" ? "aprobada" : "descartada";
  const notaFinal = decision === "no-reponer-nunca" ? "no-reponer-nunca" : (nota || null);
  const accion = cantidad == null ? p.accion
    : { ...p.accion, cantidad: Math.max(0, Math.round(Number(cantidad) || 0)) };

  const [out] = await sql`UPDATE propuestas
      SET estado = ${estado}, resuelta_en = now(), resuelta_por = ${usuario},
          nota = ${notaFinal}, accion = ${JSON.stringify(accion)}::jsonb
    WHERE id = ${id} AND estado = 'pendiente' RETURNING *`;
  return { ok: true, yaEstaba: !out, propuesta: out || p };
}

async function planta(sql) {
  const agentes = await sql`SELECT a.*, count(p.id) FILTER (WHERE p.estado = 'pendiente')::int pendientes
                              FROM agentes a LEFT JOIN propuestas p ON p.agente = a.id
                             GROUP BY a.id ORDER BY a.area, a.sub_area`;
  return { agentes, total: AGENTES.length };
}

module.exports = { diffPropuestas, agruparLote, correrAgente, correrTodos, resolverPropuesta, planta, hoyAR };
```

- [ ] **Paso 4: Correr el test y ver que pasa**

Run: `npm test`
Expected: PASS, todos los tests del motor en verde.

- [ ] **Paso 5: Verificar contra la base: idempotencia y doble resolución**

Guardar esto como `/tmp/verificar-motor.js` y correrlo con `node /tmp/verificar-motor.js` (es de un solo uso, no va al repo):

```js
const fs = require("fs");
for (const l of fs.readFileSync(".env.development.local", "utf8").split("\n")) {
  const m = l.match(/^([A-Z_]+)="?([^"]*)"?$/);
  if (m && !process.env[m[1]]) process.env[m[1]] = m[2];
}
const { neon } = require("@neondatabase/serverless");
const sql = neon(process.env.DATABASE_URL);
const o = require("./lib/oficina");

(async () => {
  const a = await o.correrTodos(sql);
  const b = await o.correrTodos(sql);
  console.log("corrida 1:", a.map(r => `${r.id} +${r.creadas} -${r.caducadas}${r.error ? " ERROR " + r.error : ""}`));
  console.log("corrida 2:", b.map(r => `${r.id} +${r.creadas} -${r.caducadas}`), "← creadas tiene que ser 0");

  const pend = await sql`SELECT id, dirigida_a FROM propuestas WHERE estado = 'pendiente' ORDER BY id LIMIT 3`;
  if (!pend.length) return console.log("no hay pendientes para probar");

  // 1. resolver dos veces: la segunda no tiene que cambiar nada
  const r1 = await o.resolverPropuesta(sql, { id: pend[0].id, decision: "aprobar", usuario: "alan" });
  const r2 = await o.resolverPropuesta(sql, { id: pend[0].id, decision: "aprobar", usuario: "alan" });
  console.log("doble aprobación → primera yaEstaba:", r1.yaEstaba, " segunda yaEstaba:", r2.yaEstaba, "← tiene que ser true");

  // 2. permisos: nico todavía no aprueba nada
  const r3 = await o.resolverPropuesta(sql, { id: pend[1]?.id, decision: "aprobar", usuario: "nico" });
  console.log("nico:", r3.error, "← tiene que ser el error de permiso");

  // 3. rutear: "central no tiene" cambia el destinatario SIN crear otra propuesta
  const antes = (await sql`SELECT count(*)::int n FROM propuestas`)[0].n;
  const r4 = await o.resolverPropuesta(sql, { id: pend[2]?.id, decision: "sin-stock", usuario: "alan" });
  const despues = (await sql`SELECT count(*)::int n FROM propuestas`)[0].n;
  console.log("ruteada:", r4.propuesta?.escalon, r4.propuesta?.dirigida_a,
              "| propuestas antes/después:", antes, despues, "← tienen que ser iguales");
  console.log("la acción quedó:", r4.propuesta?.accion);
})();
```

Expected: la segunda corrida crea **0**; la segunda resolución devuelve `yaEstaba: true`; `nico` recibe el error de permiso; rutear deja `escalon 4` y `dirigida_a produccion` **sin que cambie el total de propuestas**, y la acción pasa a `cortar` con la cantidad que ya venía en el cálculo.

- [ ] **Paso 6: Commit**

```bash
git add lib/oficina.js test/oficina-motor.test.js
git commit -m "Oficina: el motor, con dedup por clave y resolucion idempotente"
```

---

## Tarea 7: El endpoint

**Files:**
- Crear: `api/oficina.js`

**Interfaces:**
- Consume: `lib/oficina.js`, `requerirSesion` de `lib/auth.js`.
- Produce: `GET ?action=planta|propuestas|calculo`, `POST ?action=resolver|correr`, `GET ?action=cron`.

- [ ] **Paso 1: Escribir `api/oficina.js`**

```js
// La oficina virtual.
// GET  ?action=planta                      → los 22 escritorios y cuántas propuestas tiene cada uno
// GET  ?action=propuestas[&agente=][&estado=pendiente][&dirigidaA=]
// GET  ?action=calculo&id=                 → el cálculo completo de una propuesta
// GET  ?action=lote[&agente=]              → las propuestas de cortar agrupadas, como las ve producción
// POST ?action=resolver                    → { id, decision, cantidad?, nota? }
// POST ?action=correr[&agente=]            → correr a mano
// GET  ?action=cron                        → lo llama el cron de Vercel
//
// Quién puede aprobar sale de agentes.aprueba, no de una bandera de admin: así
// habilitar a Nico en Producción es un UPDATE de una fila.
const { neon } = require("@neondatabase/serverless");
const { requerirSesion } = require("../lib/auth");
const { modulosActivos } = require("../lib/agentes/registro");
const oficina = require("../lib/oficina");

const sql = neon(process.env.DATABASE_URL);

module.exports = async (req, res) => {
  const action = String(req.query.action || "");

  // El cron de Vercel no trae sesión. Se protege como los otros: el rewrite de
  // vercel.json es el único camino y no se expone el action por fuera.
  if (action === "cron") {
    const r = await oficina.correrTodos(sql);
    return res.status(200).json({ ok: true, agentes: r });
  }

  const sesion = requerirSesion(req, res);
  if (!sesion) return;

  try {
    if (req.method === "GET") {
      if (action === "planta") return res.status(200).json(await oficina.planta(sql));

      if (action === "propuestas") {
        const estado = String(req.query.estado || "pendiente");
        const agente = req.query.agente ? String(req.query.agente) : null;
        const filas = await sql`SELECT id, agente, clave, titulo, razonamiento, accion, estado,
                                       escalon, dirigida_a, creada_en, resuelta_en, resuelta_por, nota
                                  FROM propuestas
                                 WHERE estado = ${estado}
                                   AND (${agente}::text IS NULL OR agente = ${agente})
                                 ORDER BY escalon, creada_en DESC LIMIT 300`;
        return res.status(200).json({ propuestas: filas });
      }

      if (action === "calculo") {
        const [p] = await sql`SELECT id, calculo, accion, razonamiento FROM propuestas WHERE id = ${Number(req.query.id)}`;
        if (!p) return res.status(404).json({ error: "no existe esa propuesta" });
        return res.status(200).json(p);
      }

      if (action === "lote") {
        const filas = await sql`SELECT accion FROM propuestas
                                 WHERE estado = 'pendiente' AND dirigida_a = 'produccion'`;
        return res.status(200).json({ lotes: oficina.agruparLote(filas) });
      }
    }

    if (req.method === "POST") {
      const body = typeof req.body === "string" ? JSON.parse(req.body || "{}") : (req.body || {});

      if (action === "resolver") {
        const decisiones = ["aprobar", "descartar", "no-reponer-nunca", "sin-stock"];
        if (!decisiones.includes(body.decision)) {
          return res.status(400).json({ error: `decision inválida, tiene que ser una de: ${decisiones.join(", ")}` });
        }
        const r = await oficina.resolverPropuesta(sql, {
          id: Number(body.id), decision: body.decision, usuario: sesion.usuario,
          cantidad: body.cantidad, nota: body.nota,
        });
        return res.status(r.ok ? 200 : 403).json(r);
      }

      if (action === "correr") {
        if (sesion.rol !== "admin") return res.status(403).json({ error: "correr un agente a mano es solo del admin" });
        const id = body.agente ? String(body.agente) : null;
        if (id) {
          const modulo = modulosActivos().find(m => m.id === id);
          if (!modulo) return res.status(404).json({ error: `el escritorio ${id} no tiene a nadie sentado` });
          return res.status(200).json({ ok: true, agentes: [await oficina.correrAgente(sql, modulo)] });
        }
        return res.status(200).json({ ok: true, agentes: await oficina.correrTodos(sql) });
      }
    }

    return res.status(400).json({ error: "action desconocida" });
  } catch (e) {
    return res.status(500).json({ error: e.message });
  }
};
```

- [ ] **Paso 2: Probar los caminos de permiso a mano**

Con el server de dev o contra el preview, verificar:
- `GET /api/oficina?action=planta` sin header `X-Tussy-Auth` → **401**.
- `POST ?action=resolver` con una `decision` inventada → **400** y el mensaje lista las válidas.
- `POST ?action=resolver` con un usuario que no está en `agentes.aprueba` → **403**.
- `POST ?action=correr` con un socio → **403**.

- [ ] **Paso 3: Commit**

```bash
git add api/oficina.js
git commit -m "Oficina: el endpoint, con permisos por escritorio"
```

---

## Tarea 8: El cron

**Files:**
- Modificar: `vercel.json`

- [ ] **Paso 1: Sumar el rewrite y el cron**

En `rewrites`, antes del catch-all de `/((?!api|assets…))`:

```json
{
  "source": "/api/cron/oficina",
  "destination": "/api/oficina?action=cron"
}
```

En `crons`:

```json
{
  "path": "/api/cron/oficina",
  "schedule": "30 9 * * *"
}
```

6:30 de la mañana en Argentina, a propósito separado del cierre de las 03:05: si el cierre se atrasa, el bot no lee una foto a medio escribir. Los crons de Vercel corren en UTC.

- [ ] **Paso 2: Verificar que el JSON es válido y que el cron está donde va**

```bash
node -e 'const v=require("./vercel.json");
const c=v.crons.find(c=>c.path==="/api/cron/oficina");
const r=v.rewrites.find(r=>r.source==="/api/cron/oficina");
const i=v.rewrites.findIndex(r=>r.source==="/api/cron/oficina");
const catchAll=v.rewrites.findIndex(r=>r.source.includes("(?!api"));
console.log("cron:",c,"\nrewrite:",r,"\nantes del catch-all:",i<catchAll);'
```
Expected: el cron a las `30 9 * * *`, el rewrite apunta a `action=cron`, y `antes del catch-all: true`.

- [ ] **Paso 3: Commit**

```bash
git add vercel.json
git commit -m "Oficina: el cron de las 6:30, aparte del cierre"
```

---

## Tarea 9: La pantalla

Deliberadamente fea: la reemplaza el proyecto 2. Existe para operar los bots mientras tanto.

**Files:**
- Crear: `web/src/pages/Oficina.jsx`
- Modificar: `web/src/App.jsx`

- [ ] **Paso 1: Escribir `web/src/pages/Oficina.jsx`**

```jsx
// La oficina, en versión lista. No se invierte en diseño acá: esta pantalla la
// reemplaza la planta 3D del proyecto 2. Lo único que tiene que hacer bien es
// que se pueda aprobar, cambiar la cantidad, descartar y ver el cálculo.
import { useEffect, useState } from "react";
import { getJSON, postJSON } from "../lib/api.js";
import { Card, Spinner, BotonActualizar } from "../components/ui.jsx";

const ESCALONES = {
  0: "Mover entre locales", 1: "Reponer desde central",
  2: "Estampar un crudo", 3: "Ya está en taller", 4: "Cortar",
};

export default function Oficina() {
  const [planta, setPlanta] = useState(null);
  const [propuestas, setPropuestas] = useState([]);
  const [calculo, setCalculo] = useState(null);
  const [cargando, setCargando] = useState(true);
  const [error, setError] = useState(null);

  async function cargar() {
    setCargando(true);
    try {
      const [p, q] = await Promise.all([
        getJSON("/api/oficina?action=planta"),
        getJSON("/api/oficina?action=propuestas&estado=pendiente"),
      ]);
      setPlanta(p); setPropuestas(q.propuestas); setError(null);
    } catch (e) { setError(e.message); }
    setCargando(false);
  }
  useEffect(() => { cargar(); }, []);

  async function resolver(id, decision, cantidad) {
    try {
      await postJSON("/api/oficina?action=resolver", { id, decision, cantidad });
      setPropuestas(ps => ps.filter(p => p.id !== id));
    } catch (e) { setError(e.message); }
  }

  async function correr() {
    setCargando(true);
    try { await postJSON("/api/oficina?action=correr", {}); await cargar(); }
    catch (e) { setError(e.message); setCargando(false); }
  }

  if (cargando && !planta) return <Spinner texto="Mirando qué hicieron los empleados…" />;

  const porArea = {};
  for (const a of planta?.agentes || []) (porArea[a.area] ||= []).push(a);

  return (
    <div className="flex flex-col gap-4">
      {error && <Card title="Algo falló"><p className="text-sm">{error}</p></Card>}

      <Card title="La planta" right={<BotonActualizar onClick={correr} cargando={cargando} />}>
        <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
          {Object.entries(porArea).map(([area, agentes]) => (
            <div key={area}>
              <div className="text-xs uppercase tracking-wide opacity-60 mb-1">{area}</div>
              <ul className="text-sm flex flex-col gap-1">
                {agentes.map(a => (
                  <li key={a.id} className="flex items-center justify-between gap-2">
                    <span className={a.estado === "vacante" ? "opacity-40" : ""}>{a.nombre}</span>
                    <span className="text-xs opacity-60">
                      {a.estado === "vacante" ? "vacante"
                        : a.estado === "con_error" ? "con error"
                        : `${a.pendientes} pendiente${a.pendientes === 1 ? "" : "s"}`}
                    </span>
                  </li>
                ))}
              </ul>
            </div>
          ))}
        </div>
      </Card>

      <Card title={`Para aprobar (${propuestas.length})`}>
        {propuestas.length === 0 && <p className="text-sm opacity-60">Nada pendiente.</p>}
        <ul className="flex flex-col gap-3">
          {propuestas.map(p => (
            <li key={p.id} className="rounded-lg border border-[var(--color-borde)] p-3">
              <div className="flex items-start justify-between gap-2">
                <div>
                  <div className="font-medium text-sm">{p.titulo}</div>
                  <div className="text-xs opacity-70 mt-1">{p.razonamiento}</div>
                </div>
                <span className="text-xs whitespace-nowrap opacity-60">{ESCALONES[p.escalon] || ""}</span>
              </div>
              <div className="flex flex-wrap items-center gap-2 mt-3 text-sm">
                <input type="number" defaultValue={p.accion?.cantidad} min="0"
                       className="w-20 rounded border border-[var(--color-borde)] bg-transparent px-2 py-1"
                       onChange={e => { p._cantidad = e.target.value; }} />
                <button className="rounded bg-[var(--color-dato)] px-3 py-1 text-white"
                        onClick={() => resolver(p.id, "aprobar", p._cantidad ?? p.accion?.cantidad)}>
                  Aprobar
                </button>
                {p.dirigida_a === "central" && (
                  <button className="rounded border border-[var(--color-borde)] px-3 py-1"
                          onClick={() => resolver(p.id, "sin-stock")}>
                    Central no tiene
                  </button>
                )}
                <button className="rounded border border-[var(--color-borde)] px-3 py-1"
                        onClick={() => resolver(p.id, "descartar")}>
                  Descartar
                </button>
                <button className="rounded border border-[var(--color-borde)] px-3 py-1 opacity-70"
                        onClick={() => resolver(p.id, "no-reponer-nunca")}>
                  No reponer nunca
                </button>
                <button className="text-xs underline opacity-70"
                        onClick={async () => setCalculo(await getJSON(`/api/oficina?action=calculo&id=${p.id}`))}>
                  Ver el cálculo
                </button>
              </div>
            </li>
          ))}
        </ul>
      </Card>

      {calculo && (
        <Card title="El cálculo" right={<button className="text-xs underline" onClick={() => setCalculo(null)}>cerrar</button>}>
          <pre className="text-xs overflow-auto">{JSON.stringify(calculo.calculo, null, 2)}</pre>
        </Card>
      )}
    </div>
  );
}
```

- [ ] **Paso 2: Enganchar la pantalla en `web/src/App.jsx`**

Tres cambios chicos:

1. El import, junto a los otros (línea 14):
```jsx
import Oficina from "./pages/Oficina.jsx";
```

2. En `NAV`, dentro de la sección `Operación`, después de Ventas:
```jsx
{ to: "/oficina", label: "Oficina", icon: "escritorio", soloAdmin: true },
```

3. En `TRAZOS`, un ícono de trazo de 20px como los demás:
```js
escritorio: "M4 10h16M5 10V7.5A1.5 1.5 0 0 1 6.5 6h11A1.5 1.5 0 0 1 19 7.5V10m-13 0v8m12-8v8M9 13h6",
```

4. En `Routes`, junto a las otras rutas de admin:
```jsx
<Route path="/oficina" element={user.rol === "admin" ? <Oficina /> : <Navigate to="/" replace />} />
```

- [ ] **Paso 3: Verificar en el navegador**

```bash
cd web && npm run dev
```

Con el preview abierto en `/oficina`:
- Los 22 escritorios aparecen agrupados por área, 21 en gris con "vacante".
- "Qué falta" muestra la cantidad de pendientes.
- Las propuestas listan título, razonamiento y el escalón.
- Cambiar la cantidad y aprobar: la propuesta desaparece de la lista.
- "Ver el cálculo" muestra el JSON con la velocidad, el stock y el corte.
- La consola del navegador no tiene errores.

- [ ] **Paso 4: Commit**

```bash
git add web/src/pages/Oficina.jsx web/src/App.jsx
git commit -m "Oficina: la pantalla para operar los bots, fea a proposito"
```

---

## Tarea 10: Verificar si lo aprobado se cumplió

Lo que convierte las propuestas en un circuito cerrado: el bot revisa sus propias órdenes firmadas.

**Files:**
- Modificar: `lib/oficina.js` (sumar `verificarCumplimiento`)
- Modificar: `lib/agentes/produccion/que-falta.js` (llamarla al final de `analizar`)
- Test: `test/oficina-motor.test.js` (sumar un bloque)

**Interfaces:**
- Produce: `verificarOrdenes(aprobadas, { cortes, stock, hoy, diasDeGracia }) -> { cumplidas, incumplidas }` (**pura**)

- [ ] **Paso 1: Escribir el test que falla**

Agregar a `test/oficina-motor.test.js`:

```js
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
```

- [ ] **Paso 2: Correr el test y ver que falla**

Run: `npm test`
Expected: FAIL — `verificarOrdenes is not a function`

- [ ] **Paso 3: Implementar en `lib/oficina.js`**

```js
// Revisa las órdenes ya firmadas. Lo importante es la última regla: sin fuente
// de verdad no se marca nada. Un bot que avisa "esto no se hizo" porque no pudo
// leer la base es un bot al que se le deja de creer, y después no se le cree
// tampoco cuando tiene razón.
const DIAS_DE_GRACIA = 10;

function verificarOrdenes(aprobadas, { cortes, stock, hoy, diasDeGracia = DIAS_DE_GRACIA }) {
  const cumplidas = [], incumplidas = [];
  const stockDe = (sku, talle, local) => (stock || []).reduce((a, s) =>
    a + (s.sku === sku && s.talle === talle && s.local === local ? Number(s.cantidad) || 0 : 0), 0);

  for (const o of aprobadas) {
    const desde = String(o.resuelta_en).slice(0, 10);
    const edad = Math.round((Date.parse(hoy) - Date.parse(desde)) / 86400000);

    if (o.accion?.tipo === "cortar") {
      if (cortes == null) continue;                       // sin dato, callarse
      const hubo = cortes.some(c => c.familia === (o.accion.familia || o.calculo?.familia)
                                 && Date.parse(c.fecha) >= Date.parse(desde));
      if (hubo) { cumplidas.push(o); continue; }
    } else if (o.accion?.tipo === "mover" || o.accion?.tipo === "enviar") {
      if (stock == null) continue;
      const antes = Number(o.calculo?.enLocal) || 0;
      const ahora = stockDe(o.accion.sku, o.accion.talle, o.accion.hasta);
      if (ahora > antes) { cumplidas.push(o); continue; }
    } else {
      continue;                                           // 'avisar' no se verifica
    }
    if (edad > diasDeGracia) incumplidas.push(o);
  }
  return { cumplidas, incumplidas };
}
```

Agregar `verificarOrdenes` y `DIAS_DE_GRACIA` a `module.exports`, y en `correrAgente`, después de persistir, marcar los estados:

```js
// Las órdenes firmadas se revisan en cada corrida: una que nadie ejecutó en diez
// días es una propuesta más, no un silencio.
if (modulo.verificar) {
  const aprobadas = await sql`SELECT id, accion, calculo, resuelta_en::text FROM propuestas
                                WHERE agente = ${modulo.id} AND estado = 'aprobada'`;
  const { cumplidas, incumplidas } = await modulo.verificar({ sql, hoy, aprobadas });
  if (cumplidas.length)   await sql`UPDATE propuestas SET estado = 'cumplida'   WHERE id = ANY(${cumplidas.map(c => c.id)})`;
  if (incumplidas.length) await sql`UPDATE propuestas SET estado = 'incumplida' WHERE id = ANY(${incumplidas.map(c => c.id)})`;
}
```

- [ ] **Paso 4: Enganchar `verificar` en `lib/agentes/produccion/que-falta.js`**

```js
const { cortesDesde } = require("../../produccion");

// Las órdenes de cortar se verifican contra tussy-produccion a nivel familia:
// sin el puente producto↔molde no se puede ser más preciso, y confirmar "se
// cortaron remeras" ya alcanza para no volver a pedirlo.
async function verificar({ sql, hoy, aprobadas }) {
  // El require va ACÁ ADENTRO y no arriba a propósito. Hay un ciclo:
  // oficina.js → agentes/registro.js → este archivo → oficina.js. Hoy se
  // resuelve porque registro.js carga los módulos con un require diferido,
  // pero si alguien lo hace eager, arriba `verificarOrdenes` llegaría
  // `undefined` y la verificación dejaría de correr SIN TIRAR UN ERROR: las
  // órdenes incumplidas no se marcarían nunca y nadie se enteraría. Pedirlo
  // en el momento de usarlo saca el problema de raíz.
  const { verificarOrdenes } = require("../../oficina");
  if (!aprobadas.length) return { cumplidas: [], incumplidas: [] };
  const masVieja = aprobadas.reduce((a, o) => (String(o.resuelta_en) < a ? String(o.resuelta_en) : a), "9999").slice(0, 10);
  const c = await cortesDesde(masVieja);
  const [foto] = await sql`SELECT max(fecha)::text fecha FROM stock`;
  const stock = await sql`SELECT sku, talle, local, sum(cantidad)::float cantidad
                            FROM stock WHERE fecha = ${foto.fecha} AND local = ANY(${LOCALES})
                           GROUP BY 1, 2, 3`;
  return verificarOrdenes(aprobadas, { cortes: c.ok ? c.filas : null, stock, hoy });
}
```

Y sumar `verificar` al `module.exports` del agente.

- [ ] **Paso 5: Correr los tests y ver que pasan**

Run: `npm test`
Expected: PASS, todos los archivos.

- [ ] **Paso 6: Commit**

```bash
git add lib/oficina.js lib/agentes/produccion/que-falta.js test/oficina-motor.test.js
git commit -m "Oficina: el bot verifica sus propias ordenes firmadas"
```

---

## Tarea 11: La prosa del empleado (opcional, al final)

Hasta acá el `razonamiento` sale de una plantilla: determinista, gratis y probado por los tests. Esta tarea le da la voz del empleado sin dejarle tocar un número.

**Files:**
- Modificar: `lib/oficina.js`
- Test: `test/oficina-motor.test.js`

- [ ] **Paso 1: Escribir el test que falla**

```js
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
```

- [ ] **Paso 2: Correr el test y ver que falla**

Run: `npm test`
Expected: FAIL — `conPropuestaNarrada is not a function`

- [ ] **Paso 3: Implementar**

```js
// El modelo escribe la prosa, nunca los números. Esta función es el candado: se
// extraen todos los números del texto que devolvió y si alguno no está en el
// cálculo, el texto se tira y queda la plantilla. Un bot que redacta lindo y
// miente un número es peor que uno que redacta mal.
function conPropuestaNarrada(propuesta, texto) {
  const permitidos = new Set();
  const juntar = v => {
    if (v == null) return;
    if (typeof v === "number") { permitidos.add(redondeos(v)); return; }
    if (typeof v === "object") Object.values(v).forEach(juntar);
  };
  const redondeos = n => [n, Math.round(n), Math.round(n * 100) / 100].map(x => String(x)).join("|");
  juntar(propuesta.calculo);
  const todos = [...permitidos].join("|").split("|");
  const enTexto = String(texto || "").match(/\d+(?:[.,]\d+)?/g) || [];
  const ok = enTexto.every(n => todos.includes(n.replace(",", ".")) || todos.includes(n));
  return ok && texto ? { ...propuesta, razonamiento: texto } : propuesta;
}
```

- [ ] **Paso 4: Correr el test y ver que pasa**

Run: `npm test`
Expected: PASS.

- [ ] **Paso 5: Commit**

```bash
git add lib/oficina.js test/oficina-motor.test.js
git commit -m "Oficina: el modelo escribe la prosa y un candado le revisa los numeros"
```

---

## Cierre

- [ ] **Correr todo y revisar la rama**

```bash
npm test
```

Y contra los criterios de aceptación de la sección 10 del spec, uno por uno. Los que no se pueden probar con un test unitario y hay que mirar a mano:

- 2 — el cron dejó `ultima_corrida` al día (mirar la tabla después del primer día).
- 3 — ninguna propuesta menciona Tiendanube ni MercadoLibre (Tarea 5, paso 2).
- 19 — `tussy-produccion` tiene un usuario de **solo lectura**, no las credenciales de escritura de `.env.local` de ese proyecto. **Esto hay que crearlo antes de producción**; es lo único del plan que no es código.
- 20 — `grep -rn "INSERT\|UPDATE\|DELETE\|CREATE" lib/produccion.js` no devuelve nada.
