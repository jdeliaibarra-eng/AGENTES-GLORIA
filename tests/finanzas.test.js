import test from 'node:test';
import assert from 'node:assert/strict';
import {crearRepo,lote,UBICACIONES} from './repo_almacen.mjs';
import {generarOrden,confirmarPreparacion} from '../lib/almacen.js';
import {recibirCarga,confirmarPlan,confirmarDespacho,registrarLlegada,confirmarEntrega,simularERP} from '../lib/transporte.js';
import {emitirGuiaRemision} from '../lib/almacen.js';
import {facturar,autorizarFacturacionParcial,registrarAbono,registrarCargoBancario,aplicarCobro,proponerAplicacion,seguimientoFinanzas,conciliar,diasEntre,
  crearOrdenCompra,registrarRecepcionCompra,registrarFacturaProveedor,recotejarFactura,solicitarCorreccion,autorizarPago,cotejoTresVias,cargarCasoCuentasPorPagar,ROLES_FIN} from '../lib/finanzas.js';

const HOY='2026-12-11';
const RUC='20100000001';

// Pedido de `cajas` cajas entregado: preparado, despachado y recibido por el cliente (con su constancia y el acuse del ERP).
async function entregado({cajas=100,recibidas=cajas,erp=true,...opciones}={}){
  const lotes=[lote('LOT-A','PRD-001',cajas+20)];
  const lineas=[{id_producto:'PRD-001',cajas}],entregas=[{id_producto:'PRD-001',cajas,fecha:HOY,origen:'STOCK'}];
  const {repo,pedido}=crearRepo({lineas,entregas,lotes,ubicaciones:UBICACIONES,...opciones});
  repo.reservar('LOT-A',cajas);
  const {orden}=await generarOrden(repo,{id_pedido:pedido.id_pedido,fecha:HOY});
  await confirmarPreparacion(repo,{id_orden:orden.id,lineas:orden.lineas.map(l=>({id_producto:l.id_producto,cajas:l.a_preparar})),fecha:HOY});
  const {viajes}=await recibirCarga(repo,{id_pedido:pedido.id_pedido,fecha:HOY});
  const v=viajes[0];
  await confirmarPlan(repo,{id_orden:v.id,id_vehiculo:'VEH-01',fecha:HOY});
  await emitirGuiaRemision(repo,{id_orden:v.id,fecha:HOY});
  await confirmarDespacho(repo,{id_orden:v.id,fecha:HOY});
  await registrarLlegada(repo,{id_orden:v.id,hora:'09:00',fecha:HOY});
  if(!erp)await simularERP(repo,{disponible:false});
  await confirmarEntrega(repo,{id_orden:v.id,receptor:'Ana',lineas:[{id_producto:'PRD-001',cajas:recibidas}],observacion:recibidas<cajas?'Faltaron cajas':undefined,hora:'09:30',fecha:HOY});
  return {repo,id:pedido.id_pedido};
}
const TOTAL=11800; // 100 cajas × S/ 100 + IGV 18 %

// ================= Por cobrar =================
test('Factura: con la entrega completa y el acuse del ERP, Finanzas emite desde la prueba de entrega',async()=>{
  const {repo,id}=await entregado();
  const {factura:f}=await facturar(repo,{id_pedido:id,fecha:HOY});
  assert.match(f.numero,/^F001-00000001$/);
  assert.equal(f.subtotal,10000);assert.equal(f.igv,1800);assert.equal(f.total,TOTAL);assert.equal(f.saldo,TOTAL);
  assert.equal(f.condicion,'ENTREGA_COMPLETA');assert.equal(f.fecha_vencimiento,'2027-01-10'); // crédito a 30 días (supuesto G6)
  assert.equal(f.constancias.length,1);assert.ok(f.guias[0]);assert.equal(f.emitida_por,ROLES_FIN.cxc);assert.equal(f.ruc,RUC);
  const ev=(await repo.listar('eventos_fin')).find(e=>e.tipo==='FACTURA_EMITIDA');
  assert.equal(ev.id_pedido,id);assert.equal(ev.actor,ROLES_FIN.cxc);assert.equal(ev.detalle.asiento_conceptual.debe,'Cuenta por cobrar');
});

test('Factura: sin prueba de entrega no se factura',async()=>{
  const {repo,pedido}=crearRepo({lineas:[{id_producto:'PRD-001',cajas:10}],entregas:[],lotes:[lote('LOT-A','PRD-001',30)],ubicaciones:UBICACIONES});
  await assert.rejects(()=>facturar(repo,{id_pedido:pedido.id_pedido,fecha:HOY}),/prueba de entrega/);
  await assert.rejects(()=>facturar(repo,{id_pedido:'00000000-0000-4000-8000-999999999999',fecha:HOY}),/Pedido no encontrado/);
});

