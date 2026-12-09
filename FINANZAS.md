# Agente de Finanzas operativas (cuentas por cobrar, cuentas por pagar y conciliación)

Módulo del caso Gloria · GE703 · Grupo 6. Cubre lo que pide la sesión 13 (finanzas operativas) sobre el flujo de la sesión 5 (O2C y P2P).
Reglas en `lib/finanzas.js`, datos en `sql/09_finanzas.sql`, API en `api/finanzas.js`, pantallas en `public/finanzas-ui.js`
(Finanzas → pestañas **Por cobrar · Por pagar · Banco · Bitácora**). Las reglas deciden; la IA no interviene.

## Flujo por cobrar (O2C)
Entrega con constancia → factura → saldo → abono bancario → aplicación del cobro → conciliación.

1. **Facturar.** Solo con prueba de entrega (constancia) y acuse del ERP. Con entrega completa se factura directo; con entrega parcial o con diferencia
   solo si Jefatura Comercial lo autorizó (supuesto G6 de PC2). Se factura lo aceptado en la constancia. El importe debe coincidir con el total del pedido.
2. **Saldo y vencimiento.** Crédito: emisión + 30 días. Contado: vence el mismo día. Cartera por antigüedad (por vencer, 1–30, 31–60, más de 60).
3. **Abono bancario.** El extracto es sintético. El agente propone a qué factura corresponde (RUC del titular + glosa); si no puede identificarlo, **no lo aplica** y escala a Tesorería.
4. **Aplicar cobro.** Lo confirma Tesorería. Debe coincidir el RUC, el importe no puede superar el saldo. Cobro parcial deja saldo (ej. S/ 900 → cobro S/ 600 → saldo S/ 300).
5. **Conciliación.** Extracto contra lo aplicado en el ERP, con puente de diferencias.

## Flujo por pagar (P2P)
Orden de compra → recepción → factura del proveedor → **cotejo de tres vías** → propuesta de pagos → pago autorizado por Tesorería.

- Cotejo por concepto: ordenado (OC), recibido (RC), facturado (FP) y precio. Tipos de diferencia: CANTIDAD, PRECIO, NO_ORDENADO.
- Con diferencia, la factura queda **EN_REVISION**: no entra a la propuesta de pagos ni se puede pagar.
- Caso guiado S13: OC 100 cajas × S/ 28, recibidas 90, facturadas 100 → diferencia 10 cajas = S/ 280. Salidas: nueva recepción + «volver a cotejar», o solicitar factura corregida (FP-013-R por 90 cajas, subtotal S/ 2.520).
- Quien registra o coteja la factura no autoriza el pago: lo autoriza Tesorería y genera el cargo bancario ya conciliado.

## Alertas (evento · evidencia · prioridad · plazo · responsable)
ENTREGA_SIN_FACTURAR, FACTURACION_PARCIAL_EN_ESPERA, FACTURA_CON_DIFERENCIA, ENTREGA_SIN_ACUSE_ERP, FACTURA_VENCIDA, ABONO_SIN_IDENTIFICAR,
COBRO_MAYOR_AL_SALDO, ABONO_POR_APLICAR, CARGO_SIN_PAGO, FACTURA_PROVEEDOR_EN_REVISION, PAGO_VENCIDO, CONCILIACION_CON_DIFERENCIAS.

## Control y trazabilidad
- Bitácora `eventos_fin` inmutable (trigger que solo permite altas), una clave de idempotencia por evento y correlación por ID de pedido.
- El actor y el reloj los fija el servidor; el navegador solo envía datos de negocio y se valida cada argumento.
- Regla de diseño de la sesión 5: el agente no emite documentos, no aprueba pagos ni cambia maestros sin permisos, controles, bitácora y escalamiento.
- El asiento contable aparece solo como información conceptual en el detalle del evento (factura: Cuenta por cobrar contra ingreso e impuesto; cobro: Banco contra Cuenta por cobrar).

## Supuestos del Grupo 6 (no vienen de la teoría del profesor)
Plazo de crédito 30 días · tolerancia cero en cantidad y precio · proveedores PR-01 y PR-02 sintéticos · extracto bancario sintético ·
moneda soles, IGV 18 %.

## Límites declarados
Sin facturación electrónica SUNAT/CPE real · sin notas de crédito ni anticipos · pagos a proveedores solo por el total · asientos solo conceptuales ·
una entrega con diferencia se factura solo por las cajas aceptadas.

## Pruebas
`node --test tests/finanzas.test.js` (33 pruebas de reglas) y `npm test` (353 en total). Se verificó además de punta a punta contra PostgreSQL real
(pedido de dos productos → entrega → factura → cobro parcial → conciliación → caso guiado de pagos).

## Puesta en marcha
Ejecutar en Supabase `sql/09_finanzas.sql` (y antes `sql/07` y `sql/08` si aún no se corrieron). Es idempotente.
