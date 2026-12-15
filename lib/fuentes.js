const crypto = require("crypto");

// Fetchers de línea de venta desde las fuentes reales (Woo, Tiendanube, Dragonfish).
// Portados de apps_script_operaciones.gs para mantener paridad de números.
// Cada fetcher devuelve { ok, filas, error } — filas con shape:
//   { fecha, local, sistema, orden_id, producto, sku, color, talle, cantidad, precio_unit, total }
const { localCanonico } = require("./normalizar");
const { revisarAllowlist } = require("./tiendanube");

function diaSiguiente(fecha) {
  const [y, m, d] = fecha.split("-").map(Number);
  return new Date(Date.UTC(y, m - 1, d + 1)).toISOString().slice(0, 10);
}

// Cómo se cobró una venta. Los locales lo etiquetan distinto según el sistema:
// Woo usa "Chip and Pin" / "Dinero en efectivo" / "Cash"; Dragonfish, "ELECTRON"
// (tarjeta o QR) / "PESOS" (efectivo). Se normaliza a electronico | efectivo | otro.
function normalizarMedio(etiqueta) {
  const s = String(etiqueta || "").toUpperCase();
  if (/ELECTRON|CHIP|TARJET|DEBIT|CREDIT|QR|MERCADO ?PAGO|POINT|VISA|MASTER|POSNET|PAYWAY|TRANSFEREN/.test(s)) return "electronico";
  if (/EFECTIVO|CASH|PESOS|CONTADO/.test(s)) return "efectivo";
  return "otro";
}

// "HH:MM" en hora Argentina a partir de un ISO/epoch (o null)
function horaArg(fechaISOoTs) {
  if (!fechaISOoTs) return null;
  const d = typeof fechaISOoTs === "number" ? new Date(fechaISOoTs) : new Date(fechaISOoTs);
  if (isNaN(d)) return null;
  return new Date(d.getTime() - 3 * 3600 * 1000).toISOString().slice(11, 16);
}

// ─── WooCommerce (Palermo, La Plata) ────────────────────────────────────────

// Palermo y La Plata dejaron WooCommerce en esta fecha y pasaron al Tussy ERP,
// que entra por webhook. Para días posteriores Woo NO es fuente: Palermo contesta
// vacío y el dominio de La Plata ya no existe. Pedirle igual y escribir el
// resultado pisa las ventas que mandó el ERP.
// Vive acá, al lado de wooLocales, para que no haya dos copias: la ingesta y el
// backfill tienen que decidir lo mismo.
// Cada local que pasó al Tussy ERP, con la fecha desde la que el ERP es su
// ÚNICA fuente. Antes de esa fecha manda la fuente vieja (Woo o Dragonfish);
// desde esa fecha pedirle a la vieja y escribir el resultado duplica o pisa lo
// que mandó el webhook. Palermo y La Plata dejaron Woo el 19-ago-2026; Dot y
// Abasto dejaron Dragonfish el 19-nov-2026 (ese día Dragonfish ya devolvía cero,
// así que el corte es limpio). Córdoba fue el último, el 20-nov-2026.
const ERP_DESDE_POR_LOCAL = {
  "Palermo":  "2026-08-19",
  "La Plata": "2026-08-19",
  "Dot":      "2026-11-19",
  "Abasto":   "2026-11-19",
  // Córdoba pasó el 20-nov-2026: su primera venta por el ERP, el día siguiente a
  // su última factura de Dragonfish. Con esto no queda ningún local en Dragonfish.
  "Córdoba":  "2026-11-20",
};

// El corte de WooCommerce, que es el de Palermo y La Plata.
const ERP_DESDE = ERP_DESDE_POR_LOCAL["Palermo"];

// ¿Ese día ese local ya salía del ERP? Lo usan la ingesta, el backfill y el
// stock para no volver a preguntarle a la fuente que el local dejó de usar.
function enERP(local, fecha) {
  const nombre = localCanonico(typeof local === "string" ? local : local && local.nombre);
  const desde = ERP_DESDE_POR_LOCAL[nombre];
  return Boolean(desde) && String(fecha) >= desde;
}