test('Factura: si el ERP no acusó recibo de la entrega, no se factura',async()=>{
  const {repo,id}=await entregado({erp:false});
  await assert.rejects(()=>facturar(repo,{id_pedido:id,fecha:HOY}),/acus/i);
  const s=await seguimientoFinanzas(repo,{fecha:HOY});
  assert.ok(s.alertas.find(a=>a.tipo==='ENTREGA_SIN_ACUSE_ERP'));
  assert.equal(s.cxc.por_facturar[0].facturable,false);
});

test('Factura: no se factura dos veces la misma entrega',async()=>{
  const {repo,id}=await entregado();
  await facturar(repo,{id_pedido:id,fecha:HOY});
  await assert.rejects(()=>facturar(repo,{id_pedido:id,fecha:HOY}),/No hay entregas pendientes/);
  assert.equal((await repo.listar('facturas_cliente')).length,1);
});

test('Factura: una entrega parcial espera; la Jefatura Comercial autoriza otra condición y se factura solo lo recibido',async()=>{
  const {repo,id}=await entregado({cajas:100,recibidas:90});
  await assert.rejects(()=>facturar(repo,{id_pedido:id,fecha:HOY}),/entrega es parcial/);
  let s=await seguimientoFinanzas(repo,{fecha:HOY});
  assert.ok(s.alertas.find(a=>a.tipo==='FACTURACION_PARCIAL_EN_ESPERA'&&a.responsable===ROLES_FIN.jefatura));
  assert.equal(s.cxc.por_facturar[0].puede_autorizar,true);
  await assert.rejects(()=>autorizarFacturacionParcial(repo,{id_pedido:id,comentario:'',fecha:HOY}),/obligatorio/);
  await assert.rejects(()=>autorizarFacturacionParcial(repo,{id_pedido:id,comentario:'ok',fecha:HOY}),/brevemente/);
  await autorizarFacturacionParcial(repo,{id_pedido:id,comentario:'Cliente pide facturar lo recibido',fecha:HOY});
  const {factura:f}=await facturar(repo,{id_pedido:id,fecha:HOY});
  assert.equal(f.lineas[0].cajas,90);assert.equal(f.subtotal,9000);assert.equal(f.total,10620);assert.equal(f.condicion,'AUTORIZADA_JEFATURA');
  // la autorización es idempotente y no se pide cuando la entrega está completa
  s=await seguimientoFinanzas(repo,{fecha:HOY});
  assert.equal(s.cxc.por_facturar.length,0);
});

test('Autorizar facturación parcial no aplica si la entrega está completa',async()=>{
  const {repo,id}=await entregado();
  await assert.rejects(()=>autorizarFacturacionParcial(repo,{id_pedido:id,comentario:'por si acaso',fecha:HOY}),/completa/);
});

test('Factura con diferencia: si el importe calculado no coincide con el pedido, no se emite',async()=>{
  const {repo,id}=await entregado({total_pedido:11900});
  await assert.rejects(()=>facturar(repo,{id_pedido:id,fecha:HOY}),/no coincide con el pedido/);
  const s=await seguimientoFinanzas(repo,{fecha:HOY});
  assert.ok(s.alertas.find(a=>a.tipo==='FACTURA_CON_DIFERENCIA'&&a.responsable===ROLES_FIN.cxc));
});

test('Factura: el vencimiento depende de la forma de pago (contado vence el mismo día)',async()=>{
  const {repo,id}=await entregado({forma_pago:'CONTADO'});
  assert.equal((await facturar(repo,{id_pedido:id,fecha:HOY})).factura.fecha_vencimiento,HOY);
  const c=await entregado({plazo_dias:45});
  assert.equal((await facturar(c.repo,{id_pedido:c.id,fecha:HOY})).factura.fecha_vencimiento,'2027-01-25');
});

