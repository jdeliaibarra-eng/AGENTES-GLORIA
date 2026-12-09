# Agente de Transporte (TMS) · fase 1: flujo normal

Rama `hasta-transporte` (parte de `hasta-almacen`). Ejecutar **una vez** `sql/07_transporte_tms.sql` (y `sql/08_ventana_recepcion.sql` para el horario de recepción) en Supabase (después de 01 a 06).
Pantalla: pestaña **Transporte** (personal de Gloria).

## Flujo

| Paso | Quién | Qué pasa | Evento (origen → destino) |
|---|---|---|---|
| 1. Recibir carga | Agente TMS | Toma la carga autorizada por el WMS y crea un viaje por requisito (seco / refrigerado) | `SOLICITAR_TRASLADO` WMS → TMS |
| 2. Planificar | Agente propone, **Jefe de transporte** confirma | Vehículo compatible, disponible y con capacidad que mejor se ajusta; salida, llegada estimada y ventana | `PLANIFICAR_TRASLADO` TMS → ERP |
| 3. Despachar | Almacén emite la guía; Transporte confirma | Con guía vigente, sale la carga: baja el stock físico y la reserva del lote a la vez; pedido `DESPACHADO` | `DESPACHO_CONFIRMADO` TMS → ERP |
| 4. Seguir | Conductor | Lecturas de temperatura (refrigerado) y llegada; alerta si llega fuera de ventana o la temperatura sale del rango | `LECTURA_TEMPERATURA`, `HITO_VIAJE` |
| 5. Entregar | Conductor | Constancia: receptor, cajas recibidas por producto, observación; pedido `ENTREGADO` o `ENTREGADO_PARCIAL` | `ENTREGA_CONFIRMADA` TMS → ERP |

Estados del pedido por hito: `PREPARADO_PARCIAL` → `PREPARADO` → `DESPACHADO_PARCIAL` → `DESPACHADO` → `ENTREGADO_PARCIAL` → `ENTREGADO`.
`ENTREGADO_PARCIAL` también significa «hay saldo por entregar»: el pedido no se reduce, se conserva el resto.

## Guía de remisión (la emite el ALMACÉN) y trazabilidad

La guía de remisión **remitente** se emite en el **almacén / despacho, antes de que salga la mercadería**; Transporte no la genera: la usa.
1. Transporte planifica el viaje (vehículo y conductor) → el almacén ve «Falta la guía» en su pantalla.
2. El operario del almacén pulsa **Emitir guía de remisión**: se controlan los lotes (liberado, vigente, cantidad conforme) y se registra la guía con productos, cantidades por lote, punto de partida y llegada, motivo del traslado (venta), vehículo y conductor. Evento `EMITIR_GUIA_REMISION` WMS → TMS.
3. **Sin guía vigente, Transporte no puede confirmar el despacho.** Si la guía tiene un error, el almacén la **anula con motivo** (solo mientras el viaje está planificado); el número no se reutiliza y se emite otra. Con una guía vigente no se reprograma el viaje (primero se anula).
4. Si hay transbordo por avería, la guía vigente toma el nuevo vehículo y conductor.

Datos: tabla `guias_remision` (índice único parcial: una sola guía vigente por viaje; número correlativo `T001-00000001`), tipo `GRE_REMITENTE`, modalidad `TRANSPORTE_PRIVADO`, estado `EMITIDA` → `ENTREGADA` / `ENTREGADA_CON_DIFERENCIA` / `NO_ENTREGADA` / `RETORNADA`, o `ANULADA`. Cadena de trazabilidad: ID de pedido → orden de preparación (`OPR-…`) → carga (`CAR-…`) → viaje (`VIA-…`) → guía; la constancia de entrega guarda el número de la guía.

