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

## Qué falta (fase 2: excepciones, una por una)

Reprogramación del pedido, accidente o bloqueo en ruta, temperatura sin señal / fuera de rango con decisión de Calidad, rechazo total o entrega fallida con retorno al almacén, sin vehículo (dividir viaje), confirmación de entrega no recibida por el ERP (conciliación).
Hoy, ante esos casos, el agente **alerta** al responsable y no actúa por su cuenta; el rechazo total de la entrega se bloquea con un mensaje.

## Pruebas

`npm test` (incluye `tests/transporte.test.js`, 15 pruebas con repositorio en memoria) y verificación de punta a punta contra PostgreSQL real.
