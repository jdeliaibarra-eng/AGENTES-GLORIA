# Agente de Almacén (WMS) — qué hace y qué datos viajan

Agente de Almacén (WMS) real, integrado en la rama `integracion` junto al recorrido simulado de PC4 (en pantalla: «Almacén (WMS)»; el recorrido sigue en «Agentes»). Teoría de referencia: **GE703 S11** (WMS: recibir, ubicar, preparar y confirmar; «el WMS devuelve al ERP la cantidad efectivamente preparada»; «el identificador del pedido vincula los eventos entre sistemas») y la guía asíncrona S11 (integración, idempotencia, alertas y límites del agente). Datos sintéticos.

## Flujo

```
Agente Comercial ──confirma pedido──▶ ERP ──SOLICITAR_PREPARACION──▶ WMS
   (pedido, entregas, reservas)                (orden con tareas de picking)
                                                       │ operario prepara
WMS ──CONFIRMAR_PREPARACION (cantidad efectivamente preparada)──▶ ERP
   ├─ completa ───────────────────────────────▶ AUTORIZAR_CARGA ──▶ TMS (siguiente rama)
   └─ con faltante ─ALERTA_FALTANTE──▶ Jefatura Comercial decide (despacho parcial | nueva fecha)
                                       └─▶ el cliente acepta ─▶ PROMESA_ACTUALIZADA ─▶ Comercial
                                                              └─▶ (parcial) AUTORIZAR_CARGA ──▶ TMS
Producción ──▶ Recibir (cajas + vencimiento, en inspección) ──▶ Calidad (humano) libera ──▶ Ubicar ──▶ queda disponible para preparar
```

## Datos que viajan (contrato)

| Evento | Origen → destino | Datos mínimos | Control | Responsable |
|---|---|---|---|---|
| SOLICITAR_PREPARACION | ERP → WMS | id_pedido, número y versión de orden, líneas (producto, solicitadas, a preparar), tareas (lote, ubicación, cajas, vencimiento), destino, fecha prometida | Pedido atendible; lotes liberados, vigentes y **ubicados**; no se duplica (clave `ORDEN:<pedido>:v<n>`); sin faltante abierto | ERP |
| RECEPCION_REGISTRADA | WMS → ERP | id_pedido, plan de producción, lote, cajas, vencimiento, estado (EN_INSPECCION) | Producción ya disponible; vencimiento obligatorio y vigente; no se duplica (`RECIBIR:<asignación>`) | Operario de almacén |
| DECISION_CALIDAD | Calidad → WMS | lote, decisión, motivo si bloquea | Solo desde EN_INSPECCION; el agente **no** libera | Calidad (QM) |
| UBICACION_REGISTRADA | WMS → ERP | lote, ubicación, ubicación anterior | Mismo almacén (seco/frío), capacidad, lote no bloqueado | Operario de almacén |
| CONFIRMAR_PREPARACION | WMS → ERP | orden, por producto: indicadas, **preparadas**, faltante, motivo, lotes y ubicaciones | Entero entre 0 y lo indicado; motivo si es menor; una sola confirmación por orden | Operario de almacén |
| ALERTA_FALTANTE | WMS → Jefatura | evidencia (orden, líneas, motivo), prioridad, plazo, responsable, recomendación | Se escala; el agente no decide | Agente de Almacén |
| DECISION_FALTANTE | Jefatura → ERP | opción (parcial / nueva fecha + fecha), comentario | Parcial exige cajas preparadas; nueva fecha posterior a hoy; rechazo exige motivo | Jefatura Comercial |
| RESPUESTA_CLIENTE / PROMESA_ACTUALIZADA | Cliente → ERP → Comercial | opción aceptada y nueva fecha | El cliente solo responde tras la aprobación de Jefatura | Cliente |
| AUTORIZAR_CARGA | WMS → TMS | número de carga, por producto: cajas, lotes y ubicaciones | Solo cajas preparadas y autorizadas, una sola vez | Agente de Almacén |

Cada evento queda en `eventos_wms` (bitácora de **solo altas**, con trigger): identificador, origen, destino, tipo, versión, estado, resultado, actor, fecha, clave de idempotencia y correlación = ID de pedido. Un evento duplicado se ignora por su clave.

## Qué decide el agente y qué no (S5 lámina 26; S11 «Alertas, agentes y límites»)

