// El stock de CENTRAL, leído del Tussy ERP. SOLO LECTURA.
//
// Central es la que manda toda la mercadería a los locales. Vive en el Tussy ERP
// (public.locations + public.inventory), la misma base de la que lib/stock.js ya
// lee el stock de los cinco locales de venta — no en tussy-produccion, que es
// otro proyecto y otra base.
//
// POR QUÉ EL CODE SALE DE UNA ENV VAR Y NO DE UNA CONSTANTE: los cinco locales
// tienen code 'palermo', 'la-plata', 'dot', 'abasto' y 'cordoba'. El de central
// no se pudo verificar al escribir esto, así que sale de CENTRAL_ERP_CODE. NO se
// adivina por exclusión ("la ubicación que no es ninguno de los cinco"): si el
// ERP tiene además una fábrica, un depósito o un local cerrado, sumar su
// inventario daría un número creíble y equivocado, y el bot diría "central tiene
// 40" cuando no tiene ninguna. Mientras la var no esté, se devuelve filas: null
// —"no se pudo mirar"— y el agente deja que la pregunta la conteste una persona.
//
// `localesERP` está para poder leer la lista una vez desde producción y setear
// la var con el valor correcto.
const { cadenaConexionERP } = require("./erp");

async function consultar(sqlTexto, params, env) {
  if (!env.TUSSY_ERP_DATABASE_URL) {
    return { ok: false, rows: [], error: "falta TUSSY_ERP_DATABASE_URL" };
  }
  const { Client } = require("pg");
  const client = new Client({
    connectionString: cadenaConexionERP(env.TUSSY_ERP_DATABASE_URL),
    ssl: { rejectUnauthorized: false },   // el pooler de Supabase presenta su propio certificado
    connectionTimeoutMillis: 15000,
    statement_timeout: 30000,
    query_timeout: 30000,
    application_name: "tussy-app/oficina-central",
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

// Las ubicaciones del ERP con su inventario, para leer el code de central una vez.
async function localesERP(env = process.env) {
  const r = await consultar(`
    SELECT loc.code, loc.name,
           count(i.variant_id)::int variantes,
           coalesce(sum(i.quantity), 0)::int unidades
      FROM public.locations loc
      LEFT JOIN public.inventory i ON i.location_id = loc.id AND i.quantity > 0
     GROUP BY 1, 2 ORDER BY 4 DESC`, [], env);
  return { ok: r.ok, filas: r.rows, error: r.error };
}

// Lo que central tiene terminado, por sku y talle.
// filas = null significa "no se pudo mirar". filas = [] significa "no tiene nada".
// La diferencia manda: con null la propuesta se le pregunta a una persona, con
// [] se va derecho a cortar.
async function stockCentral(env = process.env) {
  if (!env.CENTRAL_ERP_CODE) {
    return { ok: false, filas: null, error: "falta CENTRAL_ERP_CODE (ver localesERP para el valor)" };
  }
  const r = await consultar(`
    SELECT pv.sku, pv.size talle, sum(i.quantity)::int cantidad
      FROM public.inventory i
      JOIN public.product_variants pv ON pv.id = i.variant_id
      JOIN public.locations loc       ON loc.id = i.location_id
     WHERE loc.code = $1 AND i.quantity > 0
     GROUP BY 1, 2`, [env.CENTRAL_ERP_CODE], env);
  if (!r.ok) return { ok: false, filas: null, error: r.error };
  return {
    ok: true,
    filas: r.rows.map(f => ({ sku: f.sku || "", talle: f.talle || "", cantidad: Number(f.cantidad) })),
    error: null,
  };
}

module.exports = { stockCentral, localesERP };
