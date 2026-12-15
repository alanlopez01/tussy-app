# La oficina virtual — Proyecto 1: el motor y el primer empleado

Fecha: 2026-12-07
Estado: **aprobado** por Alan el 2026-12-07. Decisiones A–D contestadas.

---

## 1. Qué estamos construyendo

Una **oficina virtual** dentro de tussy-app: en vez de pantallas que Alan mira,
agentes que trabajan solos y le dejan propuestas para aprobar o descartar.

La oficina completa son seis áreas y veintidós sub-áreas. Cada sub-área es un
escritorio, y cada escritorio ocupado es un agente. Esto se construye en tres
proyectos independientes:

| | Proyecto | Qué entrega |
|---|---|---|
| **1** | **El motor y el primer empleado** | El bot funciona de verdad. Se ve en una lista simple. ← **este spec** |
| 2 | La planta 3D | La oficina isométrica con los personajes moviéndose |
| 3 | El editor de oficina | Poner, mover y rotar muebles; guardar el layout |

Este spec cubre **solo el 1**. Define además el modelo de estado que los
proyectos 2 y 3 van a consumir, así que es el que fija los contratos.

### Por qué este orden

El proyecto 2 es una piel sobre el estado que define el 1. Si se construye
primero, el resultado es una oficina vacía y preciosa. Con el 1 hecho, el 2
arranca con bots que ya tienen algo que contar, y la vista 3D se puede
reemplazar después sin tocar el motor.

### El primer empleado

De las cinco sub-áreas de Producción se contrata **una**: **Qué falta**.

No son dos bots. Mover entre locales y mandar a cortar son el primer y el
último escalón de la misma escalera, y el bot baja escalón por escalón hasta el
primero que puede resolver. Partirlo en dos daría dos bots que se pisan en el
medio y ninguno que sepa la respuesta completa.

Tela, Costos productivos y Seguimiento de nuevos productos quedan como
escritorios vacíos.

---

## 2. Lo que esto NO hace

Estos límites son parte del diseño, no una etapa pendiente.

- **No escribe en `tussy-produccion`.** El acceso es de solo lectura.
- **No escribe en la base del ERP**, ni toca el webhook de ventas, ni las
  fuentes de stock (Dragonfish, Tiendanube, MercadoLibre).
- **No ejecuta nada en sistemas externos.** No existe un lugar donde apretar un
  botón y que se corte una prenda.
- **Aprobar firma una orden, no la ejecuta.** El corte lo carga una persona en
  `tussy-produccion` como siempre. El movimiento entre locales lo hace quien lo
  hace hoy.
- **No manda mensajes ni notificaciones** en esta etapa. Las propuestas esperan
  en la app.

Lo que sí hace después de aprobar: el bot **verifica solo** si la orden se
cumplió, mirando los datos, y avisa cuando una orden firmada hace días nunca se
ejecutó.

---

## 3. El modelo de estado

Dos tablas nuevas en Neon (la base de tussy-app). Son el contrato que consumen
los tres proyectos.

### `agentes`

Quién trabaja en la oficina. Una fila por escritorio, ocupado o no.

```sql
CREATE TABLE agentes (
  id            text PRIMARY KEY,           -- 'produccion.que-falta'
  area          text NOT NULL,              -- 'Producción'
  sub_area      text NOT NULL,              -- 'Qué falta'
  nombre        text NOT NULL,              -- cómo se lo llama en la oficina
  estado        text NOT NULL DEFAULT 'vacante',
                -- vacante | activo | pausado | con_error
  config        jsonb NOT NULL DEFAULT '{}'::jsonb,
  aprueba       text[] NOT NULL DEFAULT '{alan}',
  ultima_corrida    timestamptz,
  ultimo_error      text,
  duracion_ms       integer,
  actualizado_en    timestamptz NOT NULL DEFAULT now()
);
```

Las veintidós filas se cargan de entrada. Las veinte sin agente quedan en
`vacante`: son los escritorios vacíos que el proyecto 2 dibuja apagados.

