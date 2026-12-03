# Recorrido del pedido hasta el cobro — PC4

Extiende el agente de la PC3 (que llegaba hasta el pedido confirmado) con el camino físico y financiero del pedido:
**almacén → despacho (guía de remisión) → entrega → factura → cuenta por cobrar → cobro → conciliación**, con OTIF medido
contra la promesa original y contra la renegociada. Mantiene el principio de la PC3: **la IA interpreta, las reglas deciden,
las personas aprueban lo que excede al agente y todo queda en bitácora.** Datos sintéticos; no hay SAP, pagos ni transporte reales.

## 1. Cómo se usa

| Qué | Dónde |
|---|---|
| Caso de la exposición | `/?escenario=pc4` → botón **▶ Iniciar caso PC4 · 360 cajas** |
| Cualquier otro pedido | Confirmar un pedido en el chat y abrir **Agentes** (el recorrido funciona con cualquier cliente, producto, cantidad, precio o descuento) |
| Vistas separadas | El interruptor **👤 Cliente / 🏢 Personal de Gloria** (arriba a la derecha) cambia lo que se ve. **Cliente**: solo el chat con su agente comercial y un estado simple de su pedido. **Personal**: los agentes (Comercial · seguimiento, Almacén, Transporte, Mantenimiento, Finanzas), Jefatura Comercial (aprueba el cambio de entrega), Finanzas (créditos), Evidencia, Stock y Plan de producción. Es un simulador: no hay inicio de sesión real. Los controles de la demostración (modo, «Iniciar caso PC4», «Nueva simulación») están en una barra aparte |
| Endpoint | `/api/recorrido` (GET: seguimiento; POST: acciones) |

## 2. Agentes: qué decide cada uno y a quién escala

| Agente | Decide solo | Escala a (persona) |
|---|---|---|
| Comercial | Descuento hasta 5 %; propone la entrega parcial cuando hay faltante | Jefatura Comercial: descuentos de 5 % a 12 % y **todo cambio de entrega** |
| Almacén (WMS) | Revisar lotes liberados, preparar y embalar; confirmar cuántas cajas quedaron realmente listas y reportar la diferencia. **Termina en «listo para despacho»** | Jefatura Comercial, ante faltantes o cambios de entrega |
| Calidad (QM) | — (solo una persona libera) | Libera la producción asignada al pedido |
| Transporte (TMS) | Aceptar la carga lista, verificar peso y volumen contra el vehículo, fijar ruta y ventana horaria, **despachar con guía de remisión** y cerrar con la **constancia de entrega (POD)**: quién recibe y a qué hora (simulado) | — |
| Mantenimiento | Informar el impacto de la parada de la cerradora; no reprograma | Jefatura de Planta (fuera del alcance de la demo) |
| Finanzas | Facturar lo entregado si todo concilia; registrar cobros | Finanzas, ante discrepancias pedido–guía–factura |

## 3. Reglas que el sistema hace cumplir (en `lib/postpedido.js` y `lib/recorrido.js`, nunca la IA)

1. **No se despacha sin pedido aprobado** ni más de lo que el almacén dejó listo y aún no salió. El despacho lo hace Transporte, con guía.
2. **No se prepara más de lo que existe**: solo cuenta el stock reservado cuyo lote **sigue liberado por Calidad y vigente**, y la producción **ya liberada por Calidad**. Aunque el almacén dicte una cantidad mayor, se rechaza.
3. **Calidad no libera la producción antes de su fecha de disponibilidad**, y esa producción **no se despacha antes** de esa fecha.
4. **No se factura más de lo entregado**; cada factura nace de las entregas reales.
5. **Pedido, guía y factura deben coincidir**. Una diferencia sin autorización es *discrepancia* y exige a una persona de Finanzas.
6. **Un cambio de entrega solo se aplica con aceptación del cliente Y aprobación de Jefatura Comercial.** La promesa original queda **congelada**; el cambio crea una versión nueva y el OTIF se mide contra ambas.
7. **Todo queda en bitácora** (quién, rol, acción y fecha de la simulación). En la base, la bitácora y la promesa original son inmutables (*triggers*).
8. **Transporte**: la carga no puede exceder la capacidad del vehículo (peso ni volumen); la entrega exige constancia (quién recibe y hora real). Las fechas de despacho, recepción, factura y cobro **no pueden estar en el pasado de la simulación ni retroceder** respecto del paso anterior.
9. **Efectos en el negocio**: el despacho descuenta el stock físico (y libera la reserva; si el inventario no alcanza, la operación se revierte), y el cobro de un pedido a crédito libera la deuda vigente del cliente.

## 4. Caso de la demostración (valores con los precios del agente: UHT S/ 60, evaporada S/ 58, fresca S/ 62)

Pedido confirmado de La Alameda: 180 UHT + 60 evaporada 400 g + 120 fresca = 360 cajas, **S/ 25,629.60** con IGV, a crédito de 30 días, **prometido completo el primer día de entrega**. En almacén hay 340 cajas liberadas; las otras 20 de evaporada dependen de la orden **OP-EVA-1711** (disponible el día siguiente, por la parada de la cerradora).

