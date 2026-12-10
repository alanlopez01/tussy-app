// Las dos tablas de la oficina virtual. Idempotente: se puede correr de nuevo
// sin perder propuestas, y resembrar los escritorios no borra su estado.
// Uso: node scripts/db-schema-oficina.js
const fs = require("fs");
for (const line of fs.readFileSync(".env.development.local", "utf8").split("\n")) {
  const m = line.match(/^([A-Z_]+)="?([^"]*)"?$/);
  if (m && !process.env[m[1]]) process.env[m[1]] = m[2];
}
const { neon } = require("@neondatabase/serverless");
const { AGENTES } = require("../lib/agentes/registro");
const sql = neon(process.env.DATABASE_URL);

async function main() {
  await sql`CREATE TABLE IF NOT EXISTS agentes (
    id             text PRIMARY KEY,
    area           text NOT NULL,
    sub_area       text NOT NULL,
    nombre         text NOT NULL,
    estado         text NOT NULL DEFAULT 'vacante',
    config         jsonb NOT NULL DEFAULT '{}'::jsonb,
    aprueba        text[] NOT NULL DEFAULT '{alan}',
    ultima_corrida timestamptz,
    ultimo_error   text,
    duracion_ms    integer,
    actualizado_en timestamptz NOT NULL DEFAULT now()
  )`;

  // clave es la identidad estable del problema, no de la propuesta: dos corridas
  // que ven el mismo agotamiento tienen que producir la misma clave. El índice
  // parcial es el que garantiza que correr el bot dos veces no duplique; el
  // invariante real es "una sola propuesta pendiente por problema".
  await sql`CREATE TABLE IF NOT EXISTS propuestas (
    id            bigserial PRIMARY KEY,
    agente        text NOT NULL REFERENCES agentes(id),
    clave         text NOT NULL,
    titulo        text NOT NULL,
    razonamiento  text NOT NULL,
    accion        jsonb NOT NULL,
    calculo       jsonb NOT NULL,
    estado        text NOT NULL DEFAULT 'pendiente',
    escalon       integer,
    dirigida_a    text,
    creada_en     timestamptz NOT NULL DEFAULT now(),
    resuelta_en   timestamptz,
    resuelta_por  text,
    nota          text
  )`;
  await sql`CREATE UNIQUE INDEX IF NOT EXISTS propuestas_una_pendiente
            ON propuestas (agente, clave) WHERE estado = 'pendiente'`;
  await sql`CREATE INDEX IF NOT EXISTS propuestas_agente_estado
            ON propuestas (agente, estado, creada_en DESC)`;

  // Resembrar no pisa lo que una persona cambió: estado, config y aprueba se
  // dejan como están. Solo se actualizan los nombres.
  for (const a of AGENTES) {
    await sql`INSERT INTO agentes (id, area, sub_area, nombre, estado)
              VALUES (${a.id}, ${a.area}, ${a.subArea}, ${a.nombre}, ${a.estado})
              ON CONFLICT (id) DO UPDATE SET
                area = EXCLUDED.area, sub_area = EXCLUDED.sub_area,
                nombre = EXCLUDED.nombre, actualizado_en = now()`;
  }

  const [n] = await sql`SELECT count(*)::int n FROM agentes`;
  const [p] = await sql`SELECT count(*)::int n FROM propuestas WHERE estado = 'pendiente'`;
  console.log(`oficina lista: ${n.n} escritorios, ${p.n} propuestas pendientes.`);
}

main().catch(e => { console.error(e.message); process.exit(1); });
