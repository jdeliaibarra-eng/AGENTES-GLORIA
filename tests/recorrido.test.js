import test from 'node:test';
import assert from 'node:assert/strict';
import {prepararPedido,proponerCambioEntrega,responderClienteCambio,decidirCambioEntrega,despachar,confirmarRecepcion,facturar,registrarCobro,conciliarPedido,liberarProduccion,seguimiento} from '../lib/recorrido.js';
import {repoMemoria} from './repo_memoria.mjs';

// Constancia de entrega (POD) que firma el cliente al recibir
const POD={recibido_por:'Jorge Quispe',hora:'10:30'};
const VIE='2026-12-11',LUN='2026-12-14',MAR='2026-12-15';
const ID='ped-1';
const paso=(s,clave)=>s.pasos.find(p=>p.clave===clave);
const dinero=n=>Math.round(n*100)/100;

// Pedido de La Alameda (caso PC4): 360 cajas prometidas completas el lunes. El almacén solo tiene 340 liberadas;
// las otras 20 de evaporada dependen de la orden de producción OP-EVA-1711, disponible el martes.
function casoPC4(lotes){
  const lineas=[{id_producto:'PRD-001',cajas:180,precio_unitario:60,descuento_pct:0},{id_producto:'PRD-002',cajas:60,precio_unitario:58,descuento_pct:0},{id_producto:'PRD-003',cajas:120,precio_unitario:62,descuento_pct:0}];
  return repoMemoria({
    pedido:{id_pedido:ID,id_cliente:'CLI-LA-001',estado:'PROGRAMADO_CONDICIONAL',total:25629.6,forma_pago:'CREDITO',plazo_credito_dias:30,lineas,
      entregas:lineas.map(l=>({id_producto:l.id_producto,cajas:l.cajas,fecha:LUN,origen:'STOCK'}))},
    reservado:lotes||[{id_producto:'PRD-001',cajas:180},{id_producto:'PRD-002',cajas:40},{id_producto:'PRD-003',cajas:120}],
    produccion:[{id_producto:'PRD-002',cajas:20,fecha_disponibilidad:MAR}]
  });
}

test('Caso normal: 100 cajas de UHT, todo cuadra y se factura S/ 7,080',async()=>{
  const repo=repoMemoria({
    pedido:{id_pedido:ID,id_cliente:'CLI-LA-001',estado:'REGISTRADO',total:7080,forma_pago:'CONTADO',lineas:[{id_producto:'PRD-001',cajas:100,precio_unitario:60,descuento_pct:0}],
      entregas:[{id_producto:'PRD-001',cajas:100,fecha:LUN,origen:'STOCK'}]},
    reservado:[{id_producto:'PRD-001',cajas:100}]
  });
  const h={id_pedido:ID,hoy:VIE};
  const prep=await prepararPedido(repo,h);
  assert.equal(prep.completo,true);assert.equal(prep.propuesta_sugerida,null);
  const guia=await despachar(repo,h);
  assert.equal(guia.numero,'GR-001');assert.equal(guia.fecha,LUN);
  await confirmarRecepcion(repo,{...h,id_guia:guia.id,...POD});
  const {factura,cuenta_por_cobrar}=await facturar(repo,h);
  assert.equal(factura.total,7080);assert.equal(cuenta_por_cobrar.vencimiento,LUN); // contado: vence el mismo día
  const c=await conciliarPedido(repo,h);
  assert.equal(c.estado,'CONCILIADO');
  await registrarCobro(repo,{...h,id_cxc:cuenta_por_cobrar.id,monto:7080});
  const s=await seguimiento(repo,ID);
  assert.equal(s.pedido.estado,'COBRADO');
  assert.equal(s.otif.original.estado,'CUMPLIDO');assert.equal(s.otif.renegociada.estado,'CUMPLIDO');
  assert.deepEqual(s.pasos.map(p=>p.estado),['COMPLETADO','COMPLETADO','NO_APLICA','COMPLETADO','COMPLETADO','COMPLETADO','COMPLETADO','COMPLETADO']);
  assert.equal(s.cifras.saldo_por_cobrar,0);
});