`estado` es lo que anima el personaje en la planta 3D. El proyecto 2 agrega un
estado efímero (`corriendo`) que no se persiste.

### `propuestas`

Lo que un agente propone. Es la bandeja de aprobación.

```sql
CREATE TABLE propuestas (
  id            bigserial PRIMARY KEY,
  agente        text NOT NULL REFERENCES agentes(id),
  clave         text NOT NULL,     -- identidad estable: 'cortar:50200:2'
  titulo        text NOT NULL,     -- 'Cortar 60 Remera Liberty talle 2'
  razonamiento  text NOT NULL,     -- el párrafo que Alan lee
  accion        jsonb NOT NULL,    -- la acción tipada (ver abajo)
  calculo       jsonb NOT NULL,    -- los números y el SQL que la generaron
  estado        text NOT NULL DEFAULT 'pendiente',
                -- pendiente | aprobada | descartada | caducada
                -- | cumplida | incumplida
  escalon       integer,           -- hasta dónde pudo bajar el bot (0..4)
  dirigida_a    text,              -- 'central' | 'produccion' | null
  creada_en     timestamptz NOT NULL DEFAULT now(),
  resuelta_en   timestamptz,
  resuelta_por  text,
  nota          text               -- por qué Alan la descartó, si la descartó
);

-- Un agente no puede tener dos propuestas pendientes para el mismo problema.
-- Es el invariante que hace que correr el bot dos veces no duplique nada, y
-- lo impone la base en vez de confiar en el código.
CREATE UNIQUE INDEX propuestas_una_pendiente
  ON propuestas (agente, clave) WHERE estado = 'pendiente';
```

El histórico sí admite repeticiones de la misma `clave`: si un problema vuelve
a aparecer meses después, es una propuesta nueva y la anterior queda en su
estado final.

**`clave`** es la identidad estable de la propuesta: si el bot corre mañana y
el problema sigue, reconoce que ya la propuso y no la duplica. Si el problema
desapareció, la pendiente pasa a `caducada`.

**`calculo`** guarda los números y la consulta. Es lo que respalda el botón
"ver el cálculo". Sin esto el bot pide confianza ciega; con esto, cada
propuesta es auditable hasta el dato crudo.

### Las acciones tipadas

Una por escalón. El `tipo` dice qué hay que hacer y a quién le toca.

```jsonc
// escalón 0 — mover entre locales
{ "tipo": "mover", "sku": "11167", "talle": "L",
  "desde": "Córdoba", "hasta": "Palermo", "cantidad": 4 }

// escalón 1 — central repone al local
{ "tipo": "enviar", "sku": "50200", "talle": "2",
  "producto": "REMERA LIBERTY", "hasta": "Palermo", "cantidad": 12 }

// escalón 2 — estampar un crudo y mandarlo
{ "tipo": "estampar", "sku": "50200", "talle": "2",
  "producto": "REMERA LIBERTY", "molde": "REMERA OVERSIZE",
  "cantidad": 12 }

// escalón 3 — no hay nada que pedir, viene en camino
{ "tipo": "avisar", "sku": "50200", "talle": "2",
  "producto": "REMERA LIBERTY", "corte": 97, "cantidad": 60 }

// escalón 4 — cortar, en lote
{ "tipo": "cortar", "molde": "REMERA OVERSIZE", "tela": "JERSEY 24/1",
  "color": "blanco", "cantidad": 120,
  "detalle": [ { "talle": "M", "cantidad": 40 },
               { "talle": "L", "cantidad": 40 },
               { "talle": "XL", "cantidad": 40 } ] }
```

`mover`, `enviar`, `avisar` y `cortar` salen hoy. `estampar` aparece cuando
exista el stock de crudos. La precisión de `avisar` depende del puente A2: sin
él nombra el molde y la familia, no el producto.

`cantidad` es lo que Alan puede editar antes de aprobar. Aprobar con otra
cantidad guarda la que él puso, no la propuesta.

