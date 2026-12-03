import test from 'node:test';
import assert from 'node:assert/strict';
import {validarPreparacion,validarDespacho,validarRecepcion,validarFactura,pendientePorFacturar,montoDocumento,conciliar} from '../lib/postpedido.js';
import {otif,otifDoble} from '../lib/otif.js';

// Caso PC4: 360 cajas = 180 UHT + 60 evaporada + 120 fresca. El almacén solo prepara 340 (faltan 20 de evaporada).
const PEDIDO=[{id_producto:'PRD-001',cajas:180},{id_producto:'PRD-002',cajas:60},{id_producto:'PRD-003',cajas:120}];
const PREPARADO=[{id_producto:'PRD-001',cajas:180},{id_producto:'PRD-002',cajas:40},{id_producto:'PRD-003',cajas:120}];
const FALTANTE=[{id_producto:'PRD-002',cajas:20}];
const PRECIOS={'PRD-001':60,'PRD-002':58,'PRD-003':62};
const conPrecio=(lineas,d=0)=>lineas.map(l=>({...l,precio_unitario:PRECIOS[l.id_producto],descuento_pct:d}));

test('Preparación: detecta el faltante de 20 cajas y no deja preparar más de lo pedido',()=>{
  const x=validarPreparacion(PEDIDO,PREPARADO);
  assert.equal(x.faltante_total,20);assert.equal(x.completo,false);
  assert.deepEqual(x.lineas.find(l=>l.id_producto==='PRD-002'),{id_producto:'PRD-002',pedido:60,preparado:40,faltante:20});
  assert.throws(()=>validarPreparacion(PEDIDO,[{id_producto:'PRD-002',cajas:61}]),/No se pueden preparar 61/);
  assert.throws(()=>validarPreparacion(PEDIDO,[{id_producto:'PRD-999',cajas:1}]),/no está en el pedido/);
  assert.equal(validarPreparacion(PEDIDO,PEDIDO).completo,true);
});

test('R1: no se despacha sin pedido aprobado',()=>{
  assert.throws(()=>validarDespacho({estadoPedido:'BORRADOR',preparado:PREPARADO,solicitud:PREPARADO}),/no está aprobado/);
  assert.equal(validarDespacho({estadoPedido:'PROGRAMADO_CONDICIONAL',preparado:PREPARADO,solicitud:PREPARADO}),true);
});

test('R2: no se despacha más de lo preparado ni se vuelve a despachar lo que ya salió',()=>{
  assert.throws(()=>validarDespacho({estadoPedido:'REGISTRADO',preparado:PREPARADO,solicitud:[{id_producto:'PRD-002',cajas:60}]}),/solo hay 40 preparadas/);
  assert.throws(()=>validarDespacho({estadoPedido:'REGISTRADO',preparado:PREPARADO,despachado:PREPARADO,solicitud:[{id_producto:'PRD-001',cajas:1}]}),/solo hay 0 preparadas/);
  assert.throws(()=>validarDespacho({estadoPedido:'REGISTRADO',preparado:PREPARADO,solicitud:[]}),/Indica qué cajas/);
});

test('La recepción del cliente no supera lo que salió con guía',()=>{
  assert.equal(validarRecepcion({despachado:PREPARADO,recepcion:PREPARADO}),true);
  assert.throws(()=>validarRecepcion({despachado:PREPARADO,entregado:PREPARADO,recepcion:[{id_producto:'PRD-001',cajas:1}]}),/con guía solo salieron 0/);
});

test('R3: no se factura más de lo entregado, y lo facturado se descuenta',()=>{
  assert.throws(()=>validarFactura({entregado:PREPARADO,solicitud:PEDIDO}),/solo hay 40 entregadas sin facturar/);
  assert.equal(validarFactura({entregado:PREPARADO,solicitud:PREPARADO}),true);
  assert.throws(()=>validarFactura({entregado:PREPARADO,facturado:PREPARADO,solicitud:[{id_producto:'PRD-003',cajas:1}]}),/solo hay 0/);
  assert.deepEqual(pendientePorFacturar([...PREPARADO,...FALTANTE],PREPARADO),FALTANTE);
});

test('Facturas del caso: S/ 24,260.80 + S/ 1,368.80 = S/ 25,629.60 (el total del pedido)',()=>{
  const f1=montoDocumento(conPrecio(PREPARADO)),f2=montoDocumento(conPrecio(FALTANTE)),pedido=montoDocumento(conPrecio(PEDIDO));
  assert.equal(f1.total,24260.8);assert.equal(f2.total,1368.8);assert.equal(pedido.total,25629.6);
  assert.equal(Math.round((f1.total+f2.total)*100)/100,pedido.total);
  assert.equal(montoDocumento([{id_producto:'PRD-001',cajas:100,precio_unitario:60}]).total,7080); // caso normal
  assert.throws(()=>montoDocumento([]),/no tiene líneas/);
});

test('Conciliación: tras la primera entrega es PARCIAL_AUTORIZADO; tras la segunda, CONCILIADO',()=>{
  const parcial=conciliar({pedido:PEDIDO,guias:PREPARADO,entregas:PREPARADO,facturas:PREPARADO,pendienteAutorizado:FALTANTE});
  assert.equal(parcial.estado,'PARCIAL_AUTORIZADO');
  assert.equal(parcial.lineas.find(l=>l.id_producto==='PRD-002').resultado,'VARIACION_AUTORIZADA');
  assert.equal(parcial.lineas.find(l=>l.id_producto==='PRD-001').resultado,'COINCIDE');
  const completo=conciliar({pedido:PEDIDO,guias:PEDIDO,entregas:PEDIDO,facturas:PEDIDO});
  assert.equal(completo.estado,'CONCILIADO');assert.equal(completo.requiere_persona,false);
});