test('Excepción: 360 pedidas, 340 preparables. El agente propone, una persona aprueba, se factura solo lo entregado',async()=>{
  const repo=casoPC4();
  const h={id_pedido:ID,hoy:VIE};

  // 1) El almacén prepara lo que hay: faltan 20 cajas de evaporada.
  const prep=await prepararPedido(repo,h);
  assert.equal(prep.faltante_total,20);assert.equal(prep.completo,false);
  assert.equal(prep.propuesta_sugerida.fecha_primera,LUN);assert.equal(prep.propuesta_sugerida.fecha_faltante,MAR);
  let s=await seguimiento(repo,ID);
  assert.equal(paso(s,'preparacion').alerta,'340 de 360 cajas preparadas');
  assert.equal(paso(s,'cambio_entrega').estado,'PENDIENTE');

  // 2) El agente NO decide solo: propone y escala a Jefatura Comercial.
  const sol=await proponerCambioEntrega(repo,h);
  assert.equal(sol.estado,'PENDIENTE_JEFATURA');assert.equal(sol.aceptada_cliente,false);
  assert.deepEqual(sol.propuesta.lineas.filter(l=>l.fecha===MAR),[{id_producto:'PRD-002',cajas:20,fecha:MAR}]);
  await assert.rejects(()=>proponerCambioEntrega(repo,h),/ya hay una solicitud/i);
  s=await seguimiento(repo,ID);
  assert.equal(paso(s,'cambio_entrega').estado,'EN_PROCESO');
  assert.equal(s.promesa_vigente.version,1); // todavía rige la promesa original

  // 3) R5: no se aplica con solo una de las dos decisiones. Primero Jefatura, luego el cliente.
  await assert.rejects(()=>decidirCambioEntrega(repo,{...h,id_solicitud:sol.id,decision:'RECHAZAR',comentario:''}),/motivo del rechazo/);
  await decidirCambioEntrega(repo,{...h,id_solicitud:sol.id,decision:'APROBAR',comentario:'Aprobado: la producción llega el martes'});
  s=await seguimiento(repo,ID);
  assert.equal(s.promesa_vigente.version,1);assert.equal(paso(s,'cambio_entrega').estado,'EN_PROCESO');
  await responderClienteCambio(repo,{...h,id_solicitud:sol.id,aceptar:true});
  s=await seguimiento(repo,ID);
  assert.equal(s.promesa_vigente.version,2);assert.equal(s.promesa_vigente.tipo,'RENEGOCIADA');
  assert.deepEqual(s.promesa_vigente.partes,[{fecha:LUN,cajas:340},{fecha:MAR,cajas:20}]);
  assert.equal(paso(s,'cambio_entrega').estado,'COMPLETADO');

  // 4) Despacho y entrega del lunes: 340 cajas.
  const g1=await despachar(repo,h);
  assert.equal(g1.numero,'GR-001');assert.equal(g1.fecha,LUN);
  assert.equal(g1.lineas.reduce((t,l)=>t+l.cajas,0),340);
  await confirmarRecepcion(repo,{...h,id_guia:g1.id,...POD});
  s=await seguimiento(repo,ID);
  assert.equal(s.otif.original.estado,'INCUMPLIDO');assert.equal(s.otif.original.partes[0].motivo,'INCOMPLETA');
  assert.equal(s.otif.original.fill_rate_primera_pct,94.4);
  assert.equal(s.otif.renegociada.estado,'PENDIENTE');

  // 5) Se factura solo lo entregado y la conciliación queda parcial pero autorizada.
  const f1=await facturar(repo,h);
  assert.equal(f1.factura.total,24260.8);
  assert.equal(f1.cuenta_por_cobrar.vencimiento,'2027-01-13'); // crédito a 30 días desde la entrega
  await assert.rejects(()=>facturar(repo,h),/No hay cajas entregadas pendientes de facturar/); // R3
  const c1=await conciliarPedido(repo,h);
  assert.equal(c1.estado,'PARCIAL_AUTORIZADO');
  assert.equal(c1.lineas.find(l=>l.id_producto==='PRD-002').resultado,'VARIACION_AUTORIZADA');

  // 6) Llegan las 20 cajas de evaporada: se prepara el total, se despacha, se entrega y se factura el resto.
  await liberarProduccion(repo,h); // Calidad libera la producción de OP-EVA-1711 (disponible el martes)
  await prepararPedido(repo,{...h,lineas:[{id_producto:'PRD-001',cajas:180},{id_producto:'PRD-002',cajas:60},{id_producto:'PRD-003',cajas:120}]});
  const g2=await despachar(repo,h);
  assert.equal(g2.numero,'GR-002');assert.equal(g2.fecha,MAR);assert.deepEqual(g2.lineas,[{id_producto:'PRD-002',cajas:20}]);
  await confirmarRecepcion(repo,{...h,id_guia:g2.id,...POD});
  const f2=await facturar(repo,h);
  assert.equal(f2.factura.total,1368.8);
  assert.equal(dinero(f1.factura.total+f2.factura.total),25629.6);
  const c2=await conciliarPedido(repo,h);
  assert.equal(c2.estado,'CONCILIADO');

  // 7) Evidencia final: la promesa original sigue intacta y el OTIF se mide por separado.
  s=await seguimiento(repo,ID);
  assert.equal(s.otif.original.estado,'INCUMPLIDO');assert.equal(s.otif.original.partes[0].motivo,'TARDE');
  assert.equal(s.otif.renegociada.estado,'CUMPLIDO');
  const original=repo.tablas.promesas_entrega.find(p=>p.tipo==='ORIGINAL');
  assert.equal(original.vigente,false);assert.equal(original.lineas.reduce((t,l)=>t+l.cajas,0),360);
  assert.ok(original.lineas.every(l=>l.fecha===LUN));
  assert.equal(s.pedido.estado,'CONCILIADO');
  const acciones=s.bitacora.map(b=>b.accion).join(' | ');
  for(const texto of ['Promesa original registrada y congelada (v1)','Preparó 340 de 360 cajas','Detectó un faltante de 20 cajas','Propuso una entrega parcial y la escaló a Jefatura Comercial','Aprobó el cambio de entrega','Aceptó la nueva entrega','promesa renegociada vigente (v2)','OTIF actualizado','CONCILIADO'])
    assert.ok(acciones.includes(texto),`Falta en la bitácora: ${texto}`);
  assert.ok(s.bitacora.some(b=>b.rol==='Jefatura Comercial'&&b.actor.includes('Jefatura')));
  await assert.rejects(()=>repo.actualizar('promesas_entrega',original.id,{lineas:[]}),/congelada/);
  await assert.rejects(()=>repo.actualizar('bitacora_eventos',s.bitacora[0].id,{accion:'x'}),/solo lectura/);
});