- **Agente:** consulta, valida, genera la orden y las tareas, recomienda y escala; autoriza la carga cuando la preparación está completa o cuando personas ya aprobaron el parcial.
- **Personas:** el operario registra lo que realmente preparó; **Calidad** libera o bloquea; **Jefatura Comercial** decide parcial o nueva fecha; el **cliente** acepta.
- **Alternativa manual:** si Jefatura o el cliente rechazan, el faltante queda en gestión manual y no viaja nada a Transporte.
- El actor y el reloj los fija el servidor; el navegador solo envía datos de negocio.

## Supuestos y límites (no cubiertos por las PPT)

- Los lotes ya existentes se cargan ubicados (`A-01`… `F-02`); un lote en inspección no se ubica hasta que Calidad decida.
- El faltante por diferencia de conteo, daño o lote no encontrado **no ajusta inventario**: la alerta indica que Control de existencias lo investiga (S11 pide investigar y ajustar según procedimiento; aquí solo se escala).
- Lo preparado se asigna a los lotes en el orden de la orden (vence primero).
- «Packing» no se modela: la teoría del profesor resume el WMS en recibir, ubicar, preparar y confirmar.
- El stock físico **no baja** al preparar; bajará al despachar (rama `hasta-transporte`).
- La promesa original del pedido no se modifica en la tabla `entregas`: la nueva fecha o el despacho parcial quedan en el faltante y en el evento `PROMESA_ACTUALIZADA`.

## Instalación

Ejecutar `sql/07_almacen_wms.sql` después de `01`–`05` (solo crea funciones; las tablas se crean por simulación al abrir «Agente de Almacén»). Pruebas: `npm test` (`tests/almacen.test.js`, con repositorio en memoria).

## Iniciativa del agente (qué hace por sí mismo)

El agente no solo responde a botones: propone y avisa. Sigue sin decidir lo de alto impacto (S5 lámina 26 y S11 «Alertas, agentes y límites»).

| Qué hace | Cómo | Quién decide |
|---|---|---|
| Propone la ubicación de un lote (putaway) | Mismo almacén, con capacidad, primero donde ya hay ese producto, luego el mejor ajuste. Si no hay espacio, alerta `SIN_CAPACIDAD` | La persona confirma en el menú |
| Alerta `LOTE_POR_VENCER` | Lote reservado y liberado que vence en 30 días o menos (ALTA si ≤ 7) | Jefatura de almacén |
| Alerta `RIESGO_FALTANTE` | Lo liberado y ubicado hoy no cubre lo pendiente del pedido; indica la causa (sin ubicar, en producción, sin stock) | Jefatura Comercial |
| Alerta `CALIDAD_PENDIENTE` | Lote recibido que lleva 1 día o más en inspección | Calidad |
| Escala diferencias en recepción (`ALERTA_RECEPCION`) | El lote entra con las cajas realmente contadas; la diferencia con el plan va a la bitácora con evidencia, prioridad, plazo y responsable | Control de existencias (el agente no ajusta inventario) |

Cada alerta lleva evento, evidencia, prioridad, plazo y responsable. Las alertas de la pantalla se calculan en cada consulta con el estado real, por eso no quedan desactualizadas; solo la diferencia de recepción se guarda en la bitácora, porque es un hecho que ocurre una vez.

Supuestos propios (no están en las PPT): el umbral de 30 días, que 1 día en inspección ya es demora, el criterio de mejor ajuste para ubicar y que un sobrante de recepción queda como stock libre del lote sin sumarse a la reserva del pedido.

## Estados del pedido en el almacén y saldo

Un estado por hito, porque la S11 (trazabilidad del pedido T-041) separa preparación, despacho y entrega, y la S7 (caso Andina) pide conservar el saldo en vez de reducir el pedido.

| Estado | Cuándo |
|---|---|
| `EN_PREPARACION` | Hay una orden abierta y todavía no se ha confirmado ninguna caja |
| `PREPARADO_PARCIAL` | Se autorizó una parte para Transporte y queda saldo por cumplir |
| `PREPARADO` | Todo el pedido está preparado y autorizado |

Despachado y entregado (total o parcial) pertenecen a Transporte (siguiente rama). Los nombres de los estados son decisión propia; las PPT no los fijan.
La pantalla muestra el «saldo pendiente» (pedido − autorizado, con lo que está en producción) y abrir una segunda orden no borra el avance.

## Alerta de riesgo de faltante por fecha

Para cada fecha de entrega del pedido, el agente compara lo acumulado que debe entregarse contra lo ya preparado, lo listo para preparar, lo pendiente de ubicar y la producción que llega **a más tardar ese día**. Una producción planificada que llega a tiempo no genera alerta; si llega después, avisa a Jefatura Comercial y Planeamiento antes de preparar. Supuesto propio: lo pendiente de ubicar cuenta como cubierto (es una tarea operativa, no un faltante).