test('Cobro: abono identificado se aplica; cobro parcial deja saldo; luego queda cobrada',async()=>{
  const {repo,id}=await entregado();
  const {factura}=await facturar(repo,{id_pedido:id,fecha:HOY});
  const {movimiento:m1}=await registrarAbono(repo,{importe:7000,contraparte:'La Alameda SAC',ruc:RUC,glosa:`Pago ${factura.numero}`,fecha:HOY});
  assert.equal(m1.referencia,'BAN-0001');
  const p=proponerAplicacion(m1,await repo.listar('facturas_cliente'));
  assert.equal(p.identificado,true);assert.equal(p.id_factura,factura.id);assert.match(p.motivo,/glosa/);
  const r=await aplicarCobro(repo,{id_movimiento:m1.id,id_factura:factura.id,fecha:HOY});
  assert.equal(r.factura.saldo,4800);assert.equal(r.factura.estado,'COBRADA_PARCIAL');assert.equal(r.cobro.numero,'COB-0001');assert.equal(r.movimiento.estado,'APLICADO');
  const {movimiento:m2}=await registrarAbono(repo,{importe:4800,contraparte:'La Alameda SAC',ruc:RUC,fecha:HOY});
  const r2=await aplicarCobro(repo,{id_movimiento:m2.id,id_factura:factura.id,fecha:HOY});
  assert.equal(r2.factura.saldo,0);assert.equal(r2.factura.estado,'COBRADA');
  await assert.rejects(()=>aplicarCobro(repo,{id_movimiento:m2.id,id_factura:factura.id,fecha:HOY}),/ya fue aplicado/);
  const ev=(await repo.listar('eventos_fin')).filter(e=>e.tipo==='COBRO_APLICADO');
  assert.equal(ev.length,2);assert.equal(ev[0].actor,ROLES_FIN.tesoreria);assert.equal(ev[0].detalle.saldo_nuevo,4800);
});

test('Cobro: un abono de otro titular o sin RUC no se aplica: se escala',async()=>{
  const {repo,id}=await entregado();
  const {factura}=await facturar(repo,{id_pedido:id,fecha:HOY});
  const {movimiento:ajeno}=await registrarAbono(repo,{importe:5000,contraparte:'Otra Empresa SAC',ruc:'20999999999',fecha:HOY});
  await assert.rejects(()=>aplicarCobro(repo,{id_movimiento:ajeno.id,id_factura:factura.id,fecha:HOY}),/no coincide con el cliente/);
  const {movimiento:sinRuc}=await registrarAbono(repo,{importe:5000,contraparte:'Depósito en ventanilla',fecha:HOY});
  await assert.rejects(()=>aplicarCobro(repo,{id_movimiento:sinRuc.id,id_factura:factura.id,fecha:HOY}),/sin RUC/);
  const s=await seguimientoFinanzas(repo,{fecha:HOY});
  const al=s.alertas.filter(a=>a.tipo==='ABONO_SIN_IDENTIFICAR');
  assert.equal(al.length,2);assert.ok(al.every(a=>a.prioridad==='ALTA'&&a.responsable===ROLES_FIN.tesoreria&&/No se aplica/.test(a.mensaje)));
  assert.equal((await repo.uno('facturas_cliente',factura.id)).saldo,TOTAL); // nada cambió
});

test('Cobro: un abono mayor que el saldo no se aplica',async()=>{
  const {repo,id}=await entregado();
  const {factura}=await facturar(repo,{id_pedido:id,fecha:HOY});
  const {movimiento}=await registrarAbono(repo,{importe:TOTAL+500,contraparte:'La Alameda SAC',ruc:RUC,fecha:HOY});
  await assert.rejects(()=>aplicarCobro(repo,{id_movimiento:movimiento.id,id_factura:factura.id,fecha:HOY}),/supera el saldo/);
  const s=await seguimientoFinanzas(repo,{fecha:HOY});
  const al=s.alertas.find(a=>a.tipo==='COBRO_MAYOR_AL_SALDO');assert.equal(al.evidencia.exceso,500);
});

test('Cobro: con varias facturas abiertas y sin glosa, decide Tesorería',()=>{
  const fs=[{id:'a',numero:'F001-00000001',ruc:RUC,saldo:100,estado:'EMITIDA'},{id:'b',numero:'F001-00000002',ruc:RUC,saldo:200,estado:'EMITIDA'}];
  const p=proponerAplicacion({ruc:RUC,importe:100,glosa:'pago varios'},fs);
  assert.equal(p.identificado,false);assert.equal(p.candidatas.length,2);assert.match(p.motivo,/2 facturas abiertas/);
  assert.equal(proponerAplicacion({ruc:RUC,importe:100,glosa:'F001-00000002'},fs).id_factura,'b');
  assert.equal(proponerAplicacion({ruc:'20111111111',importe:1},fs).identificado,false);
});