test('Controles: sin pedido aprobado no se prepara ni se despacha, y el rechazo del cliente no cambia la promesa',async()=>{
  const repo=casoPC4(),h={id_pedido:ID,hoy:VIE};
  repo.pedidoActual.estado='BORRADOR';
  await assert.rejects(()=>prepararPedido(repo,h),/no está aprobado/);
  repo.pedidoActual.estado='PROGRAMADO_CONDICIONAL';
  await prepararPedido(repo,h);
  repo.pedidoActual.estado='CANCELADO';
  await assert.rejects(()=>despachar(repo,h),/no está aprobado/); // R1
  repo.pedidoActual.estado='EN_PREPARACION';
  await assert.rejects(()=>despachar(repo,{...h,lineas:[{id_producto:'PRD-002',cajas:60}]}),/solo hay 40 preparadas/); // R2
  const sol=await proponerCambioEntrega(repo,h);
  await decidirCambioEntrega(repo,{...h,id_solicitud:sol.id,decision:'APROBAR'});
  await responderClienteCambio(repo,{...h,id_solicitud:sol.id,aceptar:false});
  const s=await seguimiento(repo,ID);
  assert.equal(s.promesa_vigente.version,1);assert.equal(paso(s,'cambio_entrega').estado,'BLOQUEADO');
  await assert.rejects(()=>responderClienteCambio(repo,{...h,id_solicitud:sol.id,aceptar:true}),/ya fue respondida/);
});

test('Sin conciliar a ciegas: con la entrega parcial sin aprobar, el faltante es una discrepancia para Finanzas',async()=>{
  const repo=casoPC4(),h={id_pedido:ID,hoy:VIE};
  await prepararPedido(repo,h);
  const g=await despachar(repo,h);
  await confirmarRecepcion(repo,{...h,id_guia:g.id,...POD});
  assert.equal((await conciliarPedido(repo,h)).estado,'SIN_FACTURAS');
  await facturar(repo,h);
  const c=await conciliarPedido(repo,h);
  assert.equal(c.estado,'DISCREPANCIA');assert.equal(c.requiere_persona,true);
  assert.equal(c.discrepancias[0].motivo,'FALTANTE_SIN_AUTORIZACION');
  assert.equal((await seguimiento(repo,ID)).pasos.find(p=>p.clave==='conciliacion').estado,'BLOQUEADO');
});