// Desde qué día cada fuente de PULL tiene historia propia, medido contra su API.
// Pedirle un día anterior es una ida y vuelta a vacío: con Dragonfish son cientos
// de páginas por local antes de llegar al rango, y con un local dado de baja son
// 365 errores en sync_estado que tapan los errores de verdad.
// La Plata es el caso raro: se dio de baja el dominio de wnpower y con él la base
// de Woo, así que no tiene fuente vieja y su historia arranca el día del pase al
// ERP. Ponerla acá es lo que evita que se le siga preguntando a un dominio muerto.
const FUENTE_DESDE = {
  "Palermo":      "2023-07-07",   // Woo: su primera orden
  "La Plata":     "2026-08-19",   // Woo perdido: sólo existe lo que entró por el ERP
  "Tiendanube":   "2024-05-14",   // la tienda abrió ese día a las 15:33
  "MercadoLibre": "2026-10-20",
  "Dot":          "2025-07-25",   // Dragonfish: su primera factura
  "Abasto":       "2025-11-06",
  "Córdoba":      "2025-12-02",
};

// ¿Tiene sentido pedirle a la fuente vieja de `local` el día `fecha`?
function fuenteTieneHistoria(local, fecha) {
  const nombre = localCanonico(typeof local === "string" ? local : local && local.nombre);
  const desde = FUENTE_DESDE[nombre];
  return !desde || String(fecha) >= desde;
}

function wooLocales(env = process.env) {
  return [
    { nombre: "Palermo",  url: env.WOO_PALERMO_URL, key: env.WOO_PALERMO_KEY, secret: env.WOO_PALERMO_SECRET },
    { nombre: "La Plata", url: env.WOO_LAPLATA_URL, key: env.WOO_LAPLATA_KEY, secret: env.WOO_LAPLATA_SECRET },
  ].filter(l => l.url && l.key && l.secret);
}

async function fetchWooDia(local, fecha) {
  const auth = Buffer.from(`${local.key}:${local.secret}`).toString("base64");
  const filas = [];
  const cobros = [];
  let page = 1;
  try {
    while (true) {
      const url = `${local.url}/wp-json/wc/v3/orders?status=completed,processing` +
        `&after=${fecha}T03:00:00Z&before=${diaSiguiente(fecha)}T02:59:59Z&per_page=100&page=${page}`;
      const r = await fetch(url, {
        headers: { Authorization: `Basic ${auth}` },
        signal: AbortSignal.timeout(30000),
      });
      if (!r.ok) return { ok: false, filas: [], error: `HTTP ${r.status} en página ${page}` };
      const orders = await r.json();
      if (!Array.isArray(orders) || orders.length === 0) break;

      for (const order of orders) {
        // Woo guarda un solo medio por orden (payment_method_title)
        const etiqueta = order.payment_method_title || order.payment_method || "";
        const totalOrden = parseFloat(order.total || 0);
        if (totalOrden) {
          cobros.push({
            fecha, local: local.nombre, orden_id: String(order.id), item: 1,
            medio: normalizarMedio(etiqueta), detalle: etiqueta || null, monto: totalOrden,
          });
        }
        for (const item of order.line_items || []) {
          let color = "", talle = "";
          for (const m of item.meta_data || []) {
            const k = (m.key || "").toLowerCase();
            const v = String(m.value || "");
            if (k === "color" || k === "colour" || k === "pa_color") color = v;
            else if (k === "talle" || k === "size" || k === "pa_talle" || k === "pa_size" || k === "talla") talle = v;
            else if (k === "atributo_1" || k === "attribute_pa_color") color = color || v;
            else if (k === "atributo_2" || k === "attribute_pa_talle") talle = talle || v;
          }
          if (!color && !talle && item.name) {
            const partes = item.name.split(" - ");
            if (partes.length >= 2) talle = partes[partes.length - 1].trim();
          }
          const qty = parseInt(item.quantity || 1);
          const precioUnit = qty > 0 ? parseFloat(item.total || 0) / qty : 0;
          filas.push({
            fecha, local: local.nombre, sistema: "WooCommerce",
            orden_id: String(order.id),
            hora: horaArg(order.date_created_gmt ? order.date_created_gmt + "Z" : null),
            producto: item.name || "", sku: item.sku || "", color, talle,
            cantidad: qty, precio_unit: Math.round(precioUnit),
            total: parseFloat(item.total || 0),
          });
        }
      }
      if (orders.length < 100) break;
      page++;
    }
    return { ok: true, filas, cobros, error: null };
  } catch (e) {
    return { ok: false, filas: [], cobros: [], error: e.message };
  }
}

// ─── Tiendanube ─────────────────────────────────────────────────────────────

