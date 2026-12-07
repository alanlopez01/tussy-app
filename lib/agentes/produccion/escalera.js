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
// · La clave incluye el local. Es la identidad del problema ("a Palermo le falta
//   la 50200 talle 2"), no del producto: dos locales sin la misma remera son dos
//   problemas con dos destinos distintos.
const { familiaDeProducto } = require("../../produccion");

const LOCALES = ["Abasto", "Dot", "Palermo", "La Plata", "Córdoba"];
const PISO_VELOCIDAD = 0.25;   // menos de una unidad cada cuatro días no mueve la aguja
const PARADO_MAX = 0.08;       // vender menos que esto es estar parado
const COBERTURA_MIN = 5;       // días de stock por debajo de los cuales hace falta
const DURACION_FALLBACK = 50;  // días, si no hay medición para la familia

const k = (sku, talle) => `${sku}|${talle}`;
const entero = n => Math.max(0, Math.round(Number(n) || 0));
const dias = (a, b) => Math.round((Date.parse(b) - Date.parse(a)) / 86400000);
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
  const taller = new Map((d.taller || []).map(t => [k(familiaDeProducto(t.familia), t.talle), Number(t.cantidad) || 0]));
  const crudo = d.crudo ? new Map(d.crudo.map(c => [k(familiaDeProducto(c.familia), c.talle), Number(c.cantidad) || 0])) : null;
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

    const familia = familiaDeProducto(v.producto);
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
    const clave = `falta:${v.sku}:${talle}:${v.local}`;

    // -- escalón 0: otro local lo tiene parado ------------------------------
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
          clave, escalon: 0, dirigidaA: "central",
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

    // -- escalones 1 a 4: no hay en ningún local ----------------------------
    const enCentral = central ? (central.get(key) || 0) : null;
    const enTaller = taller.get(k(familia, talle)) || 0;
    const enCrudo = crudo ? (crudo.get(k(familia, talle)) || 0) : null;
    const pedir = Math.max(1, entero(dia * 30));
    const contexto = { ...base.calculo, central: { tiene: enCentral }, taller: { cantidad: enTaller }, crudo: { cantidad: enCrudo } };

    // 1 - central tiene, o no se sabe si tiene: en los dos casos central actúa.
    if (enCentral === null || enCentral > 0 || seProduce === false) {
      out.push({
        ...base,
        clave, escalon: 1, dirigidaA: "central",
        titulo: `${v.local} se quedó sin ${v.producto} talle ${talle}`,
        accion: { tipo: "enviar", sku: v.sku, talle, producto: v.producto, hasta: v.local, cantidad: pedir },
        razonamiento: razonFalta(v, talle, dia, enLocal, stockRed.get(key) || 0) +
          (enCentral === null
            ? ` No hay dato de lo que tiene central: si no hay, hace falta cortar ${corte.cantidad}.`
            : ` Central tiene ${enCentral}.`) +
          (seProduce === false ? ` Esta familia no se produce, se compra.` : "") + nota,
        calculo: contexto,
      });
      continue;
    }

    // 3 - ya está cortado y está en un taller: no se pide de nuevo.
    if (enTaller > 0) {
      out.push({
        ...base,
        clave, escalon: 3, dirigidaA: "produccion",
        titulo: `${v.producto} talle ${talle} ya está cortado y en taller`,
        accion: { tipo: "avisar", sku: v.sku, talle, producto: v.producto, cantidad: enTaller },
        razonamiento: razonFalta(v, talle, dia, enLocal, stockRed.get(key) || 0) +
          ` Hay ${enTaller} prendas de ${familia.toLowerCase()} talle ${talle} en taller: no hace falta cortar, hace falta que vuelvan.` + nota,
        calculo: contexto,
      });
      continue;
    }

    // 2 - hay crudo: estampar. Solo cuando el dato existe y es confiable.
    if (enCrudo !== null && enCrudo > 0) {
      out.push({
        ...base,
        clave, escalon: 2, dirigidaA: "central",
        titulo: `Estampar ${v.producto} talle ${talle} para ${v.local}`,
        accion: { tipo: "estampar", sku: v.sku, talle, producto: v.producto, familia, cantidad: pedir },
        razonamiento: razonFalta(v, talle, dia, enLocal, stockRed.get(key) || 0) +
          ` Hay ${enCrudo} prendas en crudo de ${familia.toLowerCase()} talle ${talle}: alcanza para estampar ${pedir}.` + nota,
        calculo: contexto,
      });
      continue;
    }

    // 4 - no hay nada en ningún lado: cortar.
    out.push({
      ...base,
      clave, escalon: 4, dirigidaA: "produccion",
      titulo: `Cortar ${v.producto} talle ${talle}`,
      accion: { tipo: "cortar", sku: v.sku, talle, producto: v.producto, familia, cantidad: corte.cantidad },
      razonamiento: razonFalta(v, talle, dia, enLocal, stockRed.get(key) || 0) +
        ` No hay ni en central, ni en crudo, ni en taller. A ${fmt(dia)} por día y ${duracionDias} días de duración de una ${familia.toLowerCase()}, el corte es de ${corte.cantidad}.` + nota,
      calculo: contexto,
    });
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
  return `${v.local} vende ${v.producto} talle ${talle} a ${fmt(dia)} por día y le ` +
         `${enLocal === 1 ? "queda 1" : `quedan ${entero(enLocal)}`}. ` +
         (enRed > 0 ? `En la red quedan ${entero(enRed)}, pero en locales que no lo venden en cantidad.`
                    : `No queda ninguna en los cinco locales.`);
}

module.exports = { escalonar, duracionPorFamilia, PISO_VELOCIDAD, PARADO_MAX, COBERTURA_MIN, DURACION_FALLBACK, LOCALES };
