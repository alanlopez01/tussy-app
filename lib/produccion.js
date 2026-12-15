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

// Las dos bases nombran las familias distinto, y hay que normalizarlas de forma
// DISTINTA. Usar una sola función para los dos lados deja afuera dos de las diez
// familias —"Pantalón" daría PANTALÓN y "Crop top" daría CROP— y el efecto es
// que los pantalones y los croptops quedan marcados como "no se producen" y no
// generan nunca una orden de corte. Falla en silencio.
const sinTildes = s => String(s || "").normalize("NFD").replace(/[\u0300-\u036f]/g, "");

// ERP: el producto comercial completo, la familia es la primera palabra.
//   "PANTALÓN CARGO" → PANTALON
const familiaDeProducto = s => sinTildes(s).trim().toUpperCase().split(/\s+/)[0] || "";

// tussy-produccion: tipos_prenda.nombre ES la familia, entera.
//   "Crop top" → CROPTOP     "Pantalón" → PANTALON
const familiaDeTipo = s => sinTildes(s).trim().toUpperCase().replace(/\s+/g, "") || "";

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
    SELECT tp.nombre familia, t.codigo talle, sum(ps.cantidad)::int cantidad
      FROM prendas_stock ps
      JOIN cortes_modelos cm ON cm.id = ps.corte_modelo_id
      JOIN modelos mo        ON mo.id = cm.modelo_id
      JOIN tipos_prenda tp   ON tp.id = mo.tipo_prenda_id
      JOIN talles t          ON t.id  = ps.talle_id
     WHERE ps.ubicacion_tipo = 'taller'
     GROUP BY 1, 2 HAVING sum(ps.cantidad) > 0`, [], env);
  return { ok: r.ok, filas: r.rows.map(f => ({ familia: familiaDeTipo(f.familia), talle: f.talle, cantidad: Number(f.cantidad) })), error: r.error };
}

// Mismo shape, ubicación 'disponible'. Ver la advertencia del encabezado: hoy
// este número no sirve para decidir. Existe para que el día que se registre la
// salida el agente solo tenga que empezar a creerle.
async function prendasEnCrudo(env = process.env) {
  const r = await consultar(`
    SELECT tp.nombre familia, t.codigo talle, sum(ps.cantidad)::int cantidad
      FROM prendas_stock ps
      JOIN cortes_modelos cm ON cm.id = ps.corte_modelo_id
      JOIN modelos mo        ON mo.id = cm.modelo_id
      JOIN tipos_prenda tp   ON tp.id = mo.tipo_prenda_id
      JOIN talles t          ON t.id  = ps.talle_id
     WHERE ps.ubicacion_tipo = 'disponible'
     GROUP BY 1, 2 HAVING sum(ps.cantidad) > 0`, [], env);
  return { ok: r.ok, filas: r.rows.map(f => ({ familia: familiaDeTipo(f.familia), talle: f.talle, cantidad: Number(f.cantidad) })), error: r.error };
}

// Las familias que efectivamente se producen. Lo que no está acá se compra
// (GORRA, BOLSO, MOCHILA, CARTERA, PIN) y no puede generar una orden de corte.
async function familiasConMolde(env = process.env) {
  const r = await consultar(
    `SELECT DISTINCT tp.nombre familia
       FROM modelos mo JOIN tipos_prenda tp ON tp.id = mo.tipo_prenda_id
      WHERE mo.activo`, [], env);
  return { ok: r.ok, familias: r.rows.map(f => familiaDeTipo(f.familia)), error: r.error };
}

// Cortes cerrados desde una fecha, para verificar si una orden aprobada se
// cumplió. Trae el TALLE: sin él, verificarOrdenes matcheaba solo por familia y
// cualquier corte de remeras marcaba cumplida cualquier orden de remera —y las
// remeras son el grueso del catálogo, con un corte cada pocos días.
//
// OJO con el ORDER BY: va `ORDER BY 2` y no `ORDER BY c.fecha`. Con el GROUP BY
// posicional, `c.fecha` sin castear no está en el grupo y Postgres rechaza la
// consulta entera con "column c.fecha must appear in the GROUP BY clause".
// Pasó: el error salía en `ok:false` y el consumidor lo leía como "no hay
// cortes", así que la verificación de órdenes no se habría hecho NUNCA y nadie
// se habría enterado. Cualquiera que toque esta consulta, mire `.ok`.
async function cortesDesde(fecha, env = process.env) {
  const r = await consultar(`
    SELECT c.numero::int corte, c.fecha::text fecha, tp.nombre familia, t.codigo talle,
           coalesce(sum(cp.cantidad), 0)::int cantidad
      FROM cortes c
      JOIN cortes_modelos cm ON cm.corte_id = c.id
      JOIN modelos mo        ON mo.id = cm.modelo_id
      JOIN tipos_prenda tp   ON tp.id = mo.tipo_prenda_id
      LEFT JOIN cortes_prendas cp ON cp.corte_modelo_id = cm.id
      LEFT JOIN talles t          ON t.id = cp.talle_id
     WHERE NOT c.anulado AND c.fecha >= $1
     GROUP BY 1, 2, 3, 4 ORDER BY 2`, [fecha], env);
  return { ok: r.ok, filas: r.rows.map(f => ({ ...f, familia: familiaDeTipo(f.familia),
                                               talle: f.talle || null, cantidad: Number(f.cantidad) })), error: r.error };
}

module.exports = {
  cadenaConexionProduccion, familiaDeProducto, familiaDeTipo,
  prendasEnTaller, prendasEnCrudo, familiasConMolde, cortesDesde,
};