async function fetchTNDia(fecha, env = process.env) {
  const token = env.TN_ACCESS_TOKEN, userId = env.TN_USER_ID;
  if (!token || !userId) return { ok: false, filas: [], error: "sin credenciales TN" };
  const filas = [];
  const cobrosTN = [];
  const clientesTN = [];
  let page = 1;
  const inicioUTC = `${fecha}T03:00:00+0000`;
  const finUTC = `${diaSiguiente(fecha)}T02:59:59+0000`;
  try {
    while (true) {
      const url = `https://api.tiendanube.com/v1/${userId}/orders` +
        `?created_at_min=${inicioUTC}&created_at_max=${finUTC}&per_page=200&page=${page}`;
      const r = await fetch(url, {
        headers: { Authentication: `bearer ${token}`, "User-Agent": "TussyApp/1.0" },
        signal: AbortSignal.timeout(30000),
      });
      revisarAllowlist(r, "ingesta de pedidos del día");
      // TN devuelve 404 cuando la página está fuera de rango
      if (r.status === 404) break;
      if (!r.ok) return { ok: false, filas: [], error: `HTTP ${r.status} en página ${page}` };
      const orders = await r.json();
      if (!Array.isArray(orders) || orders.length === 0) break;

      for (const order of orders) {
        const orderStatus = String(order.status || "").toLowerCase();
        const paymentStatus = String(order.payment_status || "").toLowerCase();
        if (orderStatus === "cancelled") continue;
        if (!["paid", "partially_paid"].includes(paymentStatus)) continue;

        const ordenId = String(order.id);
        const horaOrden = horaArg(order.created_at);
        // El canal online cobra siempre por medio electrónico (PagoNube, MercadoPago
        // o transferencia). El gateway y las cuotas son lo que después permite
        // calcular el costo real de cada venta sin depender del reporte mensual.
        cobrosTN.push({
          fecha, local: "Tiendanube", orden_id: ordenId, item: 1, medio: "electronico",
          detalle: order.gateway_name || order.gateway || "Online", monto: parseFloat(order.total || 0),
          gateway: order.gateway || null,
          cuotas: parseInt(order.payment_details?.installments) || 1,
        });
        // Cliente de la orden, para recompra/LTV. El token no expone customer.id,
        // pero el email de contacto identifica igual: se guarda solo un hash
        // (63 bits del SHA-256), nunca el email.
        let clienteId = order.customer?.id || null;
        if (!clienteId && order.contact_email) {
          const h = crypto.createHash("sha256").update(String(order.contact_email).trim().toLowerCase()).digest("hex");
          clienteId = BigInt("0x" + h.slice(0, 15)).toString();
        }
        clientesTN.push({
          orden_id: ordenId, cliente_id: clienteId,
          fecha, total: parseFloat(order.total || 0),
        });
        let subtotalProductos = 0;
        for (const item of order.products || []) {
          subtotalProductos += parseFloat(item.price || 0) * parseInt(item.quantity || 1);
        }
        const shipping = parseFloat(order.shipping_cost_customer || order.shipping_cost_owner || 0);
        const descuento = parseFloat(order.discount || 0) + parseFloat(order.discount_coupon || 0) + parseFloat(order.discount_gateway || 0);
        const totalOrden = parseFloat(order.total || 0);

        for (const item of order.products || []) {
          let color = "", talle = "";
          if (item.variant && item.variant.values) {
            item.variant.values.forEach((v, idx) => {
              const nombre = ((item.variant.attribute_names || [])[idx] || "").toLowerCase();
              const valor = String(v || "");
              if (nombre.includes("color") || nombre.includes("colour")) color = valor;
              else if (nombre.includes("talle") || nombre.includes("size") || nombre.includes("talla")) talle = valor;
              else if (idx === 0 && !color) color = valor;
              else if (idx === 1 && !talle) talle = valor;
            });
          }
          let nombreBase = item.name || "";
          if ((!color || !talle) && nombreBase.includes("(")) {
            const matchParen = nombreBase.match(/\(([^)]+)\)$/);
            if (matchParen) {
              const partes = matchParen[1].split(",").map(s => s.trim());
              if (!color && partes[0]) color = partes[0];
              if (!talle && partes[1]) talle = partes[1];
              nombreBase = nombreBase.replace(/\s*\([^)]+\)$/, "").trim();
            }
          }
          const qty = parseInt(item.quantity || 1);
          const precioUnit = parseFloat(item.price || 0);
          filas.push({
            fecha, local: "Tiendanube", sistema: "Tiendanube", orden_id: ordenId, hora: horaOrden,
            producto: nombreBase, sku: item.sku || "", color, talle,
            cantidad: qty, precio_unit: Math.round(precioUnit), total: Math.round(precioUnit * qty),
          });
        }

        if (shipping > 0) filas.push({ fecha, local: "Tiendanube", sistema: "Tiendanube", orden_id: ordenId, hora: horaOrden, producto: "ENVIO", sku: "", color: "", talle: "", cantidad: 1, precio_unit: Math.round(shipping), total: Math.round(shipping) });
        if (descuento > 0) filas.push({ fecha, local: "Tiendanube", sistema: "Tiendanube", orden_id: ordenId, hora: horaOrden, producto: "DESCUENTO", sku: "", color: "", talle: "", cantidad: 1, precio_unit: -Math.round(descuento), total: -Math.round(descuento) });
        const diferencia = totalOrden - (subtotalProductos + shipping - descuento);
        if (Math.abs(diferencia) > 1) filas.push({ fecha, local: "Tiendanube", sistema: "Tiendanube", orden_id: ordenId, hora: horaOrden, producto: "AJUSTE", sku: "", color: "", talle: "", cantidad: 1, precio_unit: Math.round(diferencia), total: Math.round(diferencia) });
      }
      if (orders.length < 200) break;
      page++;
    }
    return { ok: true, filas, cobros: cobrosTN, clientes: clientesTN, error: null };
  } catch (e) {
    return { ok: false, filas: [], error: e.message };
  }
}