- **GRE remitente vs. transportista (fuente externa, NO son las PPT):** según la norma SUNAT (gob.pe y guías de proveedores de facturación), el remitente emite la guía antes del traslado; la GRE transportista corresponde a un transportista tercero contratado. Gloria usa **flota propia (transporte privado, supuesto G6)**, por eso solo se modela la GRE remitente. Esto no está en las PPT.
- De las PPT: S11/Andina («salida y documento de transporte», controles antes de despachar) y S14 (relacionar entrega física y factura). El nombre «guía de remisión», la serie T001 y los campos son complemento propio. No se simula la emisión electrónica ante SUNAT. Finanzas usará la correlación pedido–entrega–guía.
- Si no se ha ejecutado `sql/07_transporte_tms.sql`, la pantalla del almacén sigue funcionando sin la sección de guías.

## Ventana de recepción: el horario que dice el cliente

La **ventana de entrega** ya no es fija: es la **disponibilidad del cliente** para recibir ese día («el médico solo puede de tal hora a tal hora»). La captura el **Agente Comercial** y Transporte la usa.
1. **Primera vez** (sin horario previo en esa dirección): después de confirmar la dirección, el agente pregunta de forma abierta: «¿En qué horario pueden recibir el pedido ese día? Por ejemplo, de 9:00 a 13:00». El cliente lo dice en lenguaje natural («de 9 a 1 pm», «entre las 10 y las 14») o con los dos campos de la pantalla.
2. **Siguientes veces**: el agente solo pide **confirmar** el último horario de esa dirección, igual que con la dirección: «¿Confirmas que ese día pueden recibir el pedido de 09:00 a 13:00? Si solo pueden en otro horario, dime cuál». Si el cliente dice otro horario en lugar de confirmar, ese pasa a ser el habitual. Si cambia la dirección, se vuelve a preguntar.
3. **Sin horario confirmado no se confirma el pedido** (queda como paso pendiente, junto a dirección, pago y entrega). Está incluido en la firma de condiciones de la confirmación final.
4. **Transporte** lo recibe con la carga (`destino.ventana_cliente`): la ventana del viaje es la del cliente y la **salida se programa para llegar al abrir su ventana**, sin salir antes de la hora base del almacén (06:30). Las alertas de retraso y la llegada se miden contra ese horario. Si su ventana termina antes de la primera llegada posible (08:00), no se planifica y hay que coordinar otro horario con el cliente. Sin horario (pedidos anteriores) se usa la ventana por defecto 08:00-12:00.

Reglas del horario (supuestos propios): entre 06:00 y 20:00, mínimo 60 minutos de margen y que termine a las 08:00 o después. Datos: `cotizaciones.ventana_*` y `direcciones_entrega.ventana_habitual_*` (`sql/08_ventana_recepcion.sql`; sin ese script el flujo sigue como antes). **Teoría:** S11 (TMS: secuencia y horarios) y S13 (entrega a tiempo) sustentan medir la entrega contra un horario; **las PPT no dicen que el cliente fije su horario de recepción**: es un complemento de G6.

## Qué sale de la teoría (PPT)

- **S11, TMS**: capacidad del vehículo, secuencia y horarios de reparto, constancia de entrega; el TMS recibe la carga autorizada y reporta hitos.
- **S11, Teoría 12**: pedido, preparación, despacho y entrega son hitos distintos → un estado por hito; la salida del almacén no es la entrega.
- **S11, integración**: el ID de pedido correlaciona los eventos; bitácora inmutable; clave de idempotencia (no se crea dos veces el viaje, el despacho ni la entrega).
- **S11, Teoría 13**: nivel de servicio = completo y a tiempo. La pantalla muestra el indicador contra la **promesa vigente** y contra el **pedido original** (la teoría pide definir cuál se usa).
- **S11, alertas y agentes**: evento, evidencia, prioridad, plazo y responsable; el agente propone y avisa, no promete fechas ni libera/bloquea producto. Una lectura de temperatura no prueba por sí sola una no conformidad: decide Calidad.
- **S11, IoT**: la lectura lleva valor, unidad, momento y contexto (viaje y vehículo).
- **Caso Andina (S7/O2C)**: controles antes de despachar (lote liberado y vigente, producto correcto, cantidad) y entrega con receptor, cantidad y observación.

## Supuestos propios (NO están en las PPT)

