// Qué deja cada venta, con todo lo que se lleva vender.
//
//   venta − mercadería − IVA − IIBB − impuesto al cheque − comisiones = lo que queda
//
// Criterios, para que coincida con el cierre mensual de Rentabilidad:
//
// · IVA: no es el porcentaje del precio a secas. El débito fiscal de la venta se
//   compensa con el crédito fiscal de la mercadería, así que lo que esta venta
//   genera de IVA es sobre el valor que agrega: precio − costo. (La posición que
//   se paga a fin de mes es todavía menor, porque también descuenta el crédito de
//   alquileres, pauta y servicios; ese crédito es de la estructura, no de la venta,
//   y la estructura no está en este cálculo.)
// · IIBB: alícuota efectiva sobre la venta, directamente atribuible.
// · Impuesto al cheque (Ley 25.413): 0,6% de lo que entra al banco. Se aplica solo
//   a los cobros por transferencia bancaria, que son los que caen directo en la
//   cuenta. El dinero que queda en MercadoPago no lo paga en el momento de la
//   venta (lo paga después, si se pasa al banco: eso es una decisión financiera,
//   no un costo de la venta). El efectivo no lo paga nunca.
// · Comisiones de MercadoPago: el costo real de la operación (incluye el recargo
//   por cuotas). Las retenciones de IIBB/SIRCREB no se suman: son pago a cuenta
//   del IIBB que ya está contado arriba. Una transferencia bancaria no paga
//   comisión de MP: no pasa por MP.
//
// Lo que queda es ANTES de alquileres, sueldos y pauta: es lo que deja la venta
// para bancar esa estructura.

const RET_CABA = 0.054, RET_PROV = 0.009;
// La cafetería está dentro del local de Palermo, o sea CABA. Hoy es inerte: la
// alícuota solo se aplica a los locales con fila en mix_pagos y la cafetería no
// tiene. Queda puesta para cuando la tenga.
const LOCALES_CABA = ["Abasto", "Dot", "Palermo", "Cafeteria Palermo"];
// El checkout online pasó de PagoNube a MercadoPago el 17-sep-2026. Antes de esa
// fecha las ventas de la web pagaban la comisión de PagoNube, bastante más cara.
const CORTE_CHECKOUT_MP = "2026-09-17";

// Costo de PagoNube por plan de cuotas (comisión + financiación, con IVA). Las
// órdenes de Tiendanube traen el gateway y las cuotas exactas, así que una venta
// vieja por PagoNube se puede costear con precisión en vez de estimarla.
const TASA_PAGONUBE = { 1: 0.064009, 2: 0.110473, 3: 0.132132, 6: 0.19481, 9: 0.24334, 12: 0.29214 };
// Tiendanube cobra 0,5% + IVA sobre toda transacción que NO pase por PagoNube:
// da igual si es transferencia o MercadoPago. Con PagoNube no se cobra aparte,
// ya está dentro de su tasa.
const COMISION_PLATAFORMA_TN = 0.005 * 1.21;

async function contextoRentabilidad(sql) {
  const [mp, mix, cfgRows, ivaReal, chequeReal] = await Promise.all([
    sql`SELECT local, (SUM(comision + financiacion) / NULLIF(SUM(monto), 0))::float AS pct
        FROM pagos_mp
        WHERE estado = 'approved' AND fecha >= CURRENT_DATE - 60 AND local IS NOT NULL
        GROUP BY local HAVING SUM(monto) > 0`,
    sql`SELECT DISTINCT ON (local) local, costo_pct::float AS pct
        FROM mix_pagos ORDER BY local, mes DESC`,
    sql`SELECT clave, valor FROM config_negocio`,
    sql`SELECT 1`,
    // Impuesto al cheque: lo que efectivamente debitó el banco sobre la venta
    sql`SELECT SUM(ABS(m.monto))::float AS cheque,
               (SELECT SUM(total)::float FROM ventas v
                WHERE v.fecha BETWEEN MIN(m.fecha) AND MAX(m.fecha) AND v.total > 0) AS venta
        FROM movimientos_banco m
        WHERE m.descripcion ILIKE '%25413%' AND m.fecha >= CURRENT_DATE - 90`,
  ]);

  const cfg = Object.fromEntries(cfgRows.map(c => [c.clave, Number(c.valor)]));

  const tasas = {};
  for (const m of mix) {
    const ret = LOCALES_CABA.includes(m.local) ? RET_CABA : RET_PROV;
    tasas[m.local] = { pct: Math.max(m.pct - ret, 0), origen: "estimada" };
  }
  for (const m of mp) tasas[m.local] = { pct: m.pct, origen: "mercadopago" };

  const cheque = chequeReal[0];
  // Tasa de PagoNube para las ventas online anteriores al cambio de checkout.
  const tasaOnlineVieja = mix.find(m => m.local === "Tiendanube")?.pct || null;
  // Alícuota de IVA de la venta. La indumentaria va al 10,5%, que es lo que la
  // app usa para los escenarios de producto (impuesto_producto_pct).
  const alicuota = cfg.impuesto_producto_pct || 0.21;
  return {
    tasas,
    alicuotaIva: alicuota,
    ivaOrigen: `${String(alicuota * 100).replace(".", ",")}% sobre el valor agregado`,
    iibbPct: cfg.iibb_pct || 0.0452,
    chequePct: cfg.imp_cheque_pct || 0.006,
    tasaOnlineVieja, corteCheckoutMp: CORTE_CHECKOUT_MP,
  };
}