test('Una diferencia sin autorización es DISCREPANCIA y exige a una persona',()=>{
  const sinAutorizar=conciliar({pedido:PEDIDO,guias:PREPARADO,facturas:PREPARADO});
  assert.equal(sinAutorizar.estado,'DISCREPANCIA');assert.equal(sinAutorizar.requiere_persona,true);
  assert.equal(sinAutorizar.discrepancias[0].motivo,'FALTANTE_SIN_AUTORIZACION');
  const masFacturado=conciliar({pedido:PEDIDO,guias:PREPARADO,entregas:PREPARADO,facturas:PEDIDO,pendienteAutorizado:FALTANTE});
  assert.equal(masFacturado.estado,'DISCREPANCIA');
  assert.ok(masFacturado.discrepancias.some(d=>d.motivo==='FACTURADO_MAS_QUE_ENTREGADO'));
  const guiaMayor=conciliar({pedido:PREPARADO,guias:PEDIDO,facturas:PEDIDO});
  assert.ok(guiaMayor.discrepancias.some(d=>d.motivo==='GUIA_MAYOR_AL_PEDIDO'));
  const otro=conciliar({pedido:PEDIDO,guias:[...PEDIDO,{id_producto:'PRD-999',cajas:1}],facturas:[...PEDIDO,{id_producto:'PRD-999',cajas:1}]});
  assert.ok(otro.discrepancias.some(d=>d.motivo==='PRODUCTO_FUERA_DEL_PEDIDO'));
});

test('Conciliación en dinero: tolera el céntimo de redondeo por factura (caso con 8 % de descuento)',()=>{
  const pedido=montoDocumento(conPrecio(PEDIDO,8)),f1=montoDocumento(conPrecio(PREPARADO,8)),f2=montoDocumento(conPrecio(FALTANTE,8));
  assert.equal(pedido.total,23579.23);assert.equal(f1.total,22319.94);assert.equal(f2.total,1259.3);
  const ok=conciliar({pedido:PEDIDO,guias:PEDIDO,facturas:PEDIDO,montos:{pedido:pedido.total,facturado:f1.total+f2.total,n_facturas:2}});
  assert.equal(ok.estado,'CONCILIADO'); // 23,579.24 frente a 23,579.23: un céntimo de redondeo
  const mal=conciliar({pedido:PEDIDO,guias:PEDIDO,facturas:PEDIDO,montos:{pedido:pedido.total,facturado:23000,n_facturas:2}});
  assert.ok(mal.discrepancias.some(d=>d.motivo==='MONTO_NO_COINCIDE'));
});

// ---- OTIF ----
const LUN='2026-12-14',MAR='2026-12-15';
const ORIGINAL={partes:[{fecha:LUN,cajas:360}]};
const RENEGOCIADA={partes:[{fecha:LUN,cajas:340},{fecha:MAR,cajas:20}]};

test('OTIF original INCUMPLIDO y renegociado PENDIENTE al cerrar la primera entrega (340 el lunes)',()=>{
  const r=otifDoble(ORIGINAL,RENEGOCIADA,[{fecha:LUN,cajas:340}]);
  assert.equal(r.original.estado,'INCUMPLIDO');
  assert.equal(r.original.partes[0].motivo,'INCOMPLETA');
  assert.equal(r.original.fill_rate_primera_pct,94.4);
  assert.equal(r.renegociada.estado,'PENDIENTE');
  assert.equal(r.renegociada.fill_rate_primera_pct,100);
});

test('Con las dos entregas (340 el lunes y 20 el martes): original sigue INCUMPLIDO (tarde) y renegociado CUMPLIDO',()=>{
  const entregas=[{fecha:LUN,cajas:340},{fecha:MAR,cajas:20}];
  const r=otifDoble(ORIGINAL,RENEGOCIADA,entregas);
  assert.equal(r.original.estado,'INCUMPLIDO');assert.equal(r.original.partes[0].motivo,'TARDE');
  assert.equal(r.renegociada.estado,'CUMPLIDO');
});

test('La promesa original no se reescribe: entregar completo y a tiempo la cumple',()=>{
  assert.equal(otif(ORIGINAL,[{fecha:LUN,cajas:360}]).estado,'CUMPLIDO');
  assert.equal(otif(ORIGINAL,[{fecha:'2026-12-13',cajas:360}]).estado,'CUMPLIDO'); // antes de la fecha también cumple
});

test('OTIF: sin entregas observadas todo está pendiente; una entrega tardía incumple la renegociada',()=>{
  assert.equal(otif(RENEGOCIADA,[]).estado,'PENDIENTE');
  const tarde=otif(RENEGOCIADA,[{fecha:LUN,cajas:340},{fecha:'2026-12-16',cajas:20}]);
  assert.equal(tarde.estado,'INCUMPLIDO');assert.equal(tarde.partes[1].motivo,'TARDE');
  const cerrado=otif(RENEGOCIADA,[{fecha:LUN,cajas:340}],{cierre:'2026-12-16'});
  assert.equal(cerrado.estado,'INCUMPLIDO');assert.equal(cerrado.partes[1].motivo,'INCOMPLETA');
});

test('OTIF valida sus datos de entrada',()=>{
  assert.throws(()=>otif({partes:[]},[]),/al menos una parte/);
  assert.throws(()=>otif({partes:[{fecha:'mañana',cajas:5}]},[]),/fecha inválida/);
  assert.throws(()=>otif(ORIGINAL,[{fecha:LUN,cajas:0}]),/entero positivo/);
});