- Flota, capacidades y conductores (`sql/07`): VEH-01 a VEH-05.
- Horario: salida 06:30, 90 min de ruta, ventana de entrega 08:00-12:00.
- Rango de temperatura 0 a 6 °C para lo refrigerado.
- Un viaje por carga y requisito, con estructura para varias paradas; **no hay optimización de rutas**.
- Descontar el stock al despachar (la teoría no fija en qué momento baja el inventario).
- Nombres de estados y eventos.

## Excepción 1 · Reprogramación de la entrega

Pestaña Transporte → «Reprogramar la entrega» (solo viajes por planificar o planificados; uno en trámite por viaje).

1. **Solicitud** (cliente o Gloria): nueva fecha, motivo. El agente valida: fecha real y no anterior a hoy, distinta de la vigente, sin trámite abierto y con el lote aún vigente en esa fecha. No cambia nada todavía.
2. **Decisión de Jefatura Comercial** (aprobar, o rechazar con comentario): cambiar una promesa es de quien tiene la autoridad (S10).
3. **Aceptación del cliente** solo si la propuso Gloria (si la pidió el cliente, su pedido ya es la aceptación).
4. **Aplicación**: el viaje pasa a la versión 2, se libera el vehículo y vuelve a «por planificar». La promesa original se conserva, así el indicador mide contra la fecha vigente y contra la original.
- Si el viaje ya salió (en ruta), no se reprograma: sería un rechazo o entrega fallida (excepción pendiente).
- Eventos: `SOLICITAR_REPROGRAMACION`, `DECIDIR_REPROGRAMACION`, `RESPONDER_REPROGRAMACION`, `REPROGRAMAR_ENTREGA` (con versión).
- Supuesto propio: la teoría no detalla este flujo; se arma con S10 (promesa, autoridad, versiones), S11 (alertas y escalamiento) y Teoría 13 (promesa original vs modificada).
- Límite: no se actualiza la fecha de la promesa en el pedido comercial (solo en el viaje y la bitácora); falta la integración final con el ERP.

## Excepción 2 · Accidente, bloqueo o avería en ruta

En un viaje **en ruta**: «Reportar accidente, bloqueo o avería».

1. **Reporte del conductor** (evidencia): tipo, qué ocurrió, hora, demora estimada y si el vehículo puede continuar.
2. **El agente calcula el efecto**: nueva llegada prevista contra la ventana; alerta ALTA al jefe de transporte (evento, evidencia, prioridad, plazo, responsable). Si el producto es refrigerado, alerta además a **Calidad** (cadena de frío): el agente no libera ni bloquea el lote.
3. **Decisión del jefe de transporte**: *continuar* (actualiza la llegada prevista) o, si el vehículo no puede seguir, *reemplazar* por otro del mismo tipo, libre y con capacidad (el original queda «averiado»).
4. Mientras haya un incidente abierto no se puede registrar la llegada. Si la nueva llegada queda fuera de la ventana, se alerta a Jefatura Comercial para **informar** al cliente: el agente no cambia la promesa (si hace falta, se reprograma por la excepción 1).
- Eventos: `INCIDENTE_EN_RUTA`, `RESOLVER_INCIDENTE`.
- Supuestos propios (no están en las PPT): protocolo y opciones de decisión, demora máxima reportable de 480 min, el vehículo averiado no vuelve solo a «disponible» (mantenimiento fuera de alcance), el tiempo de transbordo se toma de la demora estimada.
- No cubierto aquí: carga dañada o robada, que se trata en el rechazo / entrega fallida.

## Excepción 3 · Rechazo total o entrega fallida, con retorno de cajas al almacén