// ─── Dragonfish (Dot, Abasto, Córdoba) ──────────────────────────────────────

function dfLocales(env = process.env) {
  return [
    { key: "dot",     nombre: "Dot",     url: env.DF_DOT_URL,     token: env.DF_JWTOKEN_DOT,     baseDatos: env.DF_BASE_DATOS_DOT || "DOT",         idCliente: env.DF_ID_CLIENTE_DOT || env.DF_ID_CLIENTE || "API" },
    { key: "abasto",  nombre: "Abasto",  url: env.DF_ABASTO_URL,  token: env.DF_JWTOKEN_ABASTO,  baseDatos: env.DF_BASE_DATOS_ABASTO || "ABASTO",   idCliente: env.DF_ID_CLIENTE_ABASTO || env.DF_ID_CLIENTE || "API" },
    { key: "cordoba", nombre: "Córdoba", url: env.DF_CORDOBA_URL, token: env.DF_JWTOKEN_CORDOBA, baseDatos: env.DF_BASE_DATOS_CORDOBA || "CORDOBA", idCliente: env.DF_ID_CLIENTE_CORDOBA || env.DF_ID_CLIENTE || "API" },
  ].filter(l => l.url && l.token);
}

// Día ARG de un timestamp epoch-ms (ARG = UTC-3)
function diaArgDeTs(ts) {
  return new Date(ts - 3 * 3600 * 1000).toISOString().slice(0, 10);
}

// Cobros de una factura Dragonfish: ValoresDetalle trae una línea por medio
// (una venta puede pagarse parte con ELECTRON y parte en PESOS).
function cobrosDeFactura(fac, fecha, localNombre) {
  const ordenId = `${fac.Letra || ""}${fac.PuntoDeVenta || ""}-${fac.Numero || ""}`;
  const valores = (fac.ValoresDetalle || [])
    .map((v, i) => ({ i, monto: parseFloat(v.Monto || 0), etiqueta: v.ValorDetalle || v.Valor || "" }))
    .filter(v => v.monto);
  if (!valores.length) return [];
  // El Monto del valor es lo que se le cobró a la tarjeta e incluye el recargo por
  // cuotas, así que suele superar el Total de la factura. Se prorratea para que la
  // suma de cobros sea igual a la venta y ambos lados comparen contra lo mismo.
  const totalFactura = parseFloat(fac.Total || 0);
  const sumaValores = valores.reduce((a, v) => a + v.monto, 0);
  const factor = totalFactura > 0 && sumaValores > 0 ? totalFactura / sumaValores : 1;
  return valores.map(v => ({
    fecha, local: localNombre, orden_id: ordenId, item: v.i + 1,
    medio: normalizarMedio(v.etiqueta), detalle: v.etiqueta || null,
    monto: Math.round(v.monto * factor * 100) / 100,
  }));
}