test('Cobro: validaciones del abono simulado',async()=>{
  const {repo}=await entregado();
  for(const imp of [0,-5,'x',undefined,20000000])await assert.rejects(()=>registrarAbono(repo,{importe:imp,contraparte:'X',fecha:HOY}),/importe/i);
  await assert.rejects(()=>registrarAbono(repo,{importe:10,contraparte:'',fecha:HOY}),/titular/);
  await assert.rejects(()=>registrarAbono(repo,{importe:10,contraparte:'X',ruc:'123',fecha:HOY}),/11 dígitos/);
  await assert.rejects(()=>registrarAbono(repo,{importe:10,contraparte:'X',fecha:'31/12'}),/fecha/i);
});

test('Cartera: una factura vencida alerta a cobranza y se clasifica por antigüedad',async()=>{
  const {repo,id}=await entregado();
  const {factura}=await facturar(repo,{id_pedido:id,fecha:HOY});
  let s=await seguimientoFinanzas(repo,{fecha:'2027-01-09'});
  assert.equal(s.cxc.cartera.vencido,0);assert.equal(s.cxc.cartera.tramos.POR_VENCER,TOTAL);assert.equal(s.alertas.some(a=>a.tipo==='FACTURA_VENCIDA'),false);
  s=await seguimientoFinanzas(repo,{fecha:'2027-01-11'}); // vence el 10: un día vencida
  const al=s.alertas.find(a=>a.tipo==='FACTURA_VENCIDA');
  assert.equal(al.evidencia.dias_vencida,1);assert.equal(al.responsable,ROLES_FIN.cxc);assert.equal(s.cxc.cartera.tramos['1_30'],TOTAL);assert.equal(s.cxc.cartera.pct_vencido,100);
  s=await seguimientoFinanzas(repo,{fecha:'2027-03-20'});
  assert.equal(s.cxc.cartera.tramos.MAS_60,TOTAL);
  // una vez cobrada deja de ser cartera
  const {movimiento}=await registrarAbono(repo,{importe:TOTAL,contraparte:'La Alameda SAC',ruc:RUC,fecha:'2027-01-11'});
  await aplicarCobro(repo,{id_movimiento:movimiento.id,id_factura:factura.id,fecha:'2027-01-11'});
  s=await seguimientoFinanzas(repo,{fecha:'2027-03-20'});
  assert.equal(s.cxc.cartera.saldo,0);assert.equal(s.alertas.some(a=>a.tipo==='FACTURA_VENCIDA'),false);
});

test('Una entrega lista para facturar genera alerta a Cuentas por cobrar; al facturar desaparece',async()=>{
  const {repo,id}=await entregado();
  let s=await seguimientoFinanzas(repo,{fecha:HOY});
  const al=s.alertas.find(a=>a.tipo==='ENTREGA_SIN_FACTURAR');assert.ok(al);assert.equal(al.responsable,ROLES_FIN.cxc);assert.equal(s.cxc.por_facturar[0].total,TOTAL);
  await facturar(repo,{id_pedido:id,fecha:HOY});
  s=await seguimientoFinanzas(repo,{fecha:HOY});
  assert.equal(s.alertas.some(a=>a.tipo==='ENTREGA_SIN_FACTURAR'),false);assert.equal(s.cxc.por_facturar.length,0);
});

// ================= Banco y conciliación =================
test('Conciliación: un abono pendiente aparece en el puente; al aplicarlo queda conciliado',async()=>{
  const {repo,id}=await entregado();
  const {factura}=await facturar(repo,{id_pedido:id,fecha:HOY});
  const {movimiento}=await registrarAbono(repo,{importe:5000,contraparte:'La Alameda SAC',ruc:RUC,fecha:HOY});
  let s=await seguimientoFinanzas(repo,{fecha:HOY});
  assert.equal(s.banco.conciliacion.conciliado,false);assert.equal(s.banco.conciliacion.abonos.extracto,5000);assert.equal(s.banco.conciliacion.abonos.erp,0);
  assert.equal(s.banco.conciliacion.abonos.diferencia,5000);assert.equal(s.banco.conciliacion.puente[0].referencia,'BAN-0001');
  await aplicarCobro(repo,{id_movimiento:movimiento.id,id_factura:factura.id,fecha:HOY});
  s=await seguimientoFinanzas(repo,{fecha:HOY});
  assert.equal(s.banco.conciliacion.conciliado,true);assert.equal(s.banco.conciliacion.abonos.diferencia,0);assert.equal(s.banco.conciliacion.puente.length,0);
});

test('Conciliación: un cargo del banco sin pago autorizado se escala y no se concilia solo',async()=>{
  const {repo}=await entregado();
  await registrarCargoBancario(repo,{importe:150,contraparte:'Banco',glosa:'Comisión desconocida',fecha:HOY});
  const s=await seguimientoFinanzas(repo,{fecha:HOY});
  const al=s.alertas.find(a=>a.tipo==='CARGO_SIN_PAGO');assert.ok(al);assert.equal(al.responsable,ROLES_FIN.tesoreria);
  assert.equal(s.banco.conciliacion.conciliado,false);assert.equal(s.banco.conciliacion.cargos.diferencia,150);
});

