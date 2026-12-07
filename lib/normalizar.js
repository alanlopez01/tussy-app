// Normalización de nombres de producto — unifica variantes en un modelo.
// Única fuente de verdad: la usan la ingesta, las métricas y los scripts.
const CATEGORIAS = ["REMERA","REMERON","POLO","POLERA","PANTALON","PANTALONES","BUZO","CAMPERA",
  "CAMISA","BERMUDA","BERMUDAS","SHORT","SHORTS","VESTIDO","TOP","BOXER","LLAVERO",
  "MUSCULOSA","SWEATER","JEAN","JEANS","CHALECO","CARDIGAN","CHOMBA","BODY",
  "CALZA","CALZAS","FALDA","RIÑONERA","GORRA","MEDIAS","SACO",
  "BOLSO","BOLSOS","MOCHILA","CARTERA","CARTERAS","PILUSO","PANT","PANTS"];
const IGNORAR = new Set([
  "OVERSIZE","TSSY","TSSYA","BOXY","BAGGY","MUJER","HOMBRE","UNISEX",
  "REGULAR","CLASSIC","CLASSICO","CLASICO","PREMIUM","LIMITED","EDITION","EDICION",
  "ALGODON","GABARDINA","TENCEL","LINO","POLIESTER","RUSTICO","RUSTICA","LISO","LISA",
  "SET","LINE","KIT","PACK","COLECCION","FW","SS","SPRING","SUMMER","FALL","WINTER",
  "NUEVO","NUEVA","NEW","XL","NARANJA","VIOLETA","BEIGE","GRIS","NEGRO","NEGRA",
  "BLANCO","BLANCA","AZUL","ROJO","ROJA","VERDE","AMARILLO","CELESTE","HUESO",
  "MARRON","BORDO","ROSA","LAVANDA","MELANGE","TAUPE","OLIVA","PETROLEO",
]);
const CATEGORIAS_SET = new Set(CATEGORIAS);

function normalizarProducto(nombre) {
  if (!nombre) return { nombre: "", categoria: "" };
  const n = String(nombre).replace(/\([^)]*\)/g, " ").toUpperCase()
    .replace(/[ÁÀÄÂ]/g, "A").replace(/[ÉÈËÊ]/g, "E").replace(/[ÍÌÏÎ]/g, "I")
    .replace(/[ÓÒÖÔ]/g, "O").replace(/[ÚÙÜÛ]/g, "U").replace(/Ñ/g, "N")
    .replace(/[-_\/.,;:]/g, " ")
    .replace(/[^\w\s]/g, " ")
    .replace(/\s+/g, " ").trim();

  const palabras = n.split(" ").filter(Boolean);
  let categoria = "";
  for (const p of palabras) {
    if (CATEGORIAS_SET.has(p)) { categoria = p; break; }
  }
  // Sinónimos: "PANT DOPPLER" (Dragonfish) y "PANTALON DOPPLER" son el mismo modelo
  const categoriaSing = categoria.replace(/ES$/, "").replace(/^REMERON$/, "REMERA").replace(/^PANTS?$/, "PANTALON");

  const modelo = [];
  for (let p of palabras) {
    if (CATEGORIAS_SET.has(p) || IGNORAR.has(p) || p.length < 2) continue;
    if (p.length > 4 && p.endsWith("S") && !p.endsWith("SS") && !p.endsWith("US")) p = p.slice(0, -1);
    modelo.push(p);
  }
  let modeloStr = modelo.join(" ");
  // Si al ignorar la marca no queda modelo ("BOLSO TSSY" → "BOLSO"), la marca ES
  // el modelo y se conserva: así el listado no muestra un genérico irreconocible.
  if (!modeloStr && categoriaSing && palabras.some(p => p === "TSSY" || p === "TSSYA")) {
    modeloStr = "TSSY";
  }
  const nombreNorm = categoriaSing && modeloStr ? `${categoriaSing} ${modeloStr}` : (modeloStr || categoriaSing || n);
  return { nombre: nombreNorm, categoria: categoriaSing || "OTROS" };
}

// ─── Nombre de local ────────────────────────────────────────────────────────
//
// Cada fuente escribe el nombre del local a su manera y la base los toma como
// locales distintos: el Tussy ERP manda "Cordoba" sin tilde y Dragonfish mandaba
// "Córdoba" con tilde, así que durante una semana Córdoba fueron dos locales y
// cualquier reporte agrupado por local la mostraba partida al medio.
// Toda fuente que escriba en ventas o cobros pasa el nombre por acá.
// Un nombre que no está en la lista vuelve tal cual: un local nuevo tiene que
// aparecer raro, no desaparecer.
// "Cafeteria Palermo" va SIN TILDE a propósito: es como la escribe el ERP
// (locations.name) y como quedaron las filas que insertó reponerVentasFaltantes
// antes de que el webhook la mandara. Acentuarla partiría el local en dos,
// igual que pasó con Córdoba.
const LOCALES = ["Palermo", "La Plata", "Dot", "Abasto", "Córdoba", "Cafeteria Palermo", "Tiendanube", "MercadoLibre"];

const claveLocal = s => String(s || "")
  .normalize("NFD").replace(/[\u0300-\u036f]/g, "")   // saca tildes
  .toLowerCase().replace(/[^a-z0-9]+/g, " ").trim();

const LOCAL_POR_CLAVE = new Map(LOCALES.map(n => [claveLocal(n), n]));

function localCanonico(nombre) {
  return LOCAL_POR_CLAVE.get(claveLocal(nombre)) || String(nombre || "").trim();
}

module.exports = { normalizarProducto, localCanonico, LOCALES };