function filasDeFactura(fac, fecha, localNombre, ts) {
  const ordenId = `${fac.Letra || ""}${fac.PuntoDeVenta || ""}-${fac.Numero || ""}`;
  // La hora real está en InformacionAdicional.HoraAltaFW ("14:49:14", hora local);
  // el campo Fecha viene siempre a medianoche.
  const horaFW = fac.InformacionAdicional && fac.InformacionAdicional.HoraAltaFW;
  const hora = (horaFW && /^\d{2}:\d{2}/.test(horaFW)) ? horaFW.slice(0, 5) : (ts ? horaArg(ts) : null);
  const filas = (fac.FacturaDetalle || []).map(item => ({
    fecha, local: localNombre, sistema: "Dragonfish", orden_id: ordenId, hora,
    producto: item.ArticuloDetalle || "", sku: item.Articulo || "",
    color: item.ColorDetalle || "", talle: item.Talle || "",
    cantidad: parseInt(item.Cantidad || 1),
    precio_unit: Math.round(parseFloat(item.Precio || 0)),
    total: Math.round(parseFloat(item.Monto || item.Precio || 0)),
  }));
  // Los items vienen a precio pleno; el Total de la factura ya tiene aplicados
  // descuentos/recargos a nivel comprobante. Agregamos una línea por la
  // diferencia para que la suma de líneas == facturación real (fac.Total).
  const totalFactura = parseFloat(fac.Total || 0);
  const sumItems = filas.reduce((a, f) => a + f.total, 0);
  const diff = Math.round(totalFactura - sumItems);
  if (Math.abs(diff) > 1) {
    filas.push({
      fecha, local: localNombre, sistema: "Dragonfish", orden_id: ordenId, hora,
      producto: diff < 0 ? "DESCUENTO" : "AJUSTE", sku: "", color: "", talle: "",
      cantidad: 1, precio_unit: diff, total: diff,
    });
  }
  return filas;
}

// Recorre Facturaagrupada de más nueva a más vieja, agrupando por día ARG,
// hasta pasar `desde`. Devuelve { ok, porDia: {fecha: filas[]}, error }.
// Un solo sweep sirve para un rango completo (eficiente para backfill).
// Una página de facturas, con reintentos: los servers de los locales son lentos
// y a veces cortan. Córdoba además devuelve 530 seguido (Cloudflare del lado de
// ellos), que se recupera solo al reintentar.
async function pedirPaginaDF(local, page, sort) {
  const qs = new URLSearchParams({ limit: "50", page: String(page), sort }).toString();
  let lastErr = null;
  for (let intento = 1; intento <= 3; intento++) {
    try {
      const r = await fetch(`${local.url}/api.Dragonfish/Facturaagrupada/?${qs}`, {
        headers: {
          "Content-Type": "application/json",
          "idCliente": local.idCliente,
          "Authorization": local.token,
          "BaseDeDatos": local.baseDatos,
        },
        signal: AbortSignal.timeout(45000),
      });
      if (r.ok) {
        const data = await r.json();
        return { ok: true, filas: Array.isArray(data) ? data : (data.Resultados || []) };
      }
      lastErr = `HTTP ${r.status}`;
    } catch (e) {
      lastErr = e.message;
    }
    if (intento < 3) await new Promise(res => setTimeout(res, 3000 * intento));
  }
  return { ok: false, filas: [], error: lastErr };
}