---

## 4. El motor

### `lib/oficina.js`

```js
module.exports = {
  correrAgente,     // (sql, agenteId) → { propuestas, duracionMs }
  correrTodos,      // (sql) → resumen; lo llama el cron
  resolverPropuesta // (sql, id, 'aprobada'|'descartada', { cantidad, nota, usuario })
};
```

`correrAgente` carga el módulo del agente, lo ejecuta, concilia lo que devuelve
contra las pendientes que ya existen (crea las nuevas, caduca las que ya no
aplican, deja quietas las repetidas) y actualiza la fila en `agentes`.

Un agente que falla deja a su fila en `con_error` con el mensaje, y no tumba a
los demás.

### Un agente es un módulo

`lib/agentes/<area>/<sub-area>.js`:

```js
module.exports = {
  id: "produccion.que-falta",
  area: "Producción",
  subArea: "Qué falta",
  nombre: "Qué falta",
  async analizar(ctx) {           // ctx = { sql, prod, hoy, config }
    return [ /* propuestas sin guardar */ ];
  }
};
```

`ctx.sql` es Neon, `ctx.prod` el cliente de solo lectura de `tussy-produccion`.

### Los números salen de SQL, no del modelo

Regla dura: **el LLM nunca produce un número**. Las consultas calculan
velocidad, cobertura, stock y rinde; el modelo recibe las filas ya calculadas y
solo hace dos cosas:

1. **Prioriza** — cuáles de las 40 cosas que encontró merecen molestar a Alan.
2. **Redacta** — convierte la fila en el párrafo de `razonamiento`.

Esto es más barato, es reproducible, y hace que "nunca inventes un número" sea
una propiedad estructural en vez de una instrucción al prompt.

Un agente con cero filas no llama al modelo.

Modelo: `claude-opus-5`, el mismo que ya usa `lib/agente.js`.

---

## 5. El empleado: Qué falta

Ambas consultas se validaron contra la base real el 2026-12-07. Los resultados
están en la sección 8.

### Base común

```sql
-- Velocidad: unidades por día de los últimos 28 días, por sku+talle+local
-- Stock: la foto más reciente de la tabla stock
```

**Solo los cinco locales físicos**: Abasto, Dot, Palermo, La Plata, Córdoba.
Ver la sección 8 para por qué esto no es opcional.

### La escalera

El disparador es siempre el mismo: **un producto que se vende y no está en el
local**. Lo que cambia es la respuesta, y la respuesta depende de dónde esté la
prenda. El bot baja escalón por escalón y se detiene en el primero que puede
probar con datos:

| # | Pregunta | Dónde se mira | Si la respuesta es sí | ¿Corre hoy? |
|---|----------|---------------|-----------------------|-------------|
| 0 | ¿Otro local lo tiene parado? | `ERP.stock` | Mover entre locales | **sí** |
| 1 | ¿Hay que reponer desde central? | no hace falta mirar nada | Avisar al encargado de central | **sí** |
| 2 | ¿Hay prenda en crudo? | `tussy-produccion.prendas_stock` (`disponible`) | Estampar y mandar | enero |
| 3 | ¿Ya está cortado y en taller? | `tussy-produccion.prendas_stock` (`taller`) | No pedir nada: viene en camino | **sí**, a nivel molde |
| 4 | Nada de lo anterior | — | Cortar | **sí** |

**El escalón 1 no es una consulta de stock, es el circuito como funciona hoy.**
Central es la que manda toda la mercadería a los locales, y hoy la manda sin
stock por detrás: el local no tiene un producto y le avisa a un encargado de
central que tiene que reponerlo. El bot no reemplaza eso, lo adelanta — ve en
los datos que un producto se agotó y a qué velocidad se vendía, antes de que el
local lo note y pida. Esa es toda la función del primer empleado: **ser el que
se da cuenta.**