test('Conciliación: detecta un movimiento aplicado cuyo importe no coincide con el documento del ERP',()=>{
  const c=conciliar({movimientos:[{id:'m',referencia:'BAN-0001',tipo:'ABONO',importe:100,estado:'APLICADO',id_cobro:'c'}],cobros:[{id:'c',importe:90}],pagos:[]});
  assert.equal(c.conciliado,false);assert.equal(c.inconsistentes[0].referencia,'BAN-0001');
});

test('diasEntre cuenta días de calendario',()=>{assert.equal(diasEntre('2026-12-10','2026-12-17'),7);assert.equal(diasEntre('2027-01-10','2026-12-31'),-10);});

// ================= Por pagar =================
const CONCEPTO='Envases Tetra Brik 1 L';
const lineaOC=(o={})=>({concepto:CONCEPTO,unidad:'caja',cantidad:100,precio_unitario:28,...o});
async function conOrden(extra={}){
  const {repo}=await entregado({cajas:10});
  const {orden}=await crearOrdenCompra(repo,{id_proveedor:'PR-01',lineas:[lineaOC()],fecha:HOY,...extra});
  return {repo,orden};
}
const lineaFP=(o={})=>({concepto:CONCEPTO,cantidad:100,precio_unitario:28,...o});

test('Orden de compra: valida proveedor, líneas, cantidades y precios',async()=>{
  const {repo}=await entregado({cajas:10});
  const oc=(o)=>crearOrdenCompra(repo,{id_proveedor:'PR-01',lineas:[lineaOC()],fecha:HOY,...o});
  await assert.rejects(()=>oc({id_proveedor:'PR-99'}),/Proveedor no encontrado/);
  await assert.rejects(()=>oc({lineas:[]}),/al menos una línea/);
  await assert.rejects(()=>oc({lineas:[lineaOC({cantidad:0})]}),/cantidad/);
  await assert.rejects(()=>oc({lineas:[lineaOC({precio_unitario:0})]}),/precio/);
  await assert.rejects(()=>oc({lineas:[lineaOC(),lineaOC()]}),/repetido/);
  await assert.rejects(()=>oc({lineas:[lineaOC({concepto:''})]}),/concepto/);
  await assert.rejects(()=>oc({id_pedido:'00000000-0000-4000-8000-999999999999'}),/pedido indicado no existe/);
  const {orden}=await oc();
  assert.equal(orden.numero,'OC-0001');assert.equal(orden.total,2800);assert.equal(orden.estado,'EMITIDA');assert.equal(orden.creada_por,ROLES_FIN.compras);
});

test('Recepción: parcial y completa; no se recibe más de lo ordenado',async()=>{
  const {repo,orden}=await conOrden();
  await assert.rejects(()=>registrarRecepcionCompra(repo,{id_oc:orden.id,lineas:[{concepto:'Otro',cantidad:5}],fecha:HOY}),/no está en/);
  await assert.rejects(()=>registrarRecepcionCompra(repo,{id_oc:orden.id,lineas:[{concepto:CONCEPTO,cantidad:101}],fecha:HOY}),/más de lo ordenado/);
  await assert.rejects(()=>registrarRecepcionCompra(repo,{id_oc:orden.id,lineas:[{concepto:CONCEPTO,cantidad:0}],fecha:HOY}),/mayor que cero/);
  const r=await registrarRecepcionCompra(repo,{id_oc:orden.id,lineas:[{concepto:CONCEPTO,cantidad:90}],fecha:HOY});
  assert.equal(r.orden.estado,'RECIBIDA_PARCIAL');assert.equal(r.recepcion.numero,'RC-0001');
  await assert.rejects(()=>registrarRecepcionCompra(repo,{id_oc:orden.id,lineas:[{concepto:CONCEPTO,cantidad:11}],fecha:HOY}),/ya recibidas 90/);
  assert.equal((await registrarRecepcionCompra(repo,{id_oc:orden.id,lineas:[{concepto:CONCEPTO,cantidad:10}],fecha:HOY})).orden.estado,'RECIBIDA');
});