En un viaje **en destino**: «Entrega fallida / rechazo total». 
1. **Registro con evidencia** (conductor): motivo (cliente ausente, rechazo total, dirección incorrecta, etc.), quién rechazó y observación. Viaje `ENTREGA_FALLIDA`; pedido `ENTREGA_FALLIDA` si no hay otra carga en camino; guía `NO_ENTREGADA`. Alerta a Jefatura Comercial y al jefe de transporte (evento, evidencia, prioridad, plazo, responsable).
2. **Retorno al almacén**: se registran las cajas que vuelven por lote y su condición. Cada retorno crea un **lote de retorno `RET-<lote>-<n>` en `EN_INSPECCION`**: no vuelve a stock vendible hasta que Calidad decide (liberar, bloquear o descartar) y el almacén lo ubica, con el flujo de recepción/calidad ya existente. Viaje `RETORNADO`; carga `CERRADA_CON_RETORNO`; guía `RETORNADA`.
3. **Reenvío del saldo**: lo decide Jefatura Comercial (nuevo compromiso con el cliente); el agente no vuelve a reservar por su cuenta.
- Indicador de cumplimiento: cuenta la entrega fallida como no cumplida frente al compromiso (S13: completa y a tiempo).
- Eventos: `ENTREGA_FALLIDA`, `RETORNO_ALMACEN`. Un rechazo total ya no se registra como constancia de entrega: se dirige a este flujo.
- Supuestos propios: lista de motivos y condiciones de retorno, lote de retorno en inspección, reenvío manual.

## Excepción 4 · Sin vehículo con capacidad: dividir el viaje

Si ningún vehículo compatible, libre y con capacidad puede llevar el viaje, la alerta `SIN_VEHICULO` incluye una **propuesta de división** (el agente propone; el jefe de transporte confirma).
- El viaje original queda `DIVIDIDO` y se crean viajes hijos `<viaje>-A`, `-B`… (máximo 4) con `id_viaje_origen`; la suma de cajas se conserva y cada hijo conserva sus lotes y requisito de frío.
- Cada viaje hijo se planifica, recibe su guía (almacén), se despacha y se entrega por separado; el pedido avanza por hitos.
- Supuesto propio: máximo de partes y regla de reparto (S11 solo dice que el TMS considera la capacidad del vehículo). Si la división no alcanza (un solo vehículo posible y ocupado), queda la alerta.

## Excepción 5 · Confirmación de entrega que el ERP no recibe

Al confirmar la entrega, el TMS envía un **acuse al ERP** (`acuses_erp`). Si el ERP no responde (se puede simular «ERP no disponible»):
- El acuse queda `NO_RECIBIDO`, con reintentos automáticos (máximo 3) y alerta `ENTREGA_NO_RECIBIDA_ERP`. **El estado del pedido no avanza a entregado mientras haya un acuse sin recibir**: no se factura sobre una entrega que el ERP no conoce.
- Salidas: *reintentar envío* o **conciliar manualmente** (responsable + evidencia obligatoria, ≥ 10 caracteres), que deja el acuse `CONCILIADO_MANUAL` y sincroniza el pedido.
- Fuente: S14 (entrega no recibida por el ERP → conciliación; correlación pedido–entrega–factura) y S11 (el TMS reporta la entrega al ERP). Supuestos propios: 3 reintentos y la simulación de caída del ERP.

## Incidente: ubicación y «no se puede estimar»

**Qué se agregó**
- **Ubicación del conductor.** El sistema no sigue al vehículo de forma continua: no hay GPS conectado. Lo que existe son *lecturas de ubicación* (`LECTURA_UBICACION`) con referencia y/o coordenadas, hora, viaje y vehículo, inmutables en la bitácora, igual que la temperatura. El conductor las reporta con «Reportar ubicación»; la última se muestra en el viaje, junto al recorrido reportado.
- **El incidente exige ubicación** (referencia o coordenadas). Esa posición queda también como lectura del viaje.
- **«No se puede estimar la demora».** Se registra el incidente sin demora y sin hora de llegada prevista. La alerta lo dice, no se promete hora al cliente, y el incidente **no se puede resolver** hasta registrar la estimación (`ACTUALIZAR_ESTIMACION`), que recalcula la llegada y si cae fuera de la ventana. Con vehículo inoperable la estimación debe ser > 0.

**Qué sale de la teoría (S11)**
- IoT: un sensor informa ubicación, y el dato lleva identificador, unidad, momento y contexto; hay que prever pérdida de señal.
- «Una buena estrategia declara qué no sabe todavía»: se declara «sin estimar» en vez de inventar un dato.
- Alertas con evento, evidencia, prioridad, plazo y responsable; el agente propone, decide el jefe de transporte.

