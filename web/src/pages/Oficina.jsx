// La oficina, en versión lista. No se invierte en diseño acá: esta pantalla la
// reemplaza la planta 3D del proyecto 2. Lo único que tiene que hacer bien es
// que se pueda aprobar, cambiar la cantidad, descartar y ver el cálculo.
import { useEffect, useState } from "react";
import { getJSON, postJSON } from "../lib/api.js";
import { Card, Spinner, BotonActualizar } from "../components/ui.jsx";

const ESCALONES = {
  0: "Mover entre locales", 1: "Reponer desde central",
  2: "Estampar un crudo", 3: "Ya está en taller", 4: "Cortar",
};

export default function Oficina() {
  const [planta, setPlanta] = useState(null);
  const [propuestas, setPropuestas] = useState([]);
  // Las cantidades editadas van acá y no pegadas al objeto de la propuesta: si se
  // muta la propuesta, un re-render la pisa y se aprueba un número viejo.
  const [cantidades, setCantidades] = useState({});
  const [calculo, setCalculo] = useState(null);
  const [cargando, setCargando] = useState(true);
  const [error, setError] = useState(null);

  async function cargar() {
    setCargando(true);
    try {
      const [p, q] = await Promise.all([
        getJSON("/api/oficina?action=planta"),
        getJSON("/api/oficina?action=propuestas&estado=pendiente"),
      ]);
      setPlanta(p); setPropuestas(q.propuestas); setError(null);
    } catch (e) { setError(e.message); }
    setCargando(false);
  }
  useEffect(() => { cargar(); }, []);

  // Lo que se va a mandar. Si el campo quedó vacío o con algo que no es un número
  // devuelve null, y el botón se apaga: aprobar una orden de 0 unidades es firmar
  // un pedido de nada, y no hay forma de deshacerlo desde la pantalla.
  function cantidadDe(p) {
    const crudo = cantidades[p.id];
    if (crudo === undefined) return Math.max(1, Math.round(Number(p.accion?.cantidad) || 0)) || null;
    const n = Math.round(Number(crudo));
    return Number.isFinite(n) && n >= 1 ? n : null;
  }

  async function resolver(id, decision, cantidad) {
    try {
      await postJSON("/api/oficina?action=resolver", { id, decision, cantidad });
      setPropuestas(ps => ps.filter(p => p.id !== id));
    } catch (e) { setError(e.message); }
  }

  async function correr() {
    setCargando(true);
    try { await postJSON("/api/oficina?action=correr", {}); await cargar(); }
    catch (e) { setError(e.message); setCargando(false); }
  }

  if (cargando && !planta) return <Spinner texto="Mirando qué hicieron los empleados…" />;

  const porArea = {};
  for (const a of planta?.agentes || []) (porArea[a.area] ||= []).push(a);

  return (
    <div className="flex flex-col gap-4">
      {error && <Card title="Algo falló"><p className="text-sm">{error}</p></Card>}

      <Card title="La planta" right={<BotonActualizar onClick={correr} cargando={cargando} />}>
        <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
          {Object.entries(porArea).map(([area, agentes]) => (
            <div key={area}>
              <div className="text-xs uppercase tracking-wide opacity-60 mb-1">{area}</div>
              <ul className="text-sm flex flex-col gap-1">
                {agentes.map(a => (
                  <li key={a.id} className="flex items-center justify-between gap-2">
                    <span className={a.estado === "vacante" ? "opacity-40" : ""}>{a.nombre}</span>
                    <span className="text-xs opacity-60">
                      {a.estado === "vacante" ? "vacante"
                        : a.estado === "con_error" ? "con error"
                        : `${a.pendientes} pendiente${a.pendientes === 1 ? "" : "s"}`}
                    </span>
                  </li>
                ))}
              </ul>
            </div>
          ))}
        </div>
      </Card>

      <Card title={`Para aprobar (${propuestas.length})`}>
        {propuestas.length === 0 && <p className="text-sm opacity-60">Nada pendiente.</p>}
        <ul className="flex flex-col gap-3">
          {propuestas.map(p => {
            const cantidad = cantidadDe(p);
            return (
              <li key={p.id} className="rounded-lg border border-[var(--color-borde)] p-3">
                <div className="flex items-start justify-between gap-2">
                  <div>
                    <div className="font-medium text-sm">{p.titulo}</div>
                    <div className="text-xs opacity-70 mt-1">{p.razonamiento}</div>
                  </div>
                  <span className="text-xs whitespace-nowrap opacity-60">{ESCALONES[p.escalon] || ""}</span>
                </div>
                <div className="flex flex-wrap items-center gap-2 mt-3 text-sm">
                  <input type="number" min="1"
                         value={cantidades[p.id] ?? p.accion?.cantidad ?? ""}
                         className="w-20 rounded border border-[var(--color-borde)] bg-transparent px-2 py-1"
                         onChange={e => setCantidades(c => ({ ...c, [p.id]: e.target.value }))} />
                  <button className="rounded bg-[var(--color-dato)] px-3 py-1 text-white disabled:opacity-40"
                          disabled={cantidad === null}
                          title={cantidad === null ? "Poné una cantidad de 1 o más" : ""}
                          onClick={() => resolver(p.id, "aprobar", cantidad)}>
                    Aprobar
                  </button>
                  {p.dirigida_a === "central" && (
                    <button className="rounded border border-[var(--color-borde)] px-3 py-1"
                            onClick={() => resolver(p.id, "sin-stock")}>
                      Central no tiene
                    </button>
                  )}
                  <button className="rounded border border-[var(--color-borde)] px-3 py-1"
                          onClick={() => resolver(p.id, "descartar")}>
                    Descartar
                  </button>
                  <button className="rounded border border-[var(--color-borde)] px-3 py-1 opacity-70"
                          onClick={() => resolver(p.id, "no-reponer-nunca")}>
                    No reponer nunca
                  </button>
                  <button className="text-xs underline opacity-70"
                          onClick={async () => setCalculo(
                            calculo?.id === p.id ? null
                              : await getJSON(`/api/oficina?action=calculo&id=${p.id}`))}>
                    {calculo?.id === p.id ? "Ocultar el cálculo" : "Ver el cálculo"}
                  </button>
                </div>
                {/* El cálculo va acá y no en una tarjeta al final: con 114
                    propuestas en la lista, abrir el de la primera dibujaba el
                    panel 114 filas más abajo y no se veía. */}
                {calculo?.id === p.id && (
                  <pre className="text-xs overflow-auto mt-3 p-2 rounded bg-black/20">
                    {JSON.stringify(calculo.calculo, null, 2)}
                  </pre>
                )}
              </li>
            );
          })}
        </ul>
      </Card>

    </div>
  );
}
