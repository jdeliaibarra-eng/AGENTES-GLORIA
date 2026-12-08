# Agente de Almacén (WMS) — qué hace y qué datos viajan

Rama `hasta-almacen`: Agente Comercial + Agente de Almacén. Teoría de referencia: **GE703 S11** (WMS: recibir, ubicar, preparar y confirmar; «el WMS devuelve al ERP la cantidad efectivamente preparada»; «el identificador del pedido vincula los eventos entre sistemas») y la guía asíncrona S11 (integración, idempotencia, alertas y límites del agente). Datos sintéticos.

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

Ejecutar `sql/06_almacen_wms.sql` después de `01`–`05` (solo crea funciones; las tablas se crean por simulación al abrir «Agente de Almacén»). Pruebas: `npm test` (`tests/almacen.test.js`, con repositorio en memoria).
