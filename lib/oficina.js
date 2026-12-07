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
// `firmadas` son las claves que ya tienen una orden aprobada y todavía sin
// ejecutar. Tienen que bloquear la creación: el índice parcial de la base solo
// cubre las pendientes, así que al día siguiente —el stock sigue en cero porque
// un corte tarda semanas— la misma clave entraba como propuesta nueva y alguien
// firmaba la segunda orden sin ver la primera. Es el pedido duplicado, que el
// spec llama el error caro.
function diffPropuestas(pendientes, nuevas, firmadas = new Set()) {
  const vivas = new Set(nuevas.map(n => n.clave));
  const porClave = new Map(pendientes.map(p => [p.clave, p]));
  return {
    crear: nuevas.filter(n => !porClave.has(n.clave) && !firmadas.has(n.clave)),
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

// Revisa las órdenes ya firmadas. Lo importante es la última regla: sin fuente
// de verdad no se marca nada. Un bot que avisa "esto no se hizo" porque no pudo
// leer la base es un bot al que se le deja de creer, y después no se le cree
// tampoco cuando tiene razón.
const DIAS_DE_GRACIA = 10;

function verificarOrdenes(aprobadas, { cortes, stock, hoy, diasDeGracia = DIAS_DE_GRACIA }) {
  const cumplidas = [], incumplidas = [];
  // Con `local` en null suma la red entera. No es un caso raro: una propuesta de
  // red no tiene destino porque el problema es que no queda en NINGÚN local, y
  // buscar el stock de un local llamado null daría siempre 0 — la orden quedaría
  // incumplida a los diez días aunque central la hubiera repuesto de verdad.
  const stockDe = (sku, talle, local) => (stock || []).reduce((a, s) =>
    a + (s.sku === sku && s.talle === talle && (local == null || s.local === local)
         ? Number(s.cantidad) || 0 : 0), 0);

  for (const o of aprobadas) {
    const desde = String(o.resuelta_en).slice(0, 10);
    const edad = Math.round((Date.parse(hoy) - Date.parse(desde)) / 86400000);

    if (o.accion?.tipo === "cortar") {
      if (cortes == null) continue;                       // sin dato, callarse
      const fam = o.accion.familia || o.calculo?.familia;
      const talle = String(o.accion.talle ?? o.calculo?.talle ?? "").trim();
      const deLaFamilia = cortes.filter(c => c.familia === fam && Date.parse(c.fecha) >= Date.parse(desde));
      // Por familia Y talle. Las remeras son el grueso del catálogo y sale un
      // corte cada pocos días: matchear solo por familia marcaba cumplida casi
      // cualquier orden a los días, hubiera o no salido esa prenda, y la alarma
      // de los diez días no sonaba nunca para el escalón 4.
      const conTalle = deLaFamilia.filter(c => String(c.talle ?? "").trim() !== "");
      if (deLaFamilia.length && conTalle.length === 0) continue;   // no se puede cruzar: callarse
      if (conTalle.some(c => String(c.talle).trim() === talle)) { cumplidas.push(o); continue; }
    } else if (o.accion?.tipo === "mover" || o.accion?.tipo === "enviar") {
      if (stock == null) continue;
      // Contra lo que había cuando nació la propuesta: para una de red, lo que
      // había en la red; para una de un local, lo que había en ese local.
      const antes = o.accion.hasta == null
        ? (Number(o.calculo?.enRed) || 0)
        : (Number(o.calculo?.enLocal) || 0);
      const ahora = stockDe(o.accion.sku, o.accion.talle, o.accion.hasta);
      if (ahora > antes) { cumplidas.push(o); continue; }
    } else {
      continue;                                           // 'avisar' y 'revisar' no se verifican
    }
    if (edad > diasDeGracia) incumplidas.push(o);
  }
  return { cumplidas, incumplidas };
}

// Pura: cortar en lotes para que el INSERT sea uno por lote y no uno por fila.
// Con unnest los parámetros son ocho —uno por columna— sin importar cuántas
// filas vayan, así que el tope no lo pone el límite de Postgres sino el tamaño
// del pedido HTTP. 1000 es el mismo lote que usa la carga de comprobantes.
const FILAS_POR_INSERT = 1000;

function enLotes(items, tam = FILAS_POR_INSERT) {
  const lotes = [];
  for (let i = 0; i < items.length; i += tam) lotes.push(items.slice(i, i + tam));
  return lotes;
}

// Pura: las ocho columnas del INSERT, cada una como el array que recibe unnest.
// Las claves van en el orden en que las lista el INSERT.
//
// Cada columna tiene que tener una celda por propuesta. unnest con arrays de
// largo distinto no falla: rellena con NULL. Una columna corta no se ve como un
// error, se ve como filas escritas mal, y por eso el test mide los largos.
function columnasPropuestas(agente, lote) {
  return {
    agente:       lote.map(() => agente),
    clave:        lote.map(p => p.clave),
    titulo:       lote.map(p => p.titulo),
    razonamiento: lote.map(p => p.razonamiento),
    accion:       lote.map(p => JSON.stringify(p.accion)),
    calculo:      lote.map(p => JSON.stringify(p.calculo)),
    escalon:      lote.map(p => p.escalon ?? null),
    dirigidaA:    lote.map(p => p.dirigidaA ?? null),
  };
}

async function correrAgente(sql, modulo, { hoy = hoyAR() } = {}) {
  const t0 = Date.now();
  const [fila] = await sql`SELECT config FROM agentes WHERE id = ${modulo.id}`;
  try {
    const { propuestas, avisos } = await modulo.analizar({ sql, hoy, config: fila?.config || {} });
    const pendientes = await sql`SELECT id, clave, escalon FROM propuestas
                                  WHERE agente = ${modulo.id} AND estado = 'pendiente'`;
    const firmadas = await sql`SELECT clave FROM propuestas
                                 WHERE agente = ${modulo.id} AND estado = 'aprobada'`;
    const { crear, caducar } = diffPropuestas(pendientes, propuestas, new Set(firmadas.map(f => f.clave)));

    // Un INSERT por lote, no uno por propuesta. De a una, las 114 propuestas de
    // la corrida del 2026-12-07 eran 114 viajes de ida y vuelta a 49 ms: 5,6 s
    // de los 6,8 s que tardaba todo. El 80% del cron era latencia de red.
    //
    // ON CONFLICT DO NOTHING: si el cron se solapó con otra corrida, el índice
    // parcial propuestas_una_pendiente ya rechazó la gemela y no hay nada que
    // arreglar acá. Vale igual para dos filas del mismo INSERT.
    for (const lote of enLotes(crear)) {
      const c = columnasPropuestas(modulo.id, lote);
      await sql`INSERT INTO propuestas
          (agente, clave, titulo, razonamiento, accion, calculo, escalon, dirigida_a)
        SELECT * FROM unnest(
          ${c.agente}::text[], ${c.clave}::text[], ${c.titulo}::text[], ${c.razonamiento}::text[],
          ${c.accion}::jsonb[], ${c.calculo}::jsonb[], ${c.escalon}::int[], ${c.dirigidaA}::text[]
        ) AS x(agente, clave, titulo, razonamiento, accion, calculo, escalon, dirigida_a)
        ON CONFLICT DO NOTHING`;
    }
    if (caducar.length) {
      await sql`UPDATE propuestas SET estado = 'caducada', resuelta_en = now()
                 WHERE id = ANY(${caducar}) AND estado = 'pendiente'`;
    }

    // Las órdenes firmadas se revisan en cada corrida: una que nadie ejecutó en
    // diez días es una propuesta más, no un silencio.
    //
    // Y eso es literal: una 'aprobada' bloquea que la clave se vuelva a proponer
    // (ver diffPropuestas), pero 'incumplida' NO cuenta para el índice parcial
    // propuestas_una_pendiente, así que la corrida siguiente vuelve a proponer
    // el mismo problema y queda la fila vieja como registro de que se firmó y no
    // se hizo. Es a propósito —el faltante no se arregló solo— y es la razón de
    // que el bot insista en vez de callarse después de una orden ignorada.
    if (modulo.verificar) {
      const aprobadas = await sql`SELECT id, accion, calculo, resuelta_en::text FROM propuestas
                                    WHERE agente = ${modulo.id} AND estado = 'aprobada'`;
      const { cumplidas, incumplidas } = await modulo.verificar({ sql, hoy, aprobadas });
      if (cumplidas.length)   await sql`UPDATE propuestas SET estado = 'cumplida'   WHERE id = ANY(${cumplidas.map(c => c.id)})`;
      if (incumplidas.length) await sql`UPDATE propuestas SET estado = 'incumplida' WHERE id = ANY(${incumplidas.map(c => c.id)})`;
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

// El modelo escribe la prosa, nunca los números. Esta función es el candado: se
// extraen todos los números del texto que devolvió y si alguno no está en el
// cálculo, el texto se tira y queda la plantilla. Un bot que redacta lindo y
// miente un número es peor que uno que redacta mal.
//
// Solo cuentan los valores NUMÉRICOS del cálculo. El sku "50200" y el talle "2"
// son strings y quedan afuera a propósito: si contaran, el modelo podría
// escribir "quedan 2 unidades" y el 2 pasaría por venir del talle.
//
// Y una prosa sin un solo número tampoco pasa. No miente ninguna cifra porque no
// dice ninguna, pero reemplaza una plantilla que sí las mostraba y deja una
// propuesta que ya no se puede verificar de un vistazo.
function conPropuestaNarrada(propuesta, texto) {
  const permitidos = new Set();
  const redondeos = n => [n, Math.round(n), Math.round(n * 100) / 100].map(x => String(x)).join("|");
  const juntar = v => {
    if (v == null) return;
    if (typeof v === "number") { permitidos.add(redondeos(v)); return; }
    if (typeof v === "object") Object.values(v).forEach(juntar);
  };
  juntar(propuesta.calculo);
  const todos = [...permitidos].join("|").split("|");
  const enTexto = String(texto || "").match(/\d+(?:[.,]\d+)?/g) || [];
  if (!texto || enTexto.length === 0) return propuesta;
  const ok = enTexto.every(n => todos.includes(n.replace(",", ".")) || todos.includes(n));
  return ok ? { ...propuesta, razonamiento: texto } : propuesta;
}

// La planta: los 22 escritorios con cuántas propuestas pendientes tiene cada uno.
// El conteo va DENTRO de cada agente (`a.pendientes`) y no en un mapa aparte: la
// pantalla dibuja una grilla de escritorios y así cada fila ya trae su número.
async function planta(sql) {
  const agentes = await sql`SELECT a.*, count(p.id) FILTER (WHERE p.estado = 'pendiente')::int pendientes
                              FROM agentes a LEFT JOIN propuestas p ON p.agente = a.id
                             GROUP BY a.id ORDER BY a.area, a.sub_area`;
  return { agentes, total: AGENTES.length };
}

module.exports = { diffPropuestas, agruparLote, verificarOrdenes, conPropuestaNarrada, correrAgente, correrTodos,
                   resolverPropuesta, planta, hoyAR, DIAS_DE_GRACIA, enLotes, columnasPropuestas, FILAS_POR_INSERT };