**Supuestos propios de G6 (no están en las PPT)**
- El conductor reporta la ubicación a mano; con telemática real llegaría como lectura de GPS con el mismo contrato.
- Texto libre de referencia hasta 150 caracteres; coordenadas opcionales.

**Límites:** no hay seguimiento continuo ni modelado de pérdida de señal; no se valida que la ubicación reportada sea coherente con la ruta.

## Modo conductor (GPS del celular)

**Cómo funciona.** En un viaje en ruta, Transporte ve «Modo conductor (GPS del celular)» con un enlace. El conductor lo abre en su celular y pulsa *Iniciar seguimiento GPS*: el navegador pide permiso de ubicación (Geolocation API, sin claves ni costo) y envía la posición cada 30 s mientras la pantalla esté abierta. El panel de Transporte muestra la última posición en un mapa de OpenStreetMap, se actualiza solo cada 15 s y guarda cada posición como `LECTURA_UBICACION` (fuente `GPS`) en la bitácora inmutable. Para la presentación, el botón *Simular recorrido* envía una ruta de prueba Lurín → Surco marcada como `GPS_SIMULADO`.

**Reglas**
- El servidor fija la hora; el navegador solo aporta coordenadas y precisión. El actor es el conductor.
- Solo se aceptan posiciones de viajes en ruta. Se descartan envíos con menos de 5 s de separación y los del mismo punto (< 20 m) en menos de 60 s, para no llenar la bitácora; pasado el minuto se acepta como «latido».
- **Sin señal:** si un viaje que ya transmitió GPS pasa 5 min sin recibir posición, se genera la alerta `SIN_SENAL_GPS` (prioridad media, responsable: jefe de transporte). No se asume que el vehículo esté detenido. Un viaje con solo reportes manuales no genera esta alerta.

**Qué sale de la teoría (S11 · IoT):** el sensor informa ubicación; el dato lleva identificador, momento y contexto; hay que prever la pérdida de señal.

**Supuestos propios de G6 (no están en las PPT):** el celular del conductor hace de dispositivo; 30 s de frecuencia; 5 s / 20 m / 60 s de filtro; 5 min de umbral de señal; la sesión demo viaja en el enlace (es un enlace de la simulación, no un acceso real); OpenStreetMap solo para mostrar.

**Llegada estimada por la ruta.** Con cada posición guardada (máximo una vez por minuto) el servidor pide a OSRM el tiempo y la distancia por calles hasta el cliente (`lib/ruta.js`). El destino se ubica una sola vez con Nominatim, ambos servicios gratuitos de OpenStreetMap: primero la dirección y, si no aparece (las direcciones del caso son sintéticas), el centro del distrito, marcado como «destino aproximado». El panel muestra «llegada estimada en X min (Y km)». Si la estimación cae fuera de la ventana del cliente y el viaje es de hoy, se genera la alerta `LLEGADA_FUERA_DE_VENTANA` (el agente no promete hora; avisa Comercial). Si el servicio no responde, la posición se guarda igual y se conserva la última estimación.

**Límites:** la estimación no incluye tráfico (OSRM público de demostración); el destino puede ser aproximado; la hora estimada usa el reloj real, por eso solo se compara con la ventana el día del viaje; el navegador solo envía con la pantalla abierta (usa Wake Lock cuando el navegador lo permite); no hay geocerca ni cálculo de llegada por ruta (OSRM sería un paso posterior); no se valida que la posición sea coherente con la ruta; las posiciones se guardan en la bitácora de la simulación, no en una tabla de telemetría aparte.

## Qué falta

Temperatura sin señal / fuera de rango con decisión de Calidad (hoy el agente solo alerta); recuperación automática de un vehículo averiado; GRE transportista (flota de terceros); reenvío automático del saldo tras una entrega fallida.

## Pruebas

`npm test` (incluye `tests/transporte.test.js`, 43 pruebas con repositorio en memoria) y verificación de punta a punta contra PostgreSQL real.