El stock detrás de central llega con los crudos en enero. Hasta entonces el
escalón 2 lo contesta una persona: la propuesta se dirige a central con la
pregunta puesta, y si central contesta *no hay*, la misma propuesta se
re-dirige a producción sin que nadie la vuelva a escribir. El escalón al que
llegó queda en `escalon`, así que cuando el dato exista el bot baja solo lo que
antes contestaba una persona y el resto del diseño no cambia.

El escalón 3 sí tiene el dato: 12.436 prendas en taller en `prendas_stock`. Lo
que le falta es precisión — sin el puente de la decisión A2 contesta a nivel
molde y familia, no a nivel producto. Igual sirve, y mucho: una propuesta de
cortar remeras que avisa *"hay 340 remeras de este molde en taller"* evita el
pedido duplicado, que es el error caro.

### Escalón 4 — cortar

Un producto llega al último escalón cuando **no hay una sola unidad en toda la
red** y sigue teniendo demanda.

```sql
WITH vel AS (
  SELECT sku, talle, producto_norm, sum(cantidad)/28.0 dia
    FROM ventas
   WHERE fecha >= current_date - 28 AND cantidad > 0
     AND sku <> '' AND talle <> '' AND local = ANY($locales)
   GROUP BY 1,2,3),
red AS (
  SELECT sku, talle, sum(cantidad) q FROM stock
   WHERE fecha = (SELECT max(fecha) FROM stock) AND local = ANY($locales)
   GROUP BY 1,2)
SELECT v.*, coalesce(r.q,0) AS en_red
  FROM vel v LEFT JOIN red r USING (sku, talle)
 WHERE coalesce(r.q,0) = 0 AND v.dia >= 0.25
 ORDER BY v.dia DESC;
```

**El `LEFT JOIN` es obligatorio.** Un producto agotado en los cinco locales no
tiene fila en `stock`; con un `JOIN` normal desaparece justo el caso que
buscamos. Probado: con inner join la consulta devuelve cero filas.

Se ordena por velocidad, no por días de cobertura: entre cuarenta productos
todos en cero, el que vende 0,75/día pesa tres veces más que el que vende 0,25.

**La cantidad sale de dos números medidos, ninguno configurado a mano:**

```
cantidad = velocidad del sku+talle  ×  duración de la familia
```

- **Velocidad** — unidades por día, de `ventas`. Hay historia desde 2024-01-02,
  así que este número es sólido.
- **Duración** — cuántos días tarda en agotarse una prenda de esa familia, medido
  sobre las fotos diarias de `stock`: desde el primer día que aparece con stock
  hasta el último. Las fotos arrancan el 2026-07-30, así que hoy hay 45 ciclos
  completos medibles y el número mejora cada mes. Lo medido hasta ahora está en
  la sección 8.

No hay mínimo de corte, pero cortar en cantidad rinde más, así que la propuesta
**no es de un sku suelto**: el bot agrupa los candidatos que comparten molde,
tela y color en una sola orden, y propone el lote. Mientras no exista el puente
producto↔molde (decisión A2) agrupa por familia y color, que es lo que se puede
probar hoy.

**La tela** se consulta en `tussy-produccion` y entra en el razonamiento:
cuántos kg hay de la tela del modelo y, con el rinde del último corte, para
cuántas prendas alcanza. Si no hay dato de tela, la propuesta lo dice en vez de
callarlo.

### Escalón 0 — mover entre locales

Se mueve cuando un local tiene unidades paradas y otro las vende y no las tiene.
Es el escalón más barato de todos: no produce nada.

**Toda la mercadería pasa por central**, así que la propuesta se dirige al
encargado de central y no a los dos locales. El circuito es el mismo que el del
escalón 1; lo único que cambia es de dónde sale la prenda. Ningún local le manda
a otro directo.

