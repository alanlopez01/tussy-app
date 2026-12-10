// La escalera de "Qué falta". Pura: entra en filas, sale en propuestas.
//
// El disparador es siempre el mismo —un producto que se vende y no está en el
// local— y lo que cambia es la respuesta, según dónde esté la prenda:
//
//   0  otro local lo tiene parado        -> mover (via central)
//   1  hay que reponer desde central     -> avisar al encargado
//   2  hay crudo                         -> estampar y mandar   (enero)
//   3  ya está cortado y en taller       -> no pedir, avisar que viene
//   4  nada                              -> cortar
//
// Dos decisiones que conviene no deshacer sin leer el spec:
//
// · La propuesta nace en el escalón más profundo que se puede PROBAR con datos.
//   Cuando falta el dato de central, el escalón 1 es lo más profundo honesto, y
//   el cálculo del corte viaja igual en `calculo`: si central contesta "no hay",
//   rutear la propuesta no recalcula nada. Nadie pregunta dos veces.
//
// · MOVER es una pregunta de LOCAL; REPONER y CORTAR son preguntas de RED.
//   Si a Palermo le falta y Córdoba lo tiene parado, el problema es de Palermo y
//   la clave lleva el local. Pero si no queda ni una unidad en ninguno de los
//   cinco locales, el problema es de la red entera: una sola propuesta, con la
//   velocidad sumada de todos los locales que lo venden.
//
//   Esto NO es un detalle. Con la velocidad por local, verificado contra la base
//   el 2026-12-07: REMERA LIBERTY talle 2 —0,75/día en la red, cero unidades en
//   los cinco locales, el primer candidato a corte del spec— no generaba
//   propuesta, porque ningún local por separado llegaba al piso de 0,25. Y a los
//   que sí pasaban se les proponía cortar 15 cuando la red consume 37. Las dos
//   fallan sin avisar.
const { familiaDeProducto } = require("../../produccion");

const LOCALES = ["Abasto", "Dot", "Palermo", "La Plata", "Córdoba"];
const PISO_VELOCIDAD = 0.25;   // menos de una unidad cada cuatro días no mueve la aguja
const PARADO_MAX = 0.08;       // vender menos que esto es estar parado
const COBERTURA_MIN = 5;       // días de stock por debajo de los cuales hace falta
const DURACION_FALLBACK = 50;  // días, si no hay medición para la familia

const k = (sku, talle) => `${sku}|${talle}`;
const entero = n => Math.max(0, Math.round(Number(n) || 0));
const dias = (a, b) => Math.round((Date.parse(b) - Date.parse(a)) / 86400000);
// La velocidad de red es una suma de flotantes y eso trae dos problemas.
//
// Uno es cosmético: 0,24 + 0,24 + 0,24 da 0.7200000000000001, que en el panel
// del cálculo —donde alguien verifica la cuenta a mano— se lee como un error.
//
// El otro no. Siete unidades en 28 días son 0,25/día vendan los locales 3+2+2 o
// 2+2+3, pero 3/28 + 2/28 + 2/28 da 0.24999999999999997 y el primer reparto se
// caía por debajo del piso mientras el segundo pasaba. El mismo hecho del
// negocio con dos respuestas distintas, sin que nada lo dijera. Por eso se
// redondea UNA vez al final y no a cada suma, y la comparación con el piso
// lleva tolerancia: el piso es un umbral del negocio, no una igualdad de bits.
const vel = n => Math.round(Number(n) * 1e6) / 1e6;
const EPS = 1e-9;
const fmt = n => Number(n).toLocaleString("es-AR", { minimumFractionDigits: 2, maximumFractionDigits: 2 });