test('Cobros: no se cobra más que el saldo y el pedido pasa a COBRADO solo cuando todo está pagado',async()=>{
  const repo=casoPC4(),h={id_pedido:ID,hoy:VIE};
  await prepararPedido(repo,h);
  const sol=await proponerCambioEntrega(repo,h);
  await decidirCambioEntrega(repo,{...h,id_solicitud:sol.id,decision:'APROBAR'});
  await responderClienteCambio(repo,{...h,id_solicitud:sol.id,aceptar:true});
  const g=await despachar(repo,h);
  await confirmarRecepcion(repo,{...h,id_guia:g.id,...POD});
  const {cuenta_por_cobrar:cxc}=await facturar(repo,h);
  await assert.rejects(()=>registrarCobro(repo,{...h,id_cxc:cxc.id,monto:30000}),/supera el saldo/);
  await assert.rejects(()=>registrarCobro(repo,{...h,id_cxc:cxc.id,monto:0}),/mayor que cero/);
  const r=await registrarCobro(repo,{...h,id_cxc:cxc.id,monto:10000});
  assert.equal(r.cuenta_por_cobrar.saldo,14260.8);assert.equal(r.cuenta_por_cobrar.estado,'PARCIAL');
  await registrarCobro(repo,{...h,id_cxc:cxc.id,monto:14260.8});
  assert.equal(repo.pedidoActual.estado,'ENTREGADO_PARCIAL'); // faltan 20 cajas por entregar y facturar: aún no está COBRADO
  assert.equal((await seguimiento(repo,ID)).cifras.saldo_por_cobrar,0);
});

test('Generalidad: otro cliente, otros precios y descuento, preparación dictada (70 de 100) — nada depende del caso La Alameda',async()=>{
  const repo=repoMemoria({
    pedido:{id_pedido:'ped-x',id_cliente:'CLI-NUEVO-9',estado:'REGISTRADO',total:6389.7,forma_pago:'CONTADO',
      lineas:[{id_producto:'PRD-003',cajas:100,precio_unitario:57,descuento_pct:5}],entregas:[{id_producto:'PRD-003',cajas:100,fecha:'2027-01-20',origen:'STOCK'}]},
    reservado:[{id_producto:'PRD-003',cajas:100}]
  });
  const h={id_pedido:'ped-x',hoy:'2027-01-15'};
  const prep=await prepararPedido(repo,{...h,lineas:[{id_producto:'PRD-003',cajas:70}]}); // lo dicta quien opera el almacén
  assert.equal(prep.faltante_total,30);
  assert.equal(prep.propuesta_sugerida.fecha_primera,'2027-01-20');
  assert.equal(prep.propuesta_sugerida.fecha_faltante,'2027-01-21'); // siguiente día hábil
  const sol=await proponerCambioEntrega(repo,h);
  await decidirCambioEntrega(repo,{...h,id_solicitud:sol.id,decision:'APROBAR'});
  await responderClienteCambio(repo,{...h,id_solicitud:sol.id,aceptar:true});
  const g=await despachar(repo,h);
  await confirmarRecepcion(repo,{...h,id_guia:g.id,...POD});
  const f=await facturar(repo,h);
  assert.equal(f.factura.total,4472.79); // 70 cajas × (S/ 57 − 5 %) = S/ 3,790.50 + IGV: usa el precio y el descuento del pedido
});

test('Un nuevo reparto debe cubrir exactamente lo pedido y no usar fechas pasadas',async()=>{
  const repo=casoPC4(),h={id_pedido:ID,hoy:VIE};
  await prepararPedido(repo,h);
  await assert.rejects(()=>proponerCambioEntrega(repo,{...h,lineas:[{id_producto:'PRD-001',cajas:100,fecha:LUN}]}),/debe cubrir las 180 cajas/);
  await assert.rejects(()=>proponerCambioEntrega(repo,{...h,lineas:[{id_producto:'PRD-001',cajas:180,fecha:'2026-12-01'},{id_producto:'PRD-002',cajas:60,fecha:LUN},{id_producto:'PRD-003',cajas:120,fecha:LUN}]}),/no sea anterior a hoy/);
  await assert.rejects(()=>proponerCambioEntrega(repo,{...h,lineas:[{id_producto:'PRD-009',cajas:1,fecha:LUN}]}),/no está en el pedido/);
});