```sql
-- h: stock de hoy por local      vel: velocidad por local
SELECT h.sku, h.talle, h.local AS sobra, h.q AS tiene,
       d.local AS falta, d.dia AS vende, coalesce(hd.q,0) AS le_quedan
  FROM hoy h
  JOIN vel d  ON d.sku=h.sku AND d.talle=h.talle
             AND d.local<>h.local AND d.dia >= 0.25
  LEFT JOIN hoy hd ON hd.sku=d.sku AND hd.talle=d.talle AND hd.local=d.local
  LEFT JOIN vel hv ON hv.sku=h.sku AND hv.talle=h.talle AND hv.local=h.local
 WHERE h.q >= 5
   AND coalesce(hv.dia,0) < 0.08          -- parado en el local que lo tiene
   AND coalesce(hd.q,0)/d.dia < 5         -- menos de 5 días donde se vende
 ORDER BY d.dia DESC;
```

Cantidad propuesta: lo que cubre 30 días en el local que vende, sin dejar al
local que cede por debajo de su propio consumo.

### Los escalones no se pisan

Por construcción: el escalón 0 exige stock en algún local, el 4 exige cero en
toda la red. Un producto cae en uno o en el otro, nunca en los dos, y la
escalera garantiza el orden: nunca se manda a cortar algo que está parado a 600
km de donde se vende.

### La verificación

En cada corrida, cada bot revisa sus propias órdenes aprobadas:

- **Cortar**: busca en `tussy-produccion.cortes` un corte posterior a la
  aprobación que incluya ese modelo. Si a los 10 días no apareció, abre una
  propuesta de tipo aviso y marca la original `incumplida`.
- **Mover**: compara el stock por local contra el de la fecha de aprobación.

---

## 6. El acceso a `tussy-produccion`

`lib/produccion.js`, calcado del patrón que ya usa `lib/kalyz.js` para KALYZ.

```js
module.exports = { clienteProduccion, telaDisponible, rindePorModelo, cortesDesde };
```

- Variable nueva: **`PRODUCCION_DATABASE_URL`**, en Vercel y en
  `.env.development.local`. No va al código ni al repo.
- **Solo lectura.** El usuario de base debe tener `SELECT` y nada más. Si el
  permiso no existe, el módulo se retira solo y lo dice, igual que hace
  `lib/telas.js` hoy.
- Lee las vistas que ya existen: `telas_stock`, `cortes_rinde_color`,
  `prendas_stock`, `cortes`.
- Si la base no responde, los bots siguen funcionando sin el dato de tela y lo
  declaran en el razonamiento.

**Pendiente operativo**: hoy la base de `tussy-produccion` no está deployada
(no hay `.vercel`) y se accede con las credenciales de `.env.local` de ese
proyecto. Hay que crear un usuario de solo lectura dedicado antes de poner esto
en producción.

---

## 7. Cuándo corre y cómo se ve

### Cron

Una entrada nueva en `vercel.json`:

```jsonc
{ "path": "/api/cron/oficina", "schedule": "30 9 * * *" }   // 6:30 ART
```

Separada del cierre de las 03:05 a propósito: el cierre ya hace mucho, y los
bots necesitan que la ingesta del día esté cerrada antes de correr.

### API

`api/oficina.js`, con sesión igual que el resto:

| Acción | Qué hace |
|---|---|
| `GET ?action=planta` | Las 22 filas de `agentes` + cuántas pendientes tiene cada uno |
| `GET ?action=propuestas&agente=` | Las propuestas, filtrables por estado |
| `GET ?action=calculo&id=` | El `calculo` de una propuesta |
| `POST ?action=resolver` | Aprobar o descartar, con cantidad y nota |
| `POST ?action=correr` | Correr un agente a mano |

Quién puede aprobar sale de `agentes.aprueba`, no de una bandera de admin: el
endpoint valida que el usuario esté en ese array. Arranca en `{alan}` para los
22 agentes. Habilitar a Nico en Producción es un `UPDATE` de una fila. Para que
Nico y Fede entren a la pantalla hay que sumar `oficina` a su lista `ve` en
`lib/usuarios.js`; leer y aprobar son dos permisos distintos.

### Pantalla