test('Cotejo de tres vías (ejemplo S13): factura por 100, recibidas 90 → diferencia de 10 cajas = S/ 280; queda en revisión y fuera de la propuesta de pagos',async()=>{
  const {repo,orden}=await conOrden();
  await registrarRecepcionCompra(repo,{id_oc:orden.id,lineas:[{concepto:CONCEPTO,cantidad:90}],fecha:HOY});
  const {factura:f,cotejo}=await registrarFacturaProveedor(repo,{id_oc:orden.id,numero:'FP-013',lineas:[lineaFP()],fecha:HOY});
  assert.equal(f.estado,'EN_REVISION');assert.equal(cotejo.resultado,'DISCREPANCIA');assert.equal(cotejo.dos_vias_ok,true);assert.equal(cotejo.tres_vias_ok,false);
  const d=cotejo.diferencias[0];assert.deepEqual([d.ordenada,d.recibida,d.facturada,d.dif_cantidad,d.dif_importe],[100,90,100,10,280]);assert.deepEqual(d.tipos,['CANTIDAD']);
  assert.equal(f.total,3304); // 2800 + IGV 504
  const s=await seguimientoFinanzas(repo,{fecha:HOY});
  assert.equal(s.cxp.propuesta_pagos.length,0);assert.equal(s.cxp.en_revision.length,1);
  const al=s.alertas.find(a=>a.tipo==='FACTURA_PROVEEDOR_EN_REVISION');
  assert.equal(al.prioridad,'ALTA');assert.equal(al.responsable,ROLES_FIN.cxp);assert.match(al.mensaje,/diferencia 10 u\. = S\/ 280\.00/);assert.match(al.mensaje,/Tesorería no paga/);
  await assert.rejects(()=>autorizarPago(repo,{id_factura:f.id,fecha:HOY}),/en revisión/);
});

test('Cotejo conforme: la factura se aprueba, entra a la propuesta, Tesorería paga y el cargo queda conciliado',async()=>{
  const {repo,orden}=await conOrden();
  await registrarRecepcionCompra(repo,{id_oc:orden.id,lineas:[{concepto:CONCEPTO,cantidad:100}],fecha:HOY});
  const {factura:f}=await registrarFacturaProveedor(repo,{id_oc:orden.id,numero:'FP-014',lineas:[lineaFP()],fecha:HOY});
  assert.equal(f.estado,'APROBADA');assert.equal(f.fecha_vencimiento,'2027-01-10');
  let s=await seguimientoFinanzas(repo,{fecha:HOY});
  assert.equal(s.cxp.propuesta_pagos.length,1);assert.equal(s.cxp.total_propuesta,3304);
  const r=await autorizarPago(repo,{id_factura:f.id,fecha:HOY});
  assert.equal(r.pago.numero,'PAG-0001');assert.equal(r.pago.autorizado_por,ROLES_FIN.tesoreria);assert.equal(r.factura.estado,'PAGADA');assert.equal(r.factura.saldo,0);
  assert.equal(r.movimiento.tipo,'CARGO');assert.equal(r.movimiento.importe,3304);
  s=await seguimientoFinanzas(repo,{fecha:HOY});
  assert.equal(s.cxp.propuesta_pagos.length,0);assert.equal(s.banco.conciliacion.conciliado,true);assert.equal(s.banco.conciliacion.cargos.diferencia,0);
  await assert.rejects(()=>autorizarPago(repo,{id_factura:f.id,fecha:HOY}),/ya fue pagada/);
});

test('Cotejo: precio distinto al de la orden (aunque la cantidad coincida) es discrepancia de precio',async()=>{
  const {repo,orden}=await conOrden();
  await registrarRecepcionCompra(repo,{id_oc:orden.id,lineas:[{concepto:CONCEPTO,cantidad:100}],fecha:HOY});
  const {cotejo,factura}=await registrarFacturaProveedor(repo,{id_oc:orden.id,numero:'FP-015',lineas:[lineaFP({precio_unitario:30})],fecha:HOY});
  assert.equal(factura.estado,'EN_REVISION');assert.deepEqual(cotejo.diferencias[0].tipos,['PRECIO']);assert.equal(cotejo.dos_vias_ok,false);assert.equal(cotejo.diferencias[0].dif_precio,2);
});

test('Cotejo: concepto no ordenado, y facturar menos de lo recibido, se tratan correctamente',async()=>{
  const {repo,orden}=await conOrden();
  await registrarRecepcionCompra(repo,{id_oc:orden.id,lineas:[{concepto:CONCEPTO,cantidad:100}],fecha:HOY});
  const a=await registrarFacturaProveedor(repo,{id_oc:orden.id,numero:'FP-016',lineas:[lineaFP({concepto:'Servicio no pedido',cantidad:1,precio_unitario:50})],fecha:HOY});
  assert.equal(a.factura.estado,'EN_REVISION');assert.ok(a.cotejo.diferencias.find(d=>d.concepto==='Servicio no pedido').tipos.includes('NO_ORDENADO'));
  const b=await registrarFacturaProveedor(repo,{id_oc:orden.id,numero:'FP-017',lineas:[lineaFP({cantidad:60})],fecha:HOY});
  assert.equal(b.factura.estado,'APROBADA'); // factura parcial: 60 de las 100 recibidas
});

