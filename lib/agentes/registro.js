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

// El módulo de cada agente ocupado. El require va DIFERIDO —dentro de la
// función— y no arriba: el escritorio existe en la lista desde el día uno pero
// su módulo se escribe después, y un require arriba haría que importar este
// archivo falle con MODULE_NOT_FOUND mientras el agente todavía no existe.
const MODULOS = {
  "produccion.que-falta": () => require("./produccion/que-falta"),
};

function modulosActivos() {
  return AGENTES.filter(a => a.estado === "activo" && MODULOS[a.id])
                .map(a => MODULOS[a.id]());
}

module.exports = { AGENTES, agentePorId, modulosActivos };