Una página deliberadamente fea: `/oficina` con la lista de agentes y las
propuestas pendientes con Aprobar / Cambiar cantidad / Descartar / Ver el
cálculo. **No se invierte en diseño acá** — esta pantalla la reemplaza el
proyecto 2. Existe para operar los bots mientras tanto.

---

## 8. Lo que encontramos en el relevamiento

Medido contra la base real el 2026-12-07. Está acá porque son las trampas que
hacen fallar a este tipo de sistema en silencio.

### La tabla `stock` solo tiene los cinco locales físicos

Tiendanube y MercadoLibre aparecen en `ventas` pero no en `stock`. Una consulta
que no los excluya reporta "quedan 0" para cada SKU online, que es falso: no es
que no haya stock, es que no hay dato.

La primera versión de la consulta devolvía puras filas de Tiendanube con
"0 días de cobertura". El bot hubiera inundado la bandeja de falsas alarmas
todos los días hasta que Alan dejara de abrirla.

`lib/stock.js` ya tiene `fetchStockTN` y `fetchStockWoo`, pero no escriben en
la tabla `stock`. Integrarlos es trabajo de otro proyecto.

### Cobertura de datos

| Tabla | Estado |
|---|---|
| `stock` | 5 locales, foto diaria al día, 870–920 SKUs c/u, **97% con talle** |
| `ventas` locales físicos y MELI | talle y color al **87–100%** |
| `ventas` Tiendanube | talle **52%**, color 53%, sku 43% |
| `tussy-produccion` | 77 telas, 102 cortes, último del **2026-12-04**, en uso |

Tiendanube viene flojo y es el canal de más volumen (5.469 líneas en 30 días
contra 1.922 de Abasto). No afecta a este bot porque trabaja sobre
locales físicos, pero limita cualquier bot futuro que razone demanda online.

### Resultado real de las consultas

Escalón 4 — cortar, cero en los cinco locales, ordenado por velocidad:

```
REMERA LIBERTY       t2    0,75/día
REMERA AMBERLINE     tS    0,68/día
REMERA ROOT          tM    0,61/día
REMERA TAIL          tS    0,57/día
BERMUDA TRUST        tL    0,54/día
```

Mover entre locales:

```
sku 11167 tL   Córdoba tiene 6 parados  →  Palermo vende 0,32/día y le queda 1 (3,1 días)
sku 50125 t1   Córdoba tiene 5 parados  →  Dot     vende 0,29/día y le quedan 0
sku 9993  t3   Palermo tiene 8 parados  →  La Plata vende 0,25/día y le quedan 0
```

### Cuánto dura una prenda

Medido sobre las fotos diarias de `stock`, tomando solo los productos que
nacieron y se agotaron dentro de la ventana de fotos:

```
REMERA     33 casos   prom 48 días   mediana 54 días   arrancando con 13 unidades
CAMPERA     5 casos   prom 44 días   mediana 39 días   arrancando con 10 unidades
```

45 ciclos completos en total. Es poco, pero es medición y no suposición, y
crece todos los meses: las fotos arrancan el 2026-07-30, así que hoy la ventana
es de 131 días y todo lo que tarde más queda cortado por el borde. El horizonte
de 60 días que iba por defecto resultó razonable, pero ahora sale del dato.

### `tussy-produccion` piensa en moldes, el ERP en productos

Son dos vocabularios distintos y **nada los une**:

| | `tussy-produccion` | ERP |
|---|---|---|
| Unidad | molde | producto comercial |
| Ejemplos | BERMUDA BASIC, OXFORD SPANDEX, BUZOS C/ CAPUCHA | REMERA LIBERTY, REMERA RED DEUS |
| Cuántos | 66 modelos activos, 10 tipos de prenda | 115 remeras distintas en 90 días |
| Talles | XS, S, M, L, XL, XXL | esos **más** 1, 2, 3, 4 y 36 a 46 |