// Arma el desglose de una operación ya agregada.
function margenDeOperacion(fila, ctx) {
  const total = Number(fila.total) || 0;
  const mercaderia = Math.round(Number(fila.mercaderia) || 0);
  // Débito de la venta menos el crédito de la mercadería: el IVA del valor agregado.
  const a = ctx.alicuotaIva;
  const iva = Math.max(Math.round(total * (a / (1 + a)) - mercaderia * a), 0);
  const iibb = Math.round(total * ctx.iibbPct);

  // Cada medio tiene su costo: la tarjeta y el QR pagan comisión de MP; la
  // transferencia no pasa por MP pero cae en el banco y paga impuesto al cheque;
  // el efectivo no paga nada de esto.
  const efectivo = Number(fila.efectivo || 0);
  const transferencia = Number(fila.transferencia || 0);
  const porMp = fila.electronico != null
    ? Math.max(Number(fila.electronico) - transferencia, 0)
    : (fila.efectivo != null ? 0 : total);

  const cheque = Math.round(transferencia * ctx.chequePct);
  const real = fila.financiero_real != null;

  // El canal online guarda con qué gateway se cobró y en cuántas cuotas, así que
  // su costo es exacto aunque el pago no haya pasado por MercadoPago.
  const gateway = fila.gateway || null;
  let comisiones, exacto = real;
  if (real) {
    // Pago de MercadoPago dentro de Tiendanube: su comisión más el 0,5% de la
    // plataforma por usar un gateway externo.
    const plataforma = fila.local === "Tiendanube" ? porMp * COMISION_PLATAFORMA_TN : 0;
    comisiones = Math.round(Number(fila.financiero_real) + plataforma);
  } else if (gateway === "pago-nube") {
    const cuotas = Number(fila.cuotas) || 1;
    comisiones = Math.round(porMp * (TASA_PAGONUBE[cuotas] ?? TASA_PAGONUBE[1]));
    exacto = true;
  } else if (gateway === "offline") {
    // La transferencia no paga gateway pero sí el 0,5% de la plataforma,
    // sobre el monto transferido (que no entra en porMp).
    comisiones = Math.round(transferencia * COMISION_PLATAFORMA_TN);
    exacto = true;
  } else if (gateway === "free") {
    comisiones = 0;
    exacto = true;
  } else if (gateway === "mercadolibre") {
    // MELI informa lo que se queda por cada venta: la comisión del canal
    // (sale_fee, que ya incluye el costo de las cuotas sin interés) más el
    // envío, que no se le cobra al comprador. No hay tasa que estimar: es el
    // número de ellos. Si todavía no se pudo traer el envío, el dato existe
    // pero no es completo y queda marcado como estimado.
    comisiones = Math.round(Number(fila.comision_canal) || 0);
    exacto = Boolean(fila.comision_canal_exacta);
  } else if (gateway === "mercado-pago") {
    // Sin el pago cruzado todavía: tasa medida de MercadoPago + el 0,5% de la plataforma.
    comisiones = Math.round(porMp * ((ctx.tasas.Tiendanube?.pct || 0) + COMISION_PLATAFORMA_TN));
  } else {
    // Point sin pago cruzado: la tasa real medida de la cuenta de ese local.
    const esOnlineViejo = fila.local === "Tiendanube" && ctx.tasaOnlineVieja
      && String(fila.fecha || "") < ctx.corteCheckoutMp;
    const tasa = esOnlineViejo ? ctx.tasaOnlineVieja : (ctx.tasas[fila.local]?.pct || 0);
    comisiones = Math.round(porMp * tasa);
    // Si no entró un peso por MercadoPago no hay nada que estimar: la comisión
    // es cero y es exacta. Marcarla como estimada ensuciaba la pantalla con
    // tickets de efectivo que no tienen ninguna incertidumbre.
    if (porMp === 0) exacto = true;
  }

  const impuestos = iva + iibb + cheque;
  const margen = total - mercaderia - impuestos - comisiones;
  return {
    mercaderia, iva, iibb, cheque, impuestos, comisiones,
    // se mantiene el nombre viejo para no romper lo que ya lo consume
    financiero: comisiones,
    margen,
    margen_pct: total ? Math.round(margen / total * 1000) / 10 : 0,
    financiero_real: exacto,
    origen_comision: real ? "mercadopago"
                     : gateway === "mercadolibre" ? "mercadolibre"
                     : gateway === "pago-nube" ? "pagonube"
                     : gateway === "offline" ? "transferencia"
                     : gateway === "free" ? "free"
                     : porMp === 0 ? "sin_cobro_electronico"
                     : "estimada",
    cuotas: fila.cuotas || null,
    medio: fila.medio_mp
      || (transferencia > 0 && !porMp ? "transferencia" : null)
      || (efectivo > 0 && !porMp && !transferencia ? "efectivo" : null),
    falta_costo: !!fila.falta_costo,
  };
}

// Compatibilidad con el nombre anterior
const tasasPorLocal = contextoRentabilidad;

module.exports = { contextoRentabilidad, tasasPorLocal, margenDeOperacion };