test('Cotejo: lo ya facturado consume lo recibido (no se factura dos veces la misma recepción)',async()=>{
  const {repo,orden}=await conOrden();
  await registrarRecepcionCompra(repo,{id_oc:orden.id,lineas:[{concepto:CONCEPTO,cantidad:100}],fecha:HOY});
  assert.equal((await registrarFacturaProveedor(repo,{id_oc:orden.id,numero:'FP-A',lineas:[lineaFP({cantidad:70})],fecha:HOY})).factura.estado,'APROBADA');
  const b=await registrarFacturaProveedor(repo,{id_oc:orden.id,numero:'FP-B',lineas:[lineaFP({cantidad:70})],fecha:HOY});
  assert.equal(b.factura.estado,'EN_REVISION');assert.equal(b.cotejo.diferencias[0].dif_cantidad,40);
});

test('Factura de proveedor: no se registra dos veces el mismo número del mismo proveedor',async()=>{
  const {repo,orden}=await conOrden();
  await registrarRecepcionCompra(repo,{id_oc:orden.id,lineas:[{concepto:CONCEPTO,cantidad:100}],fecha:HOY});
  await registrarFacturaProveedor(repo,{id_oc:orden.id,numero:'FP-020',lineas:[lineaFP({cantidad:50})],fecha:HOY});
  await assert.rejects(()=>registrarFacturaProveedor(repo,{id_oc:orden.id,numero:'fp-020',lineas:[lineaFP({cantidad:50})],fecha:HOY}),/duplicada/);
  await assert.rejects(()=>registrarFacturaProveedor(repo,{id_oc:orden.id,numero:'FP 021!',lineas:[lineaFP({cantidad:10})],fecha:HOY}),/solo admite/);
  await assert.rejects(()=>registrarFacturaProveedor(repo,{id_oc:orden.id,numero:'FP-022',lineas:[],fecha:HOY}),/al menos una línea/);
  await assert.rejects(()=>registrarFacturaProveedor(repo,{id_oc:'00000000-0000-4000-8000-999999999999',numero:'FP-023',lineas:[lineaFP()],fecha:HOY}),/Orden de compra no encontrada/);
});

test('Resolución 1: Almacén registra lo que faltaba; se vuelve a cotejar y la factura se aprueba',async()=>{
  const {repo,orden}=await conOrden();
  await registrarRecepcionCompra(repo,{id_oc:orden.id,lineas:[{concepto:CONCEPTO,cantidad:90}],fecha:HOY});
  const {factura:f}=await registrarFacturaProveedor(repo,{id_oc:orden.id,numero:'FP-013',lineas:[lineaFP()],fecha:HOY});
  const sigue=await recotejarFactura(repo,{id_factura:f.id,fecha:HOY});
  assert.equal(sigue.factura.estado,'EN_REVISION'); // nada cambió
  await registrarRecepcionCompra(repo,{id_oc:orden.id,lineas:[{concepto:CONCEPTO,cantidad:10}],fecha:HOY});
  const ok=await recotejarFactura(repo,{id_factura:f.id,fecha:HOY});
  assert.equal(ok.factura.estado,'APROBADA');assert.equal(ok.factura.revisada_por,ROLES_FIN.cxp);
  await assert.rejects(()=>recotejarFactura(repo,{id_factura:f.id,fecha:HOY}),/en revisión/);
});

