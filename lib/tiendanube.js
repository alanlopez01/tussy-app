// Lista de IPs permitidas de Tiendanube (IP Allowlist).
//
// Desde el 20 de diciembre de 2026 toda aplicación registrada en el Portal de
// Socios —publicada o no— tiene que tener al menos una entrada en su lista y el
// interruptor "Bloquear llamadas de IPs fuera de la lista" ACTIVADO. Con el
// bloqueo activado, una llamada que viene de una IP fuera de la lista se rechaza
// con 403 Forbidden, en todas las tiendas que usan la app.
//
// Nuestras functions corren en Vercel y no tienen IP de salida fija, así que lo
// único que se puede registrar es la red del proveedor: una entrada de ASN más
// los países. Y acá está el problema que resuelve este archivo: el panel "IPs
// recientes fuera de la lista" del Portal de Socios SÓLO tiene en cuenta las
// entradas de IP, así que no sirve para comprobar que una entrada de red esté
// cubriendo a todos los servidores. La única forma de comprobarlo —y es la que
// recomienda la documentación— es llamar a la API con el bloqueo desactivado y
// mirar el encabezado X-Ip-Allowlist de cada respuesta hasta que ninguna diga
// would-block. Después de eso recién se activa el bloqueo.
//
// Ojo con el silencio: una app con la lista VACÍA no se evalúa y sus respuestas
// no traen ninguno de los dos encabezados. Que no aparezca el encabezado no
// quiere decir que esté todo bien, quiere decir que no hay nada cargado.
//
// Los avisos salen por consola y quedan en los logs de Vercel: `vercel logs`
// filtrando por "[ip-allowlist]".

// Revisa la decisión de la lista de IPs permitidas en una respuesta de la API y
// avisa cuando la llamada no está cubierta. Nunca tira: si la respuesta no tiene
// encabezados, devuelve que no hay decisión y sigue.
function revisarAllowlist(respuesta, donde, avisar = console.warn) {
  const headers = respuesta && respuesta.headers;
  if (!headers || typeof headers.get !== "function") return { decision: null, ip: null, avisado: false };

  const decision = headers.get("x-ip-allowlist") || null;
  if (!decision || decision === "allowed") return { decision, ip: null, avisado: false };

  // would-block (el bloqueo todavía está apagado) o blocked (ya rechazó).
  const ip = headers.get("x-ip-allowlist-client-ip") || null;
  avisar(`[ip-allowlist] ${decision} en ${donde} · ${ip ? `IP de salida ${ip}` : "IP de salida no verificable"}`);
  return { decision, ip, avisado: true };
}

module.exports = { revisarAllowlist };