La relación es de muchos a uno: muchos productos comerciales salen del mismo
molde, y la diferencia entre ellos es la estampa. Hoy lo único que cruza es la
familia (REMERA ↔ Remera) y parte de los talles. `REMERA LIBERTY talle 2` —el
primer candidato a corte— tiene un talle que `tussy-produccion` no conoce.

Hay además familias enteras que **no tienen molde porque no se producen**:
GORRA (35 productos), BOLSO, MOCHILA, CARTERA, PIN, COOKIE. Eso da una regla
limpia y sacada del dato: si la familia no existe en `tipos_prenda`, el
producto se compra, y nunca pasa del escalón 1.

### El stock de crudos todavía no es un stock

`prendas_stock` muestra 57.957 unidades `disponible` y 12.436 en `taller`. El
primer número **no se puede usar como stock de crudos**, y conviene entender por
qué antes de que un bot lo informe como si lo fuera:

- Se cortaron 72.702 prendas en 102 cortes.
- Las 630 recepciones vuelven **todas** con destino `disponible`. Ninguna vuelve
  como `terminado`.
- Movimientos de tipo `finalizado`: **cero**.
- Envíos por fin: Costura 164 envíos / 70.665 prendas, Nevado 6 envíos.
  **Estampado: ninguno**, aunque existe como proceso en `fines_envio`.

O sea: entran al pool y nunca salen. Lo único que descarga son mermas (-82) y
reaperturas (-2.300). Las 57.957 no son prendas en el depósito, son el
acumulado de todo lo cortado. Para que el escalón 2 funcione hay que registrar
la salida —el estampado y el terminado—, no cargar un número inicial. Esto es
lo que Alan ya tenía previsto para enero.

---

## 9. Decisiones

Las cuatro quedaron contestadas el 2026-12-07. Lo que sigue abierto son tres
puentes que la respuesta de A dejó a la vista.

### A. Cómo se repone — CONTESTADO

No se maneja por drops. Hay productos que no se repiten, pero no es la regla:
**las prendas se tienen en crudo y se termina a demanda de lo que el negocio
necesite.** De ahí sale la escalera de la sección 5, que es el modelo de Alan
puesto en consultas.

El botón "No reponer nunca" se mantiene, pero cambia de rol: ya no es el
mecanismo para descubrir los drops, es la excepción para el producto que
efectivamente no se repite.

Los escalones 0 y 4 corren hoy. Los tres del medio necesitan esto:

#### A1. El stock de central — no es bloqueante

Central existe y es la que manda toda la mercadería a los locales, pero **hoy
manda sin stock por detrás**: no hay fila de central en `ERP.stock`, y
`tussy-produccion` nunca llega al estado `terminado`. Eso no traba nada, porque
el circuito de hoy tampoco consulta un stock — el local avisa que le falta y
central repone. El bot entra ahí, adelantando el aviso.

Cuando en enero exista el stock de crudos, central pasa a tener un número
detrás y el escalón 2 se automatiza. Ahí hay que decidir dónde vive ese número:
una ubicación más en `ERP.stock` alimentada como los locales, o el estado
`terminado` en `tussy-produccion`. **Las dos funcionan con este diseño**, así
que la decisión no bloquea el proyecto 1.

#### A2. El puente producto ↔ molde — el que más traba

Sin él los escalones 2 y 3 no se pueden evaluar: el bot no tiene forma de saber
de qué molde sale una RED DEUS. Ver la sección 8 para el tamaño del hueco.

**Propuesta**: una tabla `producto_molde` en el ERP, cargada con el mismo patrón
que todo lo demás. El bot propone el mapeo —por familia, tela y parecido de
nombre— y se confirma con un click. Son 115 remeras, pero agrupadas por molde
son unas pocas docenas de decisiones, y se hacen una sola vez. Lo mismo para el
puente de talles, que es una tabla de seis filas.

Esto merece su propio spec chico. No es parte del motor.

#### A3. Registrar la salida del crudo — es el paso de enero