test('Inventario y saldos: lo despachado baja el stock, la producción liberada completa el pedido y lo cobrado libera la deuda',async()=>{
  const repo=casoPC4(),h={id_pedido:ID,hoy:VIE};
  await prepararPedido(repo,h); // 340 con el stock físico reservado
  const sol=await proponerCambioEntrega(repo,h);
  await decidirCambioEntrega(repo,{...h,id_solicitud:sol.id,decision:'APROBAR'});
  await responderClienteCambio(repo,{...h,id_solicitud:sol.id,aceptar:true});
  const g1=await despachar(repo,h);
  assert.equal(repo.inventario.salidas.reduce((t,l)=>t+l.cajas,0),340); // sale del inventario
  await confirmarRecepcion(repo,{...h,id_guia:g1.id,...POD});
  // Sin cantidades, el almacén recuerda lo ya despachado; la producción solo cuenta cuando Calidad la libera.
  const sinProduccion=await prepararPedido(repo,h);
  assert.equal(sinProduccion.faltante_total,20);
  await liberarProduccion(repo,h);
  const conProduccion=await prepararPedido(repo,h);
  assert.equal(conProduccion.completo,true);
  const g2=await despachar(repo,h);
  assert.deepEqual(g2.lineas,[{id_producto:'PRD-002',cajas:20}]);
  assert.equal(repo.inventario.salidas.reduce((t,l)=>t+l.cajas,0),360);
  await confirmarRecepcion(repo,{...h,id_guia:g2.id,...POD});
  const f1=await facturar(repo,h);
  assert.equal(f1.factura.total,25629.6); // las dos entregas ya llegaron: una sola factura por todo lo pendiente
  const r=await registrarCobro(repo,{...h,id_cxc:f1.cuenta_por_cobrar.id,monto:25629.6});
  assert.equal(r.cuenta_por_cobrar.estado,'COBRADA');
  assert.equal(repo.inventario.deuda,-25629.6); // la deuda vigente del cliente baja lo cobrado (pedido a crédito)
  assert.equal(repo.pedidoActual.estado,'COBRADO');
});

test('Al detectar el faltante el agente propone solo (sin decidir) y la pantalla recibe el detalle por producto',async()=>{
  const repo=casoPC4(),h={id_pedido:ID,hoy:VIE};
  const prep=await prepararPedido(repo,{...h,auto_proponer:true});
  assert.equal(prep.solicitud.estado,'PENDIENTE_JEFATURA');assert.equal(prep.solicitud.aceptada_cliente,false);
  const s=await seguimiento(repo,ID);
  assert.equal(s.promesa_vigente.version,1); // proponer no cambia la promesa
  assert.deepEqual(s.lineas.find(l=>l.id_producto==='PRD-002'),{id_producto:'PRD-002',pedido:60,precio_unitario:58,descuento_pct:0,preparado:40,despachado:0,entregado:0,facturado:0});
  assert.equal(s.produccion[0].fecha_disponibilidad,MAR);
  const otra=await prepararPedido(repo,{...h,auto_proponer:true}); // repetir no crea otra solicitud
  assert.equal(otra.solicitud,null);assert.equal(repo.tablas.solicitudes_cambio_entrega.length,1);
});

// ---- Calidad: la producción solo cuenta cuando está liberada y disponible (observación de la revisión del PR) ----
test('Producción sin liberar por Calidad: no se puede preparar, ni dictándola, ni despachar',async()=>{
  const repo=casoPC4(),h={id_pedido:ID,hoy:VIE};
  await prepararPedido(repo,h);
  // El almacén dicta 360, pero 20 son producción pendiente de liberación: se rechaza y se explica por qué.
  await assert.rejects(()=>prepararPedido(repo,{...h,lineas:[{id_producto:'PRD-001',cajas:180},{id_producto:'PRD-002',cajas:60},{id_producto:'PRD-003',cajas:120}]}),
    /solo hay 40 disponibles.*20 cajas de producción pendientes de liberación de Calidad/);
  assert.equal((await seguimiento(repo,ID)).cifras.preparado,340);
  assert.equal(repo.tablas.liberaciones_calidad.length,0);
});

test('Calidad libera la producción solo desde su fecha de disponibilidad y queda en bitácora',async()=>{
  const repo=casoPC4(),h={id_pedido:ID,hoy:VIE};
  await prepararPedido(repo,h);
  await assert.rejects(()=>liberarProduccion(repo,{...h,fecha:LUN}),/estará disponible el 2026-12-15; Calidad no puede liberarla antes/);
  assert.equal((await repo.produccionAsignada())[0].estado,'CONDICIONAL');
  const r=await liberarProduccion(repo,h); // por defecto, el día en que queda disponible
  assert.equal(r.fecha,MAR);assert.equal(r.liberadas[0].cajas,20);assert.equal(r.liberadas[0].responsable,'Calidad (demo)');
  assert.equal((await repo.produccionAsignada())[0].estado,'LIBERADA');
  await assert.rejects(()=>liberarProduccion(repo,h),/No hay producción pendiente de liberación/);
  const s=await seguimiento(repo,ID);
  assert.ok(s.bitacora.some(b=>b.rol==='Calidad'&&b.accion.includes('Liberó 20 cajas de producción')));
  assert.equal(s.produccion[0].estado,'LIBERADA');
  const prep=await prepararPedido(repo,h); // ahora sí cuenta: 340 de stock + 20 liberadas
  assert.equal(prep.completo,true);
});

