// La oficina virtual.
// GET  ?action=planta                      → los 22 escritorios y cuántas propuestas tiene cada uno
// GET  ?action=propuestas[&agente=][&estado=pendiente]
// GET  ?action=calculo&id=                 → el cálculo completo de una propuesta
// GET  ?action=lote[&agente=]              → las propuestas de cortar agrupadas, como las ve producción
// POST ?action=resolver                    → { id, decision, cantidad?, nota? }
// POST ?action=correr[&agente=]            → correr a mano
// GET  ?action=cron                        → lo llama el cron de Vercel
//
// Quién puede aprobar sale de agentes.aprueba, no de una bandera de admin: así
// habilitar a Nico en Producción es un UPDATE de una fila.
const { neon } = require("@neondatabase/serverless");
const { requerirSesion } = require("../lib/auth");
const { puedeVer } = require("../lib/usuarios");
const { modulosActivos } = require("../lib/agentes/registro");
const oficina = require("../lib/oficina");

const sql = neon(process.env.DATABASE_URL);

// El cron no trae sesión, así que se autentica con CRON_SECRET, igual que los de
// api/metricas.js: Vercel manda el header Authorization y ?secret= sirve para
// dispararlo a mano. El rewrite de vercel.json NO alcanza como protección —
// /api/oficina?action=cron es alcanzable igual desde afuera, y sin esto cualquiera
// podría hacer correr los agentes y escribir en la base.
//
// Sin CRON_SECRET seteada corta en seco, y no cae a un literal de desarrollo
// conocido: un default adivinable en un endpoint que escribe no es un default.
function autorizarCron(req, res) {
  const secret = process.env.CRON_SECRET;
  if (!secret) {
    res.status(500).json({ error: "CRON_SECRET no configurada" });
    return false;
  }
  if (req.headers.authorization === `Bearer ${secret}`) return true;
  if (req.query.secret === secret) return true;
  res.status(401).json({ error: "secret inválido" });
  return false;
}

module.exports = async (req, res) => {
  const action = String(req.query.action || "");

  if (action === "cron") {
    if (!autorizarCron(req, res)) return;
    const r = await oficina.correrTodos(sql);
    return res.status(200).json({ ok: true, agentes: r });
  }

  const sesion = requerirSesion(req, res);
  if (!sesion) return;
  // Leer la oficina tampoco es para cualquier sesión válida. Es el patrón del
  // repo (api/cajas.js hace lo mismo con "cajas") y es lo que hace que sumar
  // "oficina" a la lista `ve` de Nico alcance para que entre, como dice el spec.
  if (!puedeVer(sesion, "oficina")) {
    return res.status(403).json({ error: "no tenés habilitada la oficina" });
  }

  try {
    if (req.method === "GET") {
      if (action === "planta") return res.status(200).json(await oficina.planta(sql));

      if (action === "propuestas") {
        const estado = String(req.query.estado || "pendiente");
        const agente = req.query.agente ? String(req.query.agente) : null;
        const filas = await sql`SELECT id, agente, clave, titulo, razonamiento, accion, estado,
                                       escalon, dirigida_a, creada_en, resuelta_en, resuelta_por, nota
                                  FROM propuestas
                                 WHERE estado = ${estado}
                                   AND (${agente}::text IS NULL OR agente = ${agente})
                                 -- Por velocidad, no por escalón. Ordenar por
                                 -- escalón pisa el orden que la escalera ya
                                 -- calculó y entierra lo urgente: con los datos
                                 -- del 2026-12-07 ponía catorce movidas de
                                 -- 0,25/día arriba de REMERA LIBERTY talle 2,
                                 -- que vende 0,75 y no queda en ningún local.
                                 -- Entre cuarenta productos en cero, lo que
                                 -- vende el triple pesa el triple.
                                 ORDER BY (calculo->>'velocidadDia')::numeric DESC NULLS LAST,
                                          escalon, creada_en DESC
                                 LIMIT 300`;
        return res.status(200).json({ propuestas: filas });
      }

      if (action === "calculo") {
        const [p] = await sql`SELECT id, calculo, accion, razonamiento FROM propuestas WHERE id = ${Number(req.query.id)}`;
        if (!p) return res.status(404).json({ error: "no existe esa propuesta" });
        return res.status(200).json(p);
      }

      if (action === "lote") {
        const filas = await sql`SELECT accion FROM propuestas
                                 WHERE estado = 'pendiente' AND dirigida_a = 'produccion'`;
        return res.status(200).json({ lotes: oficina.agruparLote(filas) });
      }
    }

    if (req.method === "POST") {
      const body = typeof req.body === "string" ? JSON.parse(req.body || "{}") : (req.body || {});

      if (action === "resolver") {
        const decisiones = ["aprobar", "descartar", "no-reponer-nunca", "sin-stock"];
        if (!decisiones.includes(body.decision)) {
          return res.status(400).json({ error: `decision inválida, tiene que ser una de: ${decisiones.join(", ")}` });
        }
        const r = await oficina.resolverPropuesta(sql, {
          id: Number(body.id), decision: body.decision, usuario: sesion.usuario,
          cantidad: body.cantidad, nota: body.nota,
        });
        return res.status(r.ok ? 200 : 403).json(r);
      }

      if (action === "correr") {
        if (sesion.rol !== "admin") return res.status(403).json({ error: "correr un agente a mano es solo del admin" });
        const id = body.agente ? String(body.agente) : null;
        if (id) {
          const modulo = modulosActivos().find(m => m.id === id);
          if (!modulo) return res.status(404).json({ error: `el escritorio ${id} no tiene a nadie sentado` });
          return res.status(200).json({ ok: true, agentes: [await oficina.correrAgente(sql, modulo)] });
        }
        return res.status(200).json({ ok: true, agentes: await oficina.correrTodos(sql) });
      }
    }

    return res.status(400).json({ error: "action desconocida" });
  } catch (e) {
    return res.status(500).json({ error: e.message });
  }
};
