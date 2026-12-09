# Agente de Transporte (TMS) · fase 1: flujo normal

Rama `hasta-transporte` (parte de `hasta-almacen`). Ejecutar **una vez** `sql/07_transporte_tms.sql` en Supabase (después de 01 a 06).
Pantalla: pestaña **Transporte** (personal de Gloria).

## Flujo

| Paso | Quién | Qué pasa | Evento (origen → destino) |
|---|---|---|---|
| 1. Recibir carga | Agente TMS | Toma la carga autorizada por el WMS y crea un viaje por requisito (seco / refrigerado) | `SOLICITAR_TRASLADO` WMS → TMS |
| 2. Planificar | Agente propone, **Jefe de transporte** confirma | Vehículo compatible, disponible y con capacidad que mejor se ajusta; salida, llegada estimada y ventana | `PLANIFICAR_TRASLADO` TMS → ERP |
| 3. Despachar | Conductor / almacén | Sale la carga: baja el stock físico y la reserva del lote a la vez; pedido `DESPACHADO` | `DESPACHO_CONFIRMADO` TMS → ERP |
| 4. Seguir | Conductor | Lecturas de temperatura (refrigerado) y llegada; alerta si llega fuera de ventana o la temperatura sale del rango | `LECTURA_TEMPERATURA`, `HITO_VIAJE` |
| 5. Entregar | Conductor | Constancia: receptor, cajas recibidas por producto, observación; pedido `ENTREGADO` o `ENTREGADO_PARCIAL` | `ENTREGA_CONFIRMADA` TMS → ERP |

Estados del pedido por hito: `PREPARADO_PARCIAL` → `PREPARADO` → `DESPACHADO_PARCIAL` → `DESPACHADO` → `ENTREGADO_PARCIAL` → `ENTREGADO`.
`ENTREGADO_PARCIAL` también significa «hay saldo por entregar»: el pedido no se reduce, se conserva el resto.

## Guía de remisión y trazabilidad

Al **confirmar el despacho** se emite la guía de remisión (tabla `guias_remision`, una por viaje, número único `T001-00000001`). Es el documento que viaja con la carga:
- Cadena de identificadores: ID de pedido → orden de preparación (`OPR-…`) → carga (`CAR-…`) → viaje (`VIA-…`) → guía.
- Remitente, destinatario (razón social, RUC, dirección), punto de partida, vehículo y placa, conductor, fecha y hora de salida.
- Detalle por lote: producto, lote, vencimiento, almacén, ubicación y cajas.
- Estado: `EMITIDA` → `ENTREGADA` o `ENTREGADA_CON_DIFERENCIA`; la constancia de entrega guarda el número de la guía.
- Evento `EMITIR_GUIA_REMISION` en la bitácora; la pantalla muestra la guía en cada viaje y una tabla de **Trazabilidad** de punta a punta.
- Fuente: S11/Andina hablan de «salida y documento de transporte» (producto, lote, almacén, transportista; autorización de salida y trazabilidad) y S14 de relacionar entrega física y factura. **El nombre «guía de remisión», la serie T001 y los campos exactos son un complemento propio** (no vienen en las PPT). No se simula la emisión electrónica ante SUNAT. Finanzas usará esta correlación pedido–entrega–guía.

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

## Qué falta (excepciones siguientes, una por una)

Temperatura sin señal / fuera de rango con decisión de Calidad, rechazo total o entrega fallida con retorno al almacén, sin vehículo (dividir viaje), confirmación de entrega no recibida por el ERP (conciliación).
Hoy, ante esos casos, el agente **alerta** al responsable y no actúa por su cuenta; el rechazo total de la entrega se bloquea con un mensaje.

## Pruebas

`npm test` (incluye `tests/transporte.test.js`, 29 pruebas con repositorio en memoria) y verificación de punta a punta contra PostgreSQL real.