Esto es lo que Alan tiene previsto para enero, y es la condición del escalón 2.
Mientras el estampado y el terminado no se registren, el pool solo crece y el
número no sirve para decidir (ver la sección 8). Es trabajo de proceso en
`tussy-produccion`, no de este proyecto. El bot lo tolera sin cambios: si el
dato no es confiable, el escalón 2 lo contesta una persona.

Lo que **sí** se puede usar hoy de `tussy-produccion` es `taller`: las 12.436
prendas en taller son un dato limpio, porque un envío a taller se registra
siempre. Ese es el escalón 3.

### B. El horizonte de corte — CONTESTADO

No es una constante configurable: es un dato, y medirlo es trabajo del área de
datos. La medición está en la sección 8 y la fórmula en la sección 5. Hoy son
45 ciclos completos; dentro de seis meses van a ser varios cientos y el número
va a ser bueno sin que nadie toque nada.

### C. El mínimo de corte — CONTESTADO

No hay mínimo, pero cortar en cantidad rinde más. Por eso la propuesta es un
**lote** agrupado por molde, tela y color, no un sku suelto. Mientras falte A2,
agrupa por familia y color.

### D. Quién aprueba — CONTESTADO

- **Alan** — todo, desde el día uno.
- **Nico** — Producción, una vez probado el bot.
- **Fede** — Producto.

Así que no es una bandera de admin: cada agente tiene dueño. `agentes` lleva la
columna `aprueba text[]` con los usuarios que pueden resolver sus propuestas, y
arranca en `{alan}` para todos. Habilitar a Nico después es cambiar una fila, no
refactorizar los permisos.

---

## 10. Criterios de aceptación

 1. Las 22 filas de `agentes` existen; 1 en `activo`, 21 en `vacante`.
 2. El cron corre a las 6:30 ART y deja `ultima_corrida` al día.
 3. Ninguna consulta del bot incluye Tiendanube ni MercadoLibre.
 4. El escalón 4 usa `LEFT JOIN` y encuentra los productos en cero.
 5. Los escalones 0, 1, 3 y 4 producen propuestas sin depender de enero.
 6. Toda propuesta de cortar informa cuántas prendas del mismo molde o familia
    hay en taller, para no pedir dos veces lo mismo.
 7. La cantidad propuesta sale de velocidad × duración medida, no de una
    constante escrita en el código.
 8. Las propuestas de cortar vienen agrupadas en lote, no una por sku.
 9. Un producto de una familia que no existe en `tipos_prenda` —GORRA, BOLSO,
    PIN— nunca genera una propuesta de cortar.
10. Cada propuesta guarda en `escalon` hasta dónde pudo bajar el bot.
11. Resolver una propuesta dirigida a central con "no hay" la re-dirige a
    producción sin crear una propuesta nueva.
12. Ningún producto aparece a la vez en una propuesta de cortar y una de mover.
13. Cada propuesta guarda su `calculo` y la pantalla lo muestra.
14. Aprobar con otra cantidad guarda la de Alan.
15. Aprobar lo valida el endpoint contra `agentes.aprueba`.
16. Correr el bot dos veces seguidas no duplica propuestas.
17. Una propuesta cuyo problema desapareció pasa a `caducada` sola.
18. `PRODUCCION_DATABASE_URL` caída: el bot corre igual y lo dice.
19. El usuario de `tussy-produccion` no tiene permiso de escritura.
20. Ningún camino de código escribe en el ERP, Dragonfish, TN o MELI.
21. Un agente que falla no tumba a los otros.

---

## 11. Fuera de alcance

- **La planta 3D** (proyecto 2): Three.js, cámara isométrica, personajes.
- **El editor de oficina** (proyecto 3).
- **Los otros veintiún agentes.**
- **El puente producto ↔ molde** (decisión A2): spec propio.
- **Registrar el estampado y el terminado** en `tussy-produccion` (A3): es
  trabajo de proceso, no de este proyecto.
- **Stock de canales online** en la tabla `stock`.
- **Notificaciones** por Telegram o push.
- **Ejecución automática** de cualquier acción en cualquier sistema.
