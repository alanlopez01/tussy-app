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
//   Acá el LEFT JOIN lo hace la escalera, que indexa el stock aparte y trata la
//   ausencia de fila como cero: el efecto es el mismo y queda en un solo lugar.
const { escalonar, duracionPorFamilia, LOCALES } = require("./escalera");
const { prendasEnTaller, prendasEnCrudo, familiasConMolde, cortesDesde } = require("../../produccion");
const { stockCentral } = require("../../erp-central");

const id = "produccion.que-falta";
const VENTANA_VELOCIDAD = 28;   // días

async function analizar(ctx) {
  const { sql, hoy } = ctx;
  const avisos = [];

  const [fotoRow] = await sql`SELECT max(fecha)::text fecha FROM stock`;
  const fechaFoto = fotoRow?.fecha || null;
  if (!fechaFoto) return { propuestas: [], avisos: ["la tabla stock está vacía"] };

  // QUÉ LOCALES ENTRARON EN LA FOTO, no solo de cuándo es. La ingesta escribe
  // local por local: si la fuente de uno falla, los otros cuatro igual escriben
  // con la fecha de hoy, max(fecha) da hoy, el atraso da cero y el inventario
  // entero del que falta se lee como ninguno. Son miles de unidades que
  // aparecerían como agotadas. api/metricas.js ya se cuida de lo mismo.
  const filasFoto = await sql`SELECT local, count(*)::int n FROM stock
                               WHERE fecha = ${fechaFoto}::date AND local = ANY(${LOCALES})
                               GROUP BY 1`;
  const localesFoto = filasFoto.filter(f => f.n > 0).map(f => f.local);
  const faltanEnFoto = LOCALES.filter(l => !localesFoto.includes(l));
  if (faltanEnFoto.length) {
    avisos.push(`la foto del ${fechaFoto} no tiene ${faltanEnFoto.join(", ")}: ` +
                `no se propone nada que dependa de "no queda en ningún local"`);
  }

  const [velocidad, stock, vidas, taller, crudo, familias, central, excluidos] = await Promise.all([
    // Velocidad por sku+talle+local. Las ventas tienen historia desde 2024, así
    // que este número es el sólido de los dos.
    sql`SELECT sku, talle, producto_norm AS producto, local,
               (sum(cantidad) / ${VENTANA_VELOCIDAD}::numeric)::float AS dia
          FROM ventas
         -- El ::int no es decorativo: sin él Postgres resuelve el parámetro
         -- como date, la resta da integer (date - date) y la comparación
         -- revienta con "operator does not exist: date >= integer".
         WHERE fecha >= ${hoy}::date - ${VENTANA_VELOCIDAD}::int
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
    stockCentral(),
    sql`SELECT accion->>'sku' sku, accion->>'talle' talle
          FROM propuestas
         WHERE agente = ${id} AND estado = 'descartada' AND nota = 'no-reponer-nunca'`,
  ]);

  if (!taller.ok) avisos.push(`sin dato de taller: ${taller.error}`);
  if (!familias.ok) avisos.push(`sin dato de familias que se producen: ${familias.error}`);
  if (!central.ok) avisos.push(`sin dato de central: ${central.error}`);
  // El umbral es el mismo que usa la escalera para mencionarlo en la prosa: si
  // cada propuesta dice "la foto es de hace un día", la pantalla de la planta no
  // puede mostrar el escritorio como si no pasara nada.
  if (Date.parse(hoy) - Date.parse(fechaFoto) >= 86400000) {
    avisos.push(`la foto de stock es del ${fechaFoto}, no de hoy`);
  }

  const propuestas = escalonar({
    velocidad, stock,
    // null, no []: "no se pudo mirar" no es "el taller está vacío". La escalera
    // se para y le pregunta a una persona en vez de ordenar un corte a ciegas.
    taller: taller.ok ? taller.filas : null,
    // El pool de 'disponible' todavía no es un stock (ver lib/produccion.js):
    // hasta que se registre la salida, el escalón 2 no se evalúa y lo contesta
    // una persona. `null` significa "sin dato", que no es lo mismo que "no hay".
    crudo: null,
    // Central: `filas` viene en null cuando no se pudo mirar, y la escalera lo
    // trata como "sin dato" — la propuesta nace en el escalón 1 con el corte ya
    // calculado, así rutearla después no recalcula nada.
    central: central.ok ? central.filas : null,
    familiasConMolde: familias.ok ? familias.familias : null,
    duracion: duracionPorFamilia(vidas),
    excluidos: excluidos.map(e => `${e.sku}|${e.talle}`),
    fechaFoto, hoy, localesFoto,
    piso: Number(ctx.config?.piso) || undefined,
  });

  return { propuestas, avisos };
}

// Las órdenes de cortar se verifican contra tussy-produccion a nivel familia:
// sin el puente producto↔molde no se puede ser más preciso, y confirmar "se
// cortaron remeras después de que se firmó" ya alcanza para no volver a pedirlo.
async function verificar({ sql, hoy, aprobadas }) {
  // El require va ACÁ ADENTRO y no arriba a propósito. Hay un ciclo:
  // oficina.js → agentes/registro.js → este archivo → oficina.js. Hoy se
  // resuelve porque registro.js carga los módulos con un require diferido, pero
  // si alguien lo hace eager, arriba `verificarOrdenes` llegaría undefined y la
  // verificación dejaría de correr SIN TIRAR UN ERROR: las órdenes incumplidas
  // no se marcarían nunca y nadie se enteraría. Pedirlo en el momento de usarlo
  // saca el problema de raíz.
  const { verificarOrdenes } = require("../../oficina");
  if (!aprobadas.length) return { cumplidas: [], incumplidas: [] };
  const masVieja = aprobadas.reduce(
    (a, o) => (String(o.resuelta_en) < a ? String(o.resuelta_en) : a), "9999").slice(0, 10);
  const c = await cortesDesde(masVieja);
  const [foto] = await sql`SELECT max(fecha)::text fecha FROM stock`;
  const stock = foto?.fecha
    ? await sql`SELECT sku, talle, local, sum(cantidad)::float cantidad
                  FROM stock WHERE fecha = ${foto.fecha}::date AND local = ANY(${LOCALES})
                 GROUP BY 1, 2, 3`
    : null;
  // `.ok` y no `.filas.length`: cortesDesde devuelve filas vacías tanto cuando
  // no hubo cortes como cuando la consulta falló, y confundirlos haría marcar
  // incumplida una orden que sí se ejecutó.
  return verificarOrdenes(aprobadas, { cortes: c.ok ? c.filas : null, stock, hoy });
}

module.exports = { id, area: "Producción", subArea: "Qué falta", nombre: "Qué falta", analizar, verificar, VENTANA_VELOCIDAD };