test('La producción liberada no sale antes de su fecha de disponibilidad',async()=>{
  const repo=casoPC4(),h={id_pedido:ID,hoy:VIE};
  await prepararPedido(repo,h);await liberarProduccion(repo,h);await prepararPedido(repo,h);
  // Con la promesa original (todo el lunes) el despacho cae el lunes, un día antes de que la producción esté disponible.
  await assert.rejects(()=>despachar(repo,h),/antes del 2026-12-15, fecha en que queda disponible/);
  const g=await despachar(repo,{...h,fecha:MAR});
  assert.equal(g.lineas.reduce((t,l)=>t+l.cajas,0),360);
  assert.equal(repo.inventario.salidas.reduce((t,l)=>t+l.cajas,0),360);
});

test('Despachar producción sin liberación se rechaza aunque esté preparada la cantidad',async()=>{
  const repo=casoPC4(),h={id_pedido:ID,hoy:VIE};
  await prepararPedido(repo,h);
  await assert.rejects(()=>despachar(repo,{...h,lineas:[{id_producto:'PRD-002',cajas:60}]}),/solo hay 40 preparadas/); // R2 primero
});

// ---- Stock: un lote bloqueado o vencido no cuenta (observación de la revisión del PR) ----
const lotes=(eva)=>[{id_producto:'PRD-001',cajas:180},{id_producto:'PRD-002',cajas:40,...eva},{id_producto:'PRD-003',cajas:120}];

test('Un lote bloqueado por Calidad no cuenta para preparar, ni siquiera dictándolo',async()=>{
  const repo=casoPC4(lotes({calidad:'BLOQUEADO'})),h={id_pedido:ID,hoy:VIE};
  const prep=await prepararPedido(repo,h); // por defecto: solo lo que está liberado
  assert.equal(prep.faltante_total,60);assert.equal((await seguimiento(repo,ID)).lineas.find(l=>l.id_producto==='PRD-002').preparado,0);
  await assert.rejects(()=>prepararPedido(repo,{...h,lineas:[{id_producto:'PRD-001',cajas:180},{id_producto:'PRD-002',cajas:40},{id_producto:'PRD-003',cajas:120}]}),/solo hay 0 disponibles/);
});

test('Un lote que vence antes de la fecha del despacho no se descuenta ni se despacha',async()=>{
  const repo=casoPC4(lotes({vence:LUN})),h={id_pedido:ID,hoy:VIE}; // vence el lunes: el lunes ya no es vigente
  const prep=await prepararPedido(repo,h);
  assert.equal(prep.completo,false);assert.equal(prep.faltante_total,20); // el viernes todavía está vigente: se prepara
  await assert.rejects(()=>despachar(repo,{...h,fecha:LUN}),/PRD-002/); // el día del despacho ya no cuenta
  assert.equal(repo.inventario.salidas.length,0); // nada salió del inventario
});

test('Un lote que se bloquea DESPUÉS de preparar tampoco se despacha (mismo criterio al descontar)',async()=>{
  const repo=casoPC4(),h={id_pedido:ID,hoy:VIE};
  await prepararPedido(repo,h);
  assert.equal((await seguimiento(repo,ID)).cifras.preparado,340); // preparado con el lote aún liberado
  repo.lotes.find(x=>x.id_producto==='PRD-002').calidad='BLOQUEADO'; // Calidad bloquea el lote de evaporada ya reservado
  await assert.rejects(()=>despachar(repo,h),/PRD-002/);
  assert.equal(repo.inventario.salidas.length,0); // no salió nada del inventario
  await assert.rejects(()=>repo.descontarStock(ID,[{id_producto:'PRD-002',cajas:40}],LUN),/Inventario insuficiente de PRD-002: faltan 40/);
});

test('El descuento de inventario nunca ignora un faltante ni consume producción sin liberar',async()=>{
  const repo=casoPC4(lotes({calidad:'BLOQUEADO'}));
  // 40 de evaporada solo existen en un lote bloqueado y 20 en producción SIN liberar: no hay de dónde descontar.
  await assert.rejects(()=>repo.descontarStock(ID,[{id_producto:'PRD-002',cajas:40}],VIE),/Inventario insuficiente de PRD-002: faltan 40/);
  await assert.rejects(()=>repo.descontarStock(ID,[{id_producto:'PRD-002',cajas:20}],VIE),/Inventario insuficiente/);
  await repo.liberarProduccion(ID,['ASIG-PRD-002']); // ya liberada por Calidad: ahora sí
  await repo.descontarStock(ID,[{id_producto:'PRD-002',cajas:20}],VIE);
  assert.equal(repo.inventario.salidas.reduce((t,l)=>t+l.cajas,0),20);
});