test('Resolución 2: se rechaza y el proveedor emite una factura corregida por lo recibido (FP-013-R)',async()=>{
  const {repo,orden}=await conOrden();
  await registrarRecepcionCompra(repo,{id_oc:orden.id,lineas:[{concepto:CONCEPTO,cantidad:90}],fecha:HOY});
  const {factura:f}=await registrarFacturaProveedor(repo,{id_oc:orden.id,numero:'FP-013',lineas:[lineaFP()],fecha:HOY});
  await assert.rejects(()=>registrarFacturaProveedor(repo,{id_oc:orden.id,numero:'FP-013-R',lineas:[lineaFP({cantidad:90})],corrige:f.id,fecha:HOY}),/solo se registra una factura corregida de una factura rechazada/i);
  await assert.rejects(()=>solicitarCorreccion(repo,{id_factura:f.id,motivo:'',fecha:HOY}),/motivo/);
  const rech=await solicitarCorreccion(repo,{id_factura:f.id,motivo:'Facturó 100 y se recibieron 90',fecha:HOY});
  assert.equal(rech.factura.estado,'RECHAZADA');
  await assert.rejects(()=>autorizarPago(repo,{id_factura:f.id,fecha:HOY}),/rechazada/);
  const {factura:r,cotejo}=await registrarFacturaProveedor(repo,{id_oc:orden.id,numero:'FP-013-R',lineas:[lineaFP({cantidad:90})],corrige:f.id,fecha:HOY});
  assert.equal(cotejo.resultado,'CONFORME');assert.equal(r.estado,'APROBADA');assert.equal(r.subtotal,2520);assert.equal(r.corrige,f.id); // S/ 2.520 válidos, como en S13
  await assert.rejects(()=>registrarFacturaProveedor(repo,{id_oc:orden.id,numero:'FP-013-R2',lineas:[lineaFP({cantidad:90})],corrige:f.id,fecha:HOY}),/ya tiene una corrección/);
  const s=await seguimientoFinanzas(repo,{fecha:HOY});
  assert.equal(s.cxp.propuesta_pagos.length,1);assert.equal(s.cxp.en_revision.length,0);assert.equal(s.cxp.propuesta_pagos[0].numero,'FP-013-R');
});

test('Pago vencido: una factura aprobada y vencida alerta a Tesorería; la propuesta se ordena por vencimiento',async()=>{
  const {repo,orden}=await conOrden();
  await registrarRecepcionCompra(repo,{id_oc:orden.id,lineas:[{concepto:CONCEPTO,cantidad:100}],fecha:HOY});
  await registrarFacturaProveedor(repo,{id_oc:orden.id,numero:'FP-B',lineas:[lineaFP({cantidad:30})],plazo_dias:30,fecha:HOY});
  await registrarFacturaProveedor(repo,{id_oc:orden.id,numero:'FP-A',lineas:[lineaFP({cantidad:30})],plazo_dias:10,fecha:HOY});
  let s=await seguimientoFinanzas(repo,{fecha:HOY});
  assert.deepEqual(s.cxp.propuesta_pagos.map(f=>f.numero),['FP-A','FP-B']);assert.equal(s.alertas.some(a=>a.tipo==='PAGO_VENCIDO'),false);
  s=await seguimientoFinanzas(repo,{fecha:'2026-12-25'});
  const al=s.alertas.filter(a=>a.tipo==='PAGO_VENCIDO');assert.equal(al.length,1);assert.equal(al[0].evidencia.factura,'FP-A');assert.equal(al[0].responsable,ROLES_FIN.tesoreria);
});

test('Caso guiado de cuentas por pagar: reproduce el ejemplo de S13 y no se carga dos veces',async()=>{
  const {repo}=await entregado({cajas:10});
  const r=await cargarCasoCuentasPorPagar(repo,{fecha:HOY});
  assert.equal(r.factura.estado,'EN_REVISION');assert.equal(r.cotejo.diferencias[0].dif_importe,280);
  await assert.rejects(()=>cargarCasoCuentasPorPagar(repo,{fecha:HOY}),/ya está cargado/);
});

test('cotejoTresVias es una función pura con tolerancia configurable',()=>{
  const oc={lineas:[{concepto:'X',cantidad:100,precio_unitario:10}]};
  const recepciones=[{lineas:[{concepto:'X',cantidad:98}]}];
  assert.equal(cotejoTresVias({oc,recepciones,lineas:[{concepto:'X',cantidad:100,precio_unitario:10}]}).resultado,'DISCREPANCIA');
  assert.equal(cotejoTresVias({oc,recepciones,lineas:[{concepto:'X',cantidad:100,precio_unitario:10}],tolerancia:{cantidad:2,precio:0}}).resultado,'CONFORME');
});

test('La bitácora de finanzas registra actor y correlación, y no repite eventos por clave',async()=>{
  const {repo,id}=await entregado();
  const {factura}=await facturar(repo,{id_pedido:id,fecha:HOY});
  const ev=await repo.listar('eventos_fin');
  assert.ok(ev.every(e=>e.actor&&e.tipo&&e.resultado&&e.fecha_sim));
  assert.equal(ev.find(e=>e.tipo==='FACTURA_EMITIDA').referencia,factura.numero);
  const n=ev.length;
  await registrarAbono(repo,{importe:10,contraparte:'X',fecha:HOY});
  assert.equal((await repo.listar('eventos_fin')).length,n+1);
});
