// Carga un extracto bancario (por ahora Galicia) a movimientos_banco y guarda
// el saldo de cierre en saldos_cuenta (es lo que la app muestra como saldo de
// la cuenta; sin esto queda el dato de la carga anterior).
// Uso: node scripts/cargar-extracto-banco.js <archivo.csv>
// Idempotente: los movimientos repetidos no duplican y el saldo se sobreescribe.
const fs = require("fs");
for (const line of fs.readFileSync(".env.development.local", "utf8").split("\n")) {
  const m = line.match(/^([A-Z_]+)="?([^"]*)"?$/);
  if (m && !process.env[m[1]]) process.env[m[1]] = m[2];
}
const { neon } = require("@neondatabase/serverless");
const { parsearGalicia } = require("../lib/bancos");

// La descripción del extracto viene con espacios de relleno ("Echeq 48 Hs. Nro.    64")
const limpiar = s => String(s || "").replace(/\s+/g, " ").trim();

async function main() {
  const archivo = process.argv[2];
  if (!archivo) { console.error("Uso: node scripts/cargar-extracto-banco.js <archivo.csv>"); process.exit(1); }
  const { filas, saldo, pendientes } = parsearGalicia(fs.readFileSync(archivo, "utf8"));
  const sql = neon(process.env.DATABASE_URL);
  if (saldo?.cuenta && saldo?.fecha && saldo?.saldo) {
    await sql`INSERT INTO saldos_cuenta (cuenta, fecha, saldo) VALUES (${saldo.cuenta}, ${saldo.fecha}, ${saldo.saldo})
      ON CONFLICT (cuenta, fecha) DO UPDATE SET saldo = ${saldo.saldo}`;
  }
  let nuevas = 0;
  for (let i = 0; i < filas.length; i += 1000) {
    const lote = filas.slice(i, i + 1000);
    const a = fn => lote.map(fn);
    const r = await sql`INSERT INTO movimientos_banco
      (id, origen, fecha, descripcion, contraparte, cuit, monto, comprobante, categoria)
      SELECT * FROM unnest(
        ${a(f => f.id)}::text[], ${a(f => f.origen)}::text[], ${a(f => f.fecha)}::date[],
        ${a(f => f.descripcion)}::text[], ${a(f => f.contraparte)}::text[], ${a(f => f.cuit)}::bigint[],
        ${a(f => f.monto)}::numeric[], ${a(f => f.comprobante)}::text[], ${a(f => f.categoria)}::text[]
      ) AS x(id, origen, fecha, descripcion, contraparte, cuit, monto, comprobante, categoria)
      ON CONFLICT (id) DO NOTHING RETURNING id`;
    nuevas += r.length;
  }
  console.log(`${nuevas} nuevos de ${filas.length} movimientos`);
  if (saldo) console.log(`saldo ${saldo.cuenta} al ${saldo.fecha}: ${saldo.saldo.toLocaleString("es-AR")}`);
  // El saldo guardado es el del último imputado: avisamos qué queda por debitarse.
  for (const p of pendientes) {
    console.log(`pendiente ${p.fecha}: ${limpiar(p.descripcion)} ${p.monto.toLocaleString("es-AR")} (no cargado, se debita después)`);
  }
}
main();