| Paso | Quién | Resultado esperado |
|---|---|---|
| 1. Preparar y embalar | Almacén | 340 de 360 «listas para despacho»; el agente detecta el faltante y **propone** entregar 340 el día 1 y 20 el día 2 (escala a Jefatura) |
| 2. Aceptar | Cliente (chat) | Aún rige la promesa original |
| 3. Aprobar | Jefatura Comercial | Nace la promesa renegociada v2; la original queda congelada |
| 4. Despachar y entregar | Transporte | Acepta la carga (340 cajas = 4,080 kg y 13.6 m³ → camión mediano), emite la guía GR-001 y baja el stock físico; el cliente firma la constancia de entrega |
| 5. Facturar | Finanzas | FAC-001 = **S/ 24,260.80** |
| 6. Conciliar | Finanzas | *Parcial autorizada* (20 cajas pendientes autorizadas) |
| 7. Liberar | Calidad | Libera las 20 cajas desde su fecha de disponibilidad |
| 8. Preparar, despachar y entregar | Almacén / Transporte | 360 de 360; guía GR-002 de 20 cajas, con su constancia |
| 9. Facturar y conciliar | Finanzas | FAC-002 = **S/ 1,368.80**; total S/ 25,629.60; conciliación **Cuadra** |
| 10. Cobrar | Finanzas | Pedido cobrado; la deuda vigente del cliente baja a 0 |
| Evidencia | — | Cumplimiento de la primera entrega **94.4 %**; OTIF original **INCUMPLIDO** (entrega tardía); OTIF renegociado **CUMPLIDO** |

Las fechas se calculan solas respecto al día real (solo días hábiles, sin feriados, en el mes siguiente): con fecha real de noviembre de 2026 el día 1 es el lunes 14/12/2026 y el día 2 el martes 15/12/2026; con fecha real de diciembre pasan a enero de 2027 (18 y 19).

**Supuestos sintéticos del transporte** (`lib/transporte.js`; no son datos reales de Gloria): 1 caja ≈ 12 kg y 0.04 m³; flota de tres camiones (3 t / 14 m³, 8 t / 32 m³ y 15 t / 55 m³); ruta fija de 18 km y 55 min; ventanas de 08:00–12:00 y 12:00–16:00. No hay GPS, seguimiento en tiempo real ni transportista real. **Caso normal**: 100 cajas de UHT, sin excepción, factura de S/ 7,080.

## 5. Despliegue y requisitos

1. Base Supabase con `sql/01` a `sql/05` ya ejecutados (ver `README.md`).
2. **Ejecutar `sql/06_recorrido_postpedido.sql`** en el SQL Editor. Debe responder «Recorrido postpedido instalado». Solo crea funciones y es seguro repetirlo: las tablas del recorrido se crean solas, dentro de cada simulación, la primera vez que se usa. No requiere variables de entorno nuevas.
3. Desplegar en Vercel (la rama o `main`). Abrir `/?escenario=pc4` y usar **Nueva simulación** antes de cada recorrido.

## 6. Verificación realizada

| Qué | Cómo | Resultado |
|---|---|---|
| Reglas, orquestación y vistas | `npm test` (sin claves ni base de datos) | 274 pruebas pasan, incluidos el caso normal, la excepción 340 + 20, un caso con otro cliente y precios, producción sin liberar, lote bloqueado y vencido, fechas pasadas, capacidad del vehículo y constancia de entrega |
| SQL `01`–`06`, precarga del caso y recorrido completo | 53 comprobaciones ejecutadas contra **PostgreSQL 16 real (PGlite)**: tablas, columnas de transporte y constancia, actualización de simulaciones antiguas, *triggers* de evidencia inmutable, descuento de stock, bloqueos de Calidad, rollback ante error | Todas pasan |
| Interfaz | Recorrido completo con clics en un servidor local con datos en memoria | Coincide con lo esperado de la sección 4 |
| **Supabase real (pooler 6543)** | **Pendiente**: ejecutar `sql/06` y recorrer el caso en la versión desplegada | — |

## 7. Diagnóstico y recuperación

| Síntoma | Causa probable | Qué hacer |
|---|---|---|
| Las pantallas de Agentes muestran «No se pudo cargar el recorrido» | No se ejecutó `sql/06` o la base no responde | Ejecutar `sql/06`; revisar `/api/health?groq=1` y Vercel → Logs → `/api/recorrido` |
| «El caso PC4 solo se inicia desde…» | Se abrió otro modo | Entrar con `/?escenario=pc4` |
| Una acción se rechaza con un mensaje de regla | La regla funcionó (por ejemplo, producción sin liberar o fecha anticipada) | Leer el mensaje: indica el paso que falta (liberar en Calidad, esperar la fecha, aprobar el cambio) |
| El recorrido quedó en un estado raro durante la práctica | Pasos hechos en otro orden | Pulsar **Nueva simulación**; cada una trabaja sobre una copia aislada de los datos |

Una grabación puede respaldar la exposición, pero no reemplaza la ejecución en vivo.

## 8. Declaración de uso de IA y validación humana

El agente usa DeepSeek y Groq únicamente para interpretar lo que escribe el cliente (con reglas locales de respaldo). **El recorrido de la PC4 no usa IA**: preparar, despachar, liberar, facturar, conciliar y cobrar son acciones de reglas ejecutadas por personas o por el agente de reglas. El código del recorrido fue desarrollado con asistencia de Claude y revisado y probado por el grupo.