function escalonar(d) {
  const piso = d.piso ?? PISO_VELOCIDAD;
  const esLocal = l => LOCALES.includes(l);
  const excluidos = new Set(d.excluidos || []);
  const familias = d.familiasConMolde ? new Set(d.familiasConMolde.map(familiaDeProducto)) : null;

  // Índices. Solo locales físicos: un agotamiento en Tiendanube o MELI es falso,
  // porque esos canales no tienen filas en stock.
  const stockPorLocal = new Map();   // "sku|talle" -> Map(local -> cantidad)
  const stockRed = new Map();        // "sku|talle" -> total en la red
  // Unidades que existen pero no se pueden cruzar: la foto admite talle nulo y
  // hay 103 filas así. Son de un sku conocido, así que NO son cero — son
  // unidades que no se sabe de qué talle son, y publicarlas como cero haría
  // afirmar "no queda ninguna" cuando puede que las que faltan sean justo esas.
  const sinTalle = new Map();        // sku -> unidades sin talle
  for (const s of d.stock || []) {
    if (!esLocal(s.local)) continue;
    const q = Number(s.cantidad) || 0;
    const talle = String(s.talle ?? "").trim();
    if (!talle) { sinTalle.set(s.sku, (sinTalle.get(s.sku) || 0) + q); continue; }
    const key = k(s.sku, talle);
    if (!stockPorLocal.has(key)) stockPorLocal.set(key, new Map());
    stockPorLocal.get(key).set(s.local, (stockPorLocal.get(key).get(s.local) || 0) + q);
    stockRed.set(key, (stockRed.get(key) || 0) + q);
  }
  // SUMA y no reemplaza: ventas agrupa por producto_norm, así que un producto
  // renombrado dentro de la ventana devuelve dos filas para el mismo sku+talle
  // en el mismo local. Pisar una con otra parte la velocidad al medio y genera
  // dos propuestas con la MISMA clave, de las que el índice único descarta una
  // en silencio.
  const velPorLocal = new Map();     // "sku|talle" -> Map(local -> dia)
  const prodDe = new Map();          // "sku|talle" -> producto
  const velRed = new Map();          // "sku|talle" -> { dia, locales, producto, sku, talle }
  for (const v of d.velocidad || []) {
    if (!esLocal(v.local)) continue;
    const talle = String(v.talle ?? "").trim();
    if (!talle || !String(v.sku ?? "").trim()) continue;
    const key = k(v.sku, talle);
    const dia = Number(v.dia) || 0;
    if (!velPorLocal.has(key)) velPorLocal.set(key, new Map());
    velPorLocal.get(key).set(v.local, (velPorLocal.get(key).get(v.local) || 0) + dia);
    if (!prodDe.has(key)) prodDe.set(key, v.producto);
    if (!velRed.has(key)) velRed.set(key, { dia: 0, locales: [], producto: v.producto, sku: v.sku, talle });
    const r = velRed.get(key);
    r.dia += dia;
    if (!r.locales.includes(v.local)) r.locales.push(v.local);
  }
  for (const m of velPorLocal.values()) for (const [l, dd] of m) m.set(l, vel(dd));

  // La foto de stock se escribe local por local: si la fuente de uno falla, los
  // otros cuatro igual escriben con la fecha de hoy. max(fecha) da hoy, el
  // atraso da cero, y el inventario entero del que falta se lee como ninguno.
  // Mientras no esté completa, nada que se apoye en "no queda" se publica.
  const fotoCompleta = !d.localesFoto || LOCALES.every(l => d.localesFoto.includes(l));

  // null es "no se pudo mirar"; [] es "está vacío". No es lo mismo y la
  // diferencia decide si el bot ordena cortar o le pregunta a alguien.
  for (const r of velRed.values()) r.dia = vel(r.dia);

  const taller = d.taller ? new Map(d.taller.map(t => [k(familiaDeProducto(t.familia), t.talle), Number(t.cantidad) || 0])) : null;
  // tussy-produccion solo conoce XS a XXL; el ERP usa además 1, 2, 3, 4 y 36 a
  // 46. Buscar "REMERA|2" no encuentra nada, y eso no es que no haya remeras
  // cortadas: es que ese talle no existe en el vocabulario del taller. Para
  // esos se contesta a nivel familia, que es como el spec define el escalón 3.
  const tallesTaller = d.taller ? new Set(d.taller.map(t => String(t.talle ?? "").trim())) : null;
  const tallerPorFamilia = new Map();
  for (const t of d.taller || []) {
    const f = familiaDeProducto(t.familia);
    tallerPorFamilia.set(f, (tallerPorFamilia.get(f) || 0) + (Number(t.cantidad) || 0));
  }
  const crudo = d.crudo ? new Map(d.crudo.map(c => [k(familiaDeProducto(c.familia), c.talle), Number(c.cantidad) || 0])) : null;
  const central = d.central ? new Map(d.central.map(c => [k(c.sku, c.talle), Number(c.cantidad) || 0])) : null;

  const atraso = d.fechaFoto && d.hoy ? Math.max(0, dias(d.fechaFoto, d.hoy)) : 0;
  const foto = { fecha: d.fechaFoto || null, diasDeAtraso: atraso };
  const nota = atraso > 0 ? ` La foto de stock es de hace ${atraso} ${atraso === 1 ? "día" : "días"}.` : "";

  // Arma la propuesta de los escalones 1 a 4. La comparten los dos caminos: el
  // de red (sin stock en ningún lado) y el de local (hay stock pero nadie lo cede).
  function escalonesProfundos({ clave, sku, talle, producto, dia, enLocal, enRed, local, locales }) {
    const familia = familiaDeProducto(producto);
    const duracionDias = Number(d.duracion?.[familia]) || Number(d.duracion?._default) || DURACION_FALLBACK;
    const seProduce = familias ? familias.has(familia) : null;
    const corte = { cantidad: entero(dia * duracionDias), duracionDias, velocidad: dia };
    const key = k(sku, talle);

    const enCentral = central ? (central.get(key) || 0) : null;
    // Tres estados, no dos. Si el taller no se pudo leer, null. Si se leyó pero
    // este talle no está en su vocabulario, tampoco es cero: es un total de
    // familia que no se puede separar por talle.
    const talleConocido = tallesTaller ? tallesTaller.has(talle) : false;
    const enTaller = !taller ? null : (talleConocido ? (taller.get(k(familia, talle)) || 0) : null);
    const enFamilia = tallerPorFamilia.get(familia) || 0;
    const unidadesSinTalle = sinTalle.get(sku) || 0;
    const enCrudo = crudo ? (crudo.get(k(familia, talle)) || 0) : null;
    const pedir = Math.max(1, entero(dia * 30));

    const calculo = {
      sku, talle, producto, familia, local: local || null,
      localesQueVenden: locales || (local ? [local] : []),
      velocidadDia: dia, enLocal, enRed, seProduce, corte, foto,
      central: { tiene: enCentral },
      taller: { cantidad: enTaller, deLaFamilia: enFamilia, talleConocido },
      crudo: { cantidad: enCrudo }, sinTalle: unidadesSinTalle,
      // La tela todavía no se puede cruzar: hace falta el puente
      // producto↔molde para saber de qué tela es este modelo. null, no 0.
      tela: { cantidad: d.tela?.[familia] ?? null },
    };
    const donde = local ? local : "La red";
    const razon = razonFalta({ producto, local: donde }, talle, dia, enLocal, enRed);

    // 1 — central tiene, o no se sabe si tiene: en los dos casos central actúa.
    if (enCentral === null || enCentral > 0 || seProduce === false) {
      return {
        clave, escalon: 1, dirigidaA: "central", calculo,
        titulo: local ? `${local} se quedó sin ${producto} talle ${talle}`
                      : `No queda ${producto} talle ${talle} en ningún local`,
        accion: { tipo: "enviar", sku, talle, producto, hasta: local || null, cantidad: pedir },
        razonamiento: razon +
          (enCentral === null
            ? ` No hay dato de lo que tiene central: si no hay, hace falta cortar ${corte.cantidad}.`
            : ` Central tiene ${enCentral}.`) +
          (seProduce === false ? ` Esta familia no se produce, se compra.` : "") + nota,
      };
    }

    // 3 — ya está cortado y está en un taller: no se pide de nuevo.
    if (enTaller !== null && enTaller > 0) {
      return {
        clave, escalon: 3, dirigidaA: "produccion", calculo,
        titulo: `${producto} talle ${talle} ya está cortado y en taller`,
        accion: { tipo: "avisar", sku, talle, producto, cantidad: enTaller },
        razonamiento: razon +
          ` Hay ${enTaller} prendas de ${familia.toLowerCase()} talle ${talle} en taller: no hace falta cortar, hace falta que vuelvan.` + nota,
      };
    }

    // Falta un dato para seguir bajando. Los escalones 2 y 4 ORDENAN trabajo
    // —estampar, cortar— y eso no se ordena sobre una suposición: "no pude
    // mirar el taller" no es "el taller está vacío", y "no sé si esta familia
    // se produce" no es "se produce". Se para acá y lo mira una persona, con el
    // corte ya calculado para cuando confirme.
    //
    // El crudo NO entra en este guardado y sigue cayendo a cortar: no es un dato
    // que falló, es un dato que todavía no existe. El escalón 2 arranca en enero.
    const dudas = [];
    if (!taller) dudas.push("no se pudo mirar el taller");
    else if (!talleConocido) {
      dudas.push(enFamilia > 0
        ? `el taller no maneja el talle ${talle}, pero tiene ${enFamilia} prendas de ${familia.toLowerCase()} cortadas sin separar por talle`
        : `el taller no maneja el talle ${talle}`);
    }
    if (seProduce === null) dudas.push(`no se sabe si ${familia.toLowerCase()} se produce o se compra`);
    if (unidadesSinTalle > 0) {
      dudas.push(`hay ${unidadesSinTalle} unidades de este sku sin talle registrado en la foto, y pueden ser justo las que faltan`);
    }
    // Un talle que el taller no conoce y del que no hay NADA de esa familia
    // cortada no es una duda: no hay. Ahí sí se puede cortar.
    const soloElTalle = dudas.length === 1 && taller && !talleConocido && enFamilia === 0;
    if (dudas.length && !soloElTalle) {
      const falta = dudas.join("; ");
      return {
        clave, escalon: 3, dirigidaA: "produccion", calculo,
        titulo: `Revisar ${producto} talle ${talle} antes de cortar`,
        accion: { tipo: "revisar", sku, talle, producto, familia, cantidad: corte.cantidad },
        razonamiento: razon +
          ` Central no tiene, así que el paso siguiente sería cortar ${corte.cantidad}, ` +
          `pero ${falta}: alguien tiene que mirarlo antes de mandar a cortar.` + nota,
      };
    }

    // 2 — hay crudo: estampar. Solo cuando el dato existe y es confiable.
    if (enCrudo !== null && enCrudo > 0) {
      return {
        clave, escalon: 2, dirigidaA: "central", calculo,
        titulo: `Estampar ${producto} talle ${talle}`,
        accion: { tipo: "estampar", sku, talle, producto, familia, cantidad: pedir },
        razonamiento: razon +
          ` Hay ${enCrudo} prendas en crudo de ${familia.toLowerCase()} talle ${talle}: alcanza para estampar ${pedir}.` + nota,
      };
    }

    // 4 — no hay nada en ningún lado: cortar.
    return {
      clave, escalon: 4, dirigidaA: "produccion", calculo,
      titulo: `Cortar ${producto} talle ${talle}`,
      accion: { tipo: "cortar", sku, talle, producto, familia, cantidad: corte.cantidad },
      razonamiento: razon +
        ` No hay ni en central, ni en crudo, ni en taller. A ${fmt(dia)} por día y ${duracionDias} días de duración de una ${familia.toLowerCase()}, el corte es de ${corte.cantidad}.` +
        (calculo.tela.cantidad == null
          ? ` No hay dato de la tela de este modelo: antes de cortar hay que ver si alcanza.`
          : ` Hay ${calculo.tela.cantidad} kg de tela.`) + nota,
    };
  }

  const out = [];
  const resueltoEnRed = new Set();

  // ── Camino de RED: no queda ni una unidad en los cinco locales ────────────
  for (const [key, r] of velRed) {
    if ((stockRed.get(key) || 0) > 0) continue;
    // "No queda en ninguno de los cinco" es una afirmación sobre los cinco. Con
    // la foto incompleta no se puede hacer, y es mejor no decir nada.
    if (!fotoCompleta) continue;
    if (r.dia < piso - EPS) continue;
    if (excluidos.has(key)) continue;
    resueltoEnRed.add(key);
    out.push(escalonesProfundos({
      clave: `falta:${r.sku}:${r.talle}`,
      sku: r.sku, talle: r.talle, producto: r.producto,
      dia: r.dia, enLocal: 0, enRed: 0, local: null,
      locales: [...new Set(r.locales)],
    }));
  }

  // ── Camino de LOCAL: hay stock en algún lado, pero a este local le falta ──
  // Se itera el índice ya sumado y no d.velocidad: las filas crudas pueden traer
  // el mismo sku+talle+local dos veces (producto_norm distinto) y eso partía la
  // velocidad y generaba dos propuestas con la misma clave. El filtro de talle
  // vacío ya está arriba, al armar el índice: dos productos con talle vacío
  // comparten clave y el índice único los hace pisarse.
  const comprometido = new Map();   // "sku|talle|cedente" -> unidades ya prometidas
  for (const [key, porLocal] of velPorLocal) {
    if (excluidos.has(key)) continue;
    if (resueltoEnRed.has(key)) continue;   // ya se resolvió como problema de red
    const corte_ = key.lastIndexOf("|");
    const sku = key.slice(0, corte_), talle = key.slice(corte_ + 1);
    const producto = prodDe.get(key);
    for (const [local, dia] of porLocal) {
    if (dia < piso - EPS) continue;
    // Un local que no está en la foto tiene stock desconocido, no stock cero.
    if (d.localesFoto && !d.localesFoto.includes(local)) continue;
    const v = { sku, talle, producto, local };

    const enLocal = stockPorLocal.get(key)?.get(v.local) || 0;
    const cobertura = dia > 0 ? enLocal / dia : Infinity;
    if (cobertura >= COBERTURA_MIN) continue;    // le queda de sobra

    const enRed = stockRed.get(key) || 0;
    // Sin la foto completa "no queda en la red" tampoco se puede afirmar. Lo que
    // sí se puede es mover: eso se apoya en unidades observadas.
    if (enRed === 0 && !fotoCompleta) continue;
    const clave = `falta:${v.sku}:${talle}:${v.local}`;

    // escalón 0: otro local lo tiene parado
    const cede = mejorCedente(key, v.local, stockPorLocal, velPorLocal);
    if (cede) {
      const falta = Math.max(1, entero(dia * 30) - entero(enLocal));
      // No se vacía al que cede por debajo de lo que él mismo consume en 30 días.
      const reserva = entero((velPorLocal.get(key)?.get(cede.local) || 0) * 30);
      // Y descontando lo ya prometido a OTRO local en esta misma corrida:
      // mejorCedente devuelve el mismo cedente para todos los que necesitan la
      // prenda, y sin este tope Córdoba con 10 unidades aparecía prometiendo 9 a
      // Palermo y 9 a Dot, las dos diciendo "le deja 1".
      const yaPrometido = comprometido.get(`${key}|${cede.local}`) || 0;
      const puede = Math.max(0, entero(cede.cantidad) - reserva - yaPrometido);
      const cantidad = Math.min(falta, puede);
      if (cantidad >= 1) {
        comprometido.set(`${key}|${cede.local}`, yaPrometido + cantidad);
        const familia = familiaDeProducto(v.producto);
        const duracionDias = Number(d.duracion?.[familia]) || Number(d.duracion?._default) || DURACION_FALLBACK;
        out.push({
          clave, escalon: 0, dirigidaA: "central",
          titulo: `${v.local} necesita ${v.producto} talle ${talle} y ${cede.local} lo tiene parado`,
          accion: { tipo: "mover", sku: v.sku, talle, producto: v.producto, desde: cede.local, hasta: v.local, cantidad },
          razonamiento:
            `${v.local} vende ${v.producto} talle ${talle} a ${fmt(dia)} por día y le ${enLocal === 1 ? "queda 1" : `quedan ${entero(enLocal)}`}. ` +
            `${cede.local} tiene ${entero(cede.cantidad)} y no las vende (${fmt(cede.dia)} por día). ` +
            (yaPrometido > 0 ? `Ya se le pidieron ${yaPrometido} para otro local, así que ` : "") +
            `mover ${cantidad} le deja a ${cede.local} ${entero(cede.cantidad) - yaPrometido - cantidad}.` + nota,
          calculo: {
            sku: v.sku, talle, producto: v.producto, familia, local: v.local,
            localesQueVenden: [v.local], velocidadDia: dia, enLocal, enRed,
            coberturaDias: Number.isFinite(cobertura) ? Math.round(cobertura * 10) / 10 : null,
            seProduce: familias ? familias.has(familia) : null,
            corte: { cantidad: entero(dia * duracionDias), duracionDias, velocidad: dia },
            foto, cede: { local: cede.local, tiene: entero(cede.cantidad), vendeDia: cede.dia,
                          yaPrometido, leQueda: entero(cede.cantidad) - yaPrometido - cantidad },
          },
        });
        continue;
      }
    }

    // La red tiene stock pero nadie lo cede: que lo mande central.
    out.push(escalonesProfundos({
      clave, sku: v.sku, talle, producto: v.producto,
      dia, enLocal, enRed, local: v.local, locales: [v.local],
    }));
    }
  }

  // Por velocidad, no por días de cobertura: entre cuarenta productos todos en
  // cero, el que vende 0,75 por día pesa tres veces más que el que vende 0,25.
  return out.sort((a, b) => b.calculo.velocidadDia - a.calculo.velocidadDia);
}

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
    const f = familiaDeProducto(v.producto);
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

function razonFalta(v, talle, dia, enLocal, enRed) {
  return `${v.local} vende ${v.producto} talle ${talle} a ${fmt(dia)} por día y ` +
         (v.local === "La red"
           ? `no queda ninguna en los cinco locales. `
           : `le ${enLocal === 1 ? "queda 1" : `quedan ${entero(enLocal)}`}. ` +
             (enRed > 0 ? `En la red quedan ${entero(enRed)}, pero en locales que no lo ceden. `
                        : `No queda ninguna en los cinco locales. `));
}

module.exports = { escalonar, duracionPorFamilia, PISO_VELOCIDAD, PARADO_MAX, COBERTURA_MIN, DURACION_FALLBACK, LOCALES };