const tsDeFactura = fac => {
  const m = String(fac.Fecha || "").match(/\/Date\((\d+)/);
  return m ? parseInt(m[1]) : null;
};

// Dragonfish no sabe filtrar por fecha: sólo ordena y pagina. Pedir de la más
// nueva hacia atrás es lo correcto para el día en curso y los últimos días, que
// es lo único que miran los crons. Pero para un rango viejo obliga a recorrer
// todas las facturas intermedias: traer enero desde el final son cientos de
// páginas por local.
//
// La API acepta `sort=Fecha` ascendente y cualquier número de página, así que
// para rangos viejos se ubica por bisección la página donde empieza el rango y
// se lee hacia adelante. El umbral es generoso a propósito: con que el rango
// pedido sea reciente, se usa el camino de siempre.
const DIAS_PARA_BARRER_DESDE_EL_PRINCIPIO = 60;

async function fetchDFRango(local, desde, hasta) {
  const tsInicio = new Date(`${desde}T03:00:00Z`).getTime();
  const tsFin = new Date(`${diaSiguiente(hasta)}T02:59:59Z`).getTime();
  const antiguedadDias = (Date.now() - tsInicio) / 86400000;
  const ascendente = antiguedadDias > DIAS_PARA_BARRER_DESDE_EL_PRINCIPIO;
  const porDia = {};
  const cobrosPorDia = {};

  const acumular = fac => {
    const ts = tsDeFactura(fac);
    if (ts === null || ts < tsInicio || ts > tsFin) return;
    const dia = diaArgDeTs(ts);
    if (!porDia[dia]) porDia[dia] = [];
    porDia[dia].push(...filasDeFactura(fac, dia, local.nombre, ts));
    if (!cobrosPorDia[dia]) cobrosPorDia[dia] = [];
    cobrosPorDia[dia].push(...cobrosDeFactura(fac, dia, local.nombre));
  };

  try {
    if (!ascendente) {
      for (let page = 1; ; page++) {
        const r = await pedirPaginaDF(local, page, "-Fecha");
        if (!r.ok) return { ok: false, porDia, cobrosPorDia, error: `${r.error} en página ${page} (3 intentos)` };
        if (!r.filas.length) break;
        let hayMasViejas = false;
        for (const fac of r.filas) {
          const ts = tsDeFactura(fac);
          if (ts === null) continue;
          if (ts < tsInicio) { hayMasViejas = true; continue; }
          acumular(fac);
        }
        if (r.filas.length < 50 || hayMasViejas) break;
      }
      return { ok: true, porDia, cobrosPorDia, error: null };
    }

    // Bisección: la primera página cuya última factura ya entró en el rango.
    let alta = 1;
    while (true) {
      const r = await pedirPaginaDF(local, alta, "Fecha");
      if (!r.ok) return { ok: false, porDia, cobrosPorDia, error: `${r.error} buscando página ${alta}` };
      if (!r.filas.length) break;
      const ultima = tsDeFactura(r.filas[r.filas.length - 1]);
      if (ultima !== null && ultima >= tsInicio) break;
      if (alta > 4096) break;              // cortafuegos: la tienda no tiene tanta historia
      alta *= 2;
    }
    let baja = Math.max(1, Math.floor(alta / 2)), primera = alta;
    while (baja <= alta) {
      const medio = Math.floor((baja + alta) / 2);
      const r = await pedirPaginaDF(local, medio, "Fecha");
      if (!r.ok) return { ok: false, porDia, cobrosPorDia, error: `${r.error} en bisección (página ${medio})` };
      if (!r.filas.length) { alta = medio - 1; continue; }
      const ultima = tsDeFactura(r.filas[r.filas.length - 1]);
      if (ultima !== null && ultima < tsInicio) baja = medio + 1;
      else { primera = medio; alta = medio - 1; }
    }

    for (let page = primera; ; page++) {
      const r = await pedirPaginaDF(local, page, "Fecha");
      if (!r.ok) return { ok: false, porDia, cobrosPorDia, error: `${r.error} en página ${page} (3 intentos)` };
      if (!r.filas.length) break;
      let pasamos = false;
      for (const fac of r.filas) {
        const ts = tsDeFactura(fac);
        if (ts === null) continue;
        if (ts > tsFin) { pasamos = true; continue; }
        acumular(fac);
      }
      if (r.filas.length < 50 || pasamos) break;
    }
    return { ok: true, porDia, cobrosPorDia, error: null };
  } catch (e) {
    return { ok: false, porDia, cobrosPorDia, error: e.message };
  }
}

// Un solo día (para el cron de ingesta)
async function fetchDFDia(local, fecha) {
  const r = await fetchDFRango(local, fecha, fecha);
  return { ok: r.ok, filas: r.porDia[fecha] || [], cobros: (r.cobrosPorDia || {})[fecha] || [], error: r.error };
}

// ─── Mercado Libre ──────────────────────────────────────────────────────────
//
// MELI entra como un canal más, al lado de Tiendanube. La cuenta se conecta por
// OAuth desde api/meli.js, que es el único módulo que toca el access_token: lo
// refresca solo cuando le quedan menos de 10 minutos. Por eso el require va
// adentro de la función y no arriba — así la ingesta no arrastra ese módulo (ni
// su cliente de base) cuando MELI no está en juego.
//
// Tres diferencias con Tiendanube que conviene tener presentes:
//  · El envío no se le cobra al comprador: total_amount es igual a la suma de
//    los ítems, así que no hay línea de ENVIO como en TN.
//  · Un mismo pedido puede pagarse con varios medios a la vez (dinero en cuenta
//    más crédito del consumidor, por ejemplo). Cada uno entra como un cobro.
//  · Pedidos distintos pueden compartir envío (un "pack"). Son ventas separadas
//    igual: se cuentan por id de pedido, nunca por envío.
async function fetchMeliDia(fecha) {
  let token;
  try {
    ({ tokenValido: token } = require("../api/meli"));
    token = await token();
  } catch (e) {
    return { ok: false, filas: [], error: `MELI sin conectar: ${e.message}` };
  }
  const auth = { Authorization: `Bearer ${token}` };
  const filas = [], cobros = [];
  try {
    const me = await fetch("https://api.mercadolibre.com/users/me", { headers: auth, signal: AbortSignal.timeout(30000) });
    if (!me.ok) return { ok: false, filas: [], error: `HTTP ${me.status} pidiendo la cuenta` };
    const seller = (await me.json()).id;

    // El día argentino, que es como se guarda todo lo demás.
    const desde = `${fecha}T00:00:00.000-03:00`;
    const hasta = `${fecha}T23:59:59.999-03:00`;
    const pedidos = [];
    for (let offset = 0; ; offset += 50) {
      const url = `https://api.mercadolibre.com/orders/search?seller=${seller}` +
        `&order.date_created.from=${encodeURIComponent(desde)}` +
        `&order.date_created.to=${encodeURIComponent(hasta)}` +
        `&sort=date_asc&limit=50&offset=${offset}`;
      const r = await fetch(url, { headers: auth, signal: AbortSignal.timeout(30000) });
      if (!r.ok) return { ok: false, filas: [], error: `HTTP ${r.status} en offset ${offset}` };
      const j = await r.json();
      const lote = j.results || [];
      if (!lote.length) break;
      pedidos.push(...lote);
      if (pedidos.length >= (j.paging?.total ?? pedidos.length)) break;
    }

    // ── Lo que MELI se queda de cada venta ────────────────────────────────
    // Son dos cosas distintas y las dos las paga el vendedor:
    //   · la comisión del canal, que viene en order_items[].sale_fee. Es POR
    //     LÍNEA (no por unidad) y ya incluye el costo de ofrecer cuotas sin
    //     interés (financing_add_on_fee), que es la mitad del cargo.
    //   · el envío, que en MELI no se le cobra al comprador. Está en
    //     /shipments/{id}/costs → senders[0].cost, ya neto del 50% OFF.
    // El envío se cobra UNA vez por envío, y dos pedidos de un mismo pack lo
    // comparten: se prorratea por monto para que el margen por pedido no quede
    // todo cargado al primero.
    const pagos = pedidos.filter(o => ["paid", "partially_paid"].includes(String(o.status || "").toLowerCase()));
    const porEnvio = new Map();
    for (const o of pagos) {
      const id = o.shipping?.id ? String(o.shipping.id) : null;
      if (!id) continue;
      if (!porEnvio.has(id)) porEnvio.set(id, []);
      porEnvio.get(id).push(o);
    }
    const costoEnvio = new Map();
    const ids = [...porEnvio.keys()];
    const CONCURRENCIA = 5;
    await Promise.all(Array.from({ length: Math.min(CONCURRENCIA, ids.length) }, async () => {
      while (ids.length) {
        const id = ids.shift();
        try {
          const r = await fetch(`https://api.mercadolibre.com/shipments/${id}/costs`,
            { headers: auth, signal: AbortSignal.timeout(20000) });
          if (!r.ok) continue;                       // sin dato: queda en 0 y la comisión se marca estimada
          const d = await r.json();
          const c = Number(d?.senders?.[0]?.cost);
          if (Number.isFinite(c)) costoEnvio.set(id, c);
        } catch { /* idem: el envío no frena la ingesta de la venta */ }
      }
    }));

    for (const o of pedidos) {
      const estado = String(o.status || "").toLowerCase();
      if (!["paid", "partially_paid"].includes(estado)) continue;

      const ordenId = String(o.id);
      const hora = horaArg(o.date_created);
      let suma = 0;

      for (const it of o.order_items || []) {
        const attrs = it.item?.variation_attributes || [];
        const buscar = claves => {
          const a = attrs.find(x => claves.some(k => String(x.name || "").toLowerCase().includes(k)));
          return a ? String(a.value_name || "") : "";
        };
        const cantidad = Number(it.quantity) || 1;
        const unit = Number(it.unit_price) || 0;
        suma += unit * cantidad;
        filas.push({
          fecha, local: "MercadoLibre", sistema: "MercadoLibre", orden_id: ordenId, hora,
          producto: it.item?.title || "",
          sku: it.item?.seller_sku || it.item?.seller_custom_field || "",
          color: buscar(["color", "colour"]),
          talle: buscar(["talle", "size", "talla"]),
          cantidad, precio_unit: Math.round(unit), total: Math.round(unit * cantidad),
        });
      }

      // Si el total del pedido no coincide con los ítems (cupón, bonificación),
      // la diferencia va aparte para que la suma del día cierre con MELI.
      const diferencia = (Number(o.total_amount) || 0) - suma;
      if (Math.abs(diferencia) > 1) {
        filas.push({
          fecha, local: "MercadoLibre", sistema: "MercadoLibre", orden_id: ordenId, hora,
          producto: "AJUSTE", sku: "", color: "", talle: "",
          cantidad: 1, precio_unit: Math.round(diferencia), total: Math.round(diferencia),
        });
      }

      // Comisión del canal + la parte del envío que le toca a este pedido.
      const comisionML = (o.order_items || [])
        .reduce((s, it) => s + (Number(it.sale_fee) || 0), 0);
      const envioId = o.shipping?.id ? String(o.shipping.id) : null;
      const hermanos = envioId ? (porEnvio.get(envioId) || [o]) : [o];
      const totalPack = hermanos.reduce((s, x) => s + (Number(x.total_amount) || 0), 0);
      const envioTotal = envioId ? (costoEnvio.get(envioId) ?? 0) : 0;
      const envioParte = totalPack > 0
        ? envioTotal * ((Number(o.total_amount) || 0) / totalPack)
        : envioTotal / hermanos.length;
      // Si el envío no se pudo traer, la comisión queda incompleta: se guarda
      // igual (es la parte grande) pero no se marca como exacta.
      const envioConocido = !envioId || costoEnvio.has(envioId);

      let item = 0;
      for (const p of o.payments || []) {
        if (String(p.status || "").toLowerCase() !== "approved") continue;
        cobros.push({
          fecha, local: "MercadoLibre", orden_id: ordenId, item: ++item, medio: "electronico",
          detalle: p.payment_method_id || p.payment_type || "MercadoLibre",
          monto: Number(p.transaction_amount) || 0,
          gateway: "mercadolibre",
          cuotas: parseInt(p.installments) || 1,
          // Va entera en el primer cobro del pedido: el margen se calcula por
          // orden, y repartirla entre pagos no agregaría nada.
          comision: item === 1 ? Math.round(comisionML + envioParte) : 0,
          comision_exacta: item === 1 ? (comisionML > 0 && envioConocido) : false,
        });
      }
    }
    return { ok: true, filas, cobros, error: null };
  } catch (e) {
    return { ok: false, filas: [], error: e.message };
  }
}

// Órdenes de Tiendanube MODIFICADAS desde una fecha, sin importar cuándo se
// crearon. Es la contraparte de fetchTNDia: esa pregunta "qué se vendió tal
// día", ésta pregunta "qué cambió". Marcar una transferencia como paga cuenta
// como cambio, que es justo lo que hay que detectar.
//
// Devuelve sólo lo necesario para decidir si hay que reprocesar un día; la
// línea de venta se arma después con fetchTNDia, que es el único lugar donde
// vive esa lógica.
async function fetchTNModificadas(desdeISO, env = process.env) {
  const token = env.TN_ACCESS_TOKEN, userId = env.TN_USER_ID;
  if (!token || !userId) return { ok: false, ordenes: [], error: "sin credenciales TN" };
  const ordenes = [];
  try {
    for (let page = 1; ; page++) {
      const url = `https://api.tiendanube.com/v1/${userId}/orders` +
        `?updated_at_min=${encodeURIComponent(desdeISO)}&per_page=200&page=${page}`;
      const r = await fetch(url, {
        headers: { Authentication: `bearer ${token}`, "User-Agent": "TussyApp/1.0" },
        signal: AbortSignal.timeout(30000),
      });
      revisarAllowlist(r, "pedidos actualizados");
      if (r.status === 404) break;   // igual que en fetchTNDia: página fuera de rango
      if (!r.ok) return { ok: false, ordenes: [], error: `HTTP ${r.status} en página ${page}` };
      const lote = await r.json();
      if (!Array.isArray(lote) || lote.length === 0) break;
      for (const o of lote) {
        ordenes.push({
          id: String(o.id),
          dia: diaArgDeISO(o.created_at),
          status: String(o.status || "").toLowerCase(),
          payment_status: String(o.payment_status || "").toLowerCase(),
        });
      }
      if (lote.length < 200) break;
    }
    return { ok: true, ordenes, error: null };
  } catch (e) {
    return { ok: false, ordenes: [], error: e.message };
  }
}

// El día argentino al que pertenece un timestamp ISO de Tiendanube.
function diaArgDeISO(iso) {
  return new Date(new Date(iso).getTime() - 3 * 3600 * 1000).toISOString().slice(0, 10);
}

module.exports = { ERP_DESDE, ERP_DESDE_POR_LOCAL, enERP, FUENTE_DESDE, fuenteTieneHistoria, wooLocales, dfLocales, fetchWooDia, fetchTNDia, fetchTNModificadas, fetchMeliDia, fetchDFDia, fetchDFRango, diaSiguiente, normalizarMedio };