// ---- Fechas: nada se registra en el pasado de la simulación (error reportado en la prueba del PR) ----
const dice=texto=>e=>e.message.includes(texto);

test('No se acepta un despacho con fecha anterior a hoy, y los pasos siguientes no retroceden en el tiempo',async()=>{
  const repo=casoPC4(),h={id_pedido:ID,hoy:VIE}; // hoy en la simulación: 11/12/2026
  await prepararPedido(repo,h);
  await assert.rejects(()=>despachar(repo,{...h,fecha:'2026-11-27'}),dice('La fecha de despacho (27/11/2026) ya pasó: hoy, en la simulación, es 11/12/2026'));
  assert.equal(repo.tablas.guias_remision.length,0); // no quedó ninguna guía ni se tocó el inventario
  assert.equal(repo.inventario.salidas.length,0);
  const g=await despachar(repo,{...h,fecha:LUN});
  await assert.rejects(()=>confirmarRecepcion(repo,{...h,id_guia:g.id,fecha:VIE,...POD}),dice('La fecha de recepción (11/12/2026) no puede ser anterior a la fecha de despacho de la guía (14/12/2026)'));
  await confirmarRecepcion(repo,{...h,id_guia:g.id,fecha:LUN,...POD});
  await assert.rejects(()=>facturar(repo,{...h,fecha:VIE}),dice('La fecha de factura (11/12/2026) no puede ser anterior a la última entrega recibida (14/12/2026)'));
  const f=await facturar(repo,{...h,fecha:LUN});
  await assert.rejects(()=>registrarCobro(repo,{...h,id_cxc:f.cuenta_por_cobrar.id,monto:100,fecha:VIE}),dice('La fecha de cobro (11/12/2026) no puede ser anterior a la factura (14/12/2026)'));
  const c=await registrarCobro(repo,{...h,id_cxc:f.cuenta_por_cobrar.id,monto:100}); // sin fecha: el día de la factura (posterior a hoy)
  assert.equal(repo.tablas.cobros[0].fecha,LUN);
  assert.equal(c.cuenta_por_cobrar.saldo,Math.round((f.cuenta_por_cobrar.monto-100)*100)/100);
});

test('Una segunda guía no puede ser anterior a la primera',async()=>{
  const repo=casoPC4(),h={id_pedido:ID,hoy:VIE};
  await prepararPedido(repo,h);
  await despachar(repo,{...h,fecha:MAR}); // 340 el martes
  await liberarProduccion(repo,h);await prepararPedido(repo,h);
  await assert.rejects(()=>despachar(repo,{...h,fecha:LUN}),dice('La fecha de despacho (14/12/2026) no puede ser anterior a la guía anterior (15/12/2026)'));
});

test('Un despacho atrasado sale hoy (no en el pasado) y el OTIF lo mide como tardío; Calidad tampoco libera en el pasado',async()=>{
  const repo=casoPC4(),h={id_pedido:ID,hoy:'2026-12-16'}; // la promesa era para el 14/12 y ya pasó
  await prepararPedido(repo,h);
  const g=await despachar(repo,h);
  assert.equal(g.fecha,'2026-12-16'); // no se inventa un despacho el 14/12
  await confirmarRecepcion(repo,{...h,id_guia:g.id,...POD});
  const s=await seguimiento(repo,ID,h);
  assert.equal(s.hoy,'2026-12-16');assert.equal(s.otif.original.estado,'INCUMPLIDO');
  await assert.rejects(()=>liberarProduccion(repo,{...h,fecha:'2026-12-15'}),dice('La fecha de liberación (15/12/2026) ya pasó'));
  assert.equal((await liberarProduccion(repo,h)).fecha,'2026-12-16'); // la orden ya estaba disponible: se libera hoy
});

// ---- Transporte (TMS simulado): vehículo, ruta, ventana y constancia de entrega (diseño del grupo) ----
test('Transporte acepta la carga: elige el vehículo según peso y volumen, y fija ruta y ventana en la guía',async()=>{
  const repo=casoPC4(),h={id_pedido:ID,hoy:VIE};
  await prepararPedido(repo,h);
  let s=await seguimiento(repo,ID);
  // 340 cajas × 12 kg = 4,080 kg y 13.6 m³: no cabe en el camión de 3 t, sí en el de 8 t
  assert.deepEqual([s.carga_pendiente.cajas,s.carga_pendiente.peso_kg,s.carga_pendiente.volumen_m3,s.carga_pendiente.vehiculo_sugerido],[340,4080,13.6,'VEH-02']);
  assert.equal(s.flota.length,3);assert.equal(s.ventanas[0],'08:00–12:00');
  await assert.rejects(()=>despachar(repo,{...h,vehiculo:'VEH-01'}),dice('La carga (4080 kg) excede la capacidad del Camión pequeño (3 t) (3000 kg). Elige un vehículo mayor.'));
  await assert.rejects(()=>despachar(repo,{...h,vehiculo:'VEH-99'}),/Vehículo no encontrado/);
  await assert.rejects(()=>despachar(repo,{...h,ventana:'23:00–24:00'}),/Ventana horaria inválida/);
  assert.equal(repo.tablas.guias_remision.length,0); // nada se registró con los rechazos
  const g=await despachar(repo,h); // sin elegir: usa el vehículo sugerido
  assert.equal(g.transporte.vehiculo,'VEH-02');assert.equal(g.transporte.peso_kg,4080);assert.equal(g.transporte.ventana,'08:00–12:00');
  assert.equal(g.transporte.ruta.origen,'Almacén Gloria');assert.ok(g.transporte.ruta.distancia_km>0);
  s=await seguimiento(repo,ID);
  assert.equal(s.carga_pendiente,null); // ya no queda carga lista
  assert.equal(s.pasos.find(p=>p.clave==='despacho').responsable,'Agente de Transporte');
  const accion=s.bitacora.find(b=>b.accion.startsWith('Aceptó la carga y despachó'));
  assert.equal(accion.rol,'Transporte');assert.ok(accion.accion.includes('Camión mediano (8 t)'));
});

test('La entrega exige constancia (POD): quién recibe y la hora real; queda en la guía y en la bitácora',async()=>{
  const repo=casoPC4(),h={id_pedido:ID,hoy:VIE};
  await prepararPedido(repo,h);const g=await despachar(repo,h);
  await assert.rejects(()=>confirmarRecepcion(repo,{...h,id_guia:g.id}),/Indica quién recibe la entrega/);
  await assert.rejects(()=>confirmarRecepcion(repo,{...h,id_guia:g.id,recibido_por:'Jorge Quispe'}),/hora real de la entrega con el formato HH:MM/);
  await assert.rejects(()=>confirmarRecepcion(repo,{...h,id_guia:g.id,recibido_por:'Jorge Quispe',hora:'25:99'}),/formato HH:MM/);
  await assert.rejects(()=>confirmarRecepcion(repo,{...h,id_guia:g.id,recibido_por:'  ',hora:'10:30'}),/Indica quién recibe/);
  assert.equal(repo.tablas.recepciones.length,0);
  const rec=await confirmarRecepcion(repo,{...h,id_guia:g.id,recibido_por:'Jorge Quispe',hora:'10:30'});
  assert.deepEqual(rec.constancia,{recibido_por:'Jorge Quispe',hora:'10:30'});
  const s=await seguimiento(repo,ID);
  assert.ok(s.bitacora.some(b=>b.accion.includes('recibió Jorge Quispe a las 10:30')));
});

test('El picking muestra de qué lotes sale cada caja (el almacén termina en listo para despacho)',async()=>{
  const repo=casoPC4([{id_producto:'PRD-001',cajas:180,id_lote:'LOT-UHT-01',almacen:'Almacén Ate'},{id_producto:'PRD-002',cajas:40,id_lote:'LOT-EVA-01'},{id_producto:'PRD-003',cajas:120,id_lote:'LOT-FRE-01'}]);
  const h={id_pedido:ID,hoy:VIE};
  await prepararPedido(repo,h);
  const s=await seguimiento(repo,ID);
  assert.deepEqual(s.lotes.map(l=>[l.id_lote,l.id_producto,l.cajas]),[['LOT-UHT-01','PRD-001',180],['LOT-EVA-01','PRD-002',40],['LOT-FRE-01','PRD-003',120]]);
  assert.equal(s.lotes[0].almacen,'Almacén Ate');assert.equal(s.lotes[0].calidad,'LIBERADO');
  assert.equal(s.cifras.despachado,0); // preparar NO despacha: eso lo hace Transporte
  assert.equal(s.carga_pendiente.cajas,340);
});
