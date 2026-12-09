import test from 'node:test';
import assert from 'node:assert/strict';
import {crearRepo,lote,UBICACIONES} from './repo_almacen.mjs';
import {generarOrden,recibirProduccion,decidirCalidad,ubicarLote,confirmarPreparacion,decidirFaltante,responderFaltante,seguimientoAlmacen,situacion,repartirEnTareas,cargaPendiente,proponerUbicacion,alertasAlmacen,panelInventario} from '../lib/almacen.js';

const HOY='2026-12-10';
// Caso didáctico de S11: 100 cajas pedidas; el WMS prepara 90 y reporta la brecha de 10.
function caso100({reservado=100,produccion=false}={}){
  const lotes=[lote('LOT-A','PRD-001',120)];
  const {repo,pedido}=crearRepo({lineas:[{id_producto:'PRD-001',cajas:100}],entregas:[{id_producto:'PRD-001',cajas:100,fecha:'2026-12-11',origen:'STOCK'}],lotes,ubicaciones:UBICACIONES,
    asignaciones:produccion?[{id_pedido:'x',id_plan:'PL-1',id_producto:'PRD-001',tipo:'UHT',cajas:100-reservado,estado:'CONDICIONAL',fecha_disponibilidad:'2026-12-15'}]:[]});
  repo.reservar('LOT-A',reservado);
  return {repo,id:pedido.id_pedido};
}
const todo=(orden,motivo)=>orden.lineas.map(l=>({id_producto:l.id_producto,cajas:l.a_preparar,motivo}));
const sumar=xs=>xs.reduce((t,x)=>t+x,0);

test('La orden de preparación sale de las reservas del pedido y es idempotente',async()=>{
  const {repo,id}=caso100();
  const r=await generarOrden(repo,{id_pedido:id,fecha:HOY});
  assert.equal(r.orden.estado,'PENDIENTE_PREPARAR');assert.equal(r.orden.version,1);
  assert.deepEqual(r.orden.tareas.map(t=>[t.id_lote,t.id_ubicacion,t.cajas]),[['LOT-A','A-01',100]]);
  assert.equal(repo.estado(),'EN_PREPARACION');
  const otra=await generarOrden(repo,{id_pedido:id,fecha:HOY});
  assert.equal(otra.ya_existia,true);assert.equal(repo.T.ordenes_preparacion.length,1);
  const ev=repo.T.eventos_wms[0];
  assert.deepEqual([ev.tipo,ev.origen,ev.destino,ev.id_pedido],['SOLICITAR_PREPARACION','ERP','WMS',id]); // el ID de pedido correlaciona los eventos
});

test('Preparación completa: autoriza la carga y el pedido queda PREPARADO',async()=>{
  const {repo,id}=caso100();
  const {orden}=await generarOrden(repo,{id_pedido:id,fecha:HOY});
  const r=await confirmarPreparacion(repo,{id_orden:orden.id,lineas:todo(orden),fecha:HOY});
  assert.equal(r.faltante,null);assert.equal(r.carga.estado,'LISTA_PARA_DESPACHO');
  assert.deepEqual(r.carga.lineas[0].lotes,[{id_lote:'LOT-A',id_ubicacion:'A-01',cajas:100}]);
  assert.equal(repo.estado(),'PREPARADO');
  await assert.rejects(()=>confirmarPreparacion(repo,{id_orden:orden.id,lineas:todo(orden),fecha:HOY}),/ya fue confirmada/);
  await assert.rejects(()=>generarOrden(repo,{id_pedido:id,fecha:HOY}),/ya fue preparado/);
});

test('Faltante: el agente recomienda y escala; decide Jefatura y acepta el cliente (S11: ¿parcial o nueva fecha?)',async()=>{
  const {repo,id}=caso100();
  const {orden}=await generarOrden(repo,{id_pedido:id,fecha:HOY});
  const r=await confirmarPreparacion(repo,{id_orden:orden.id,lineas:[{id_producto:'PRD-001',cajas:90,motivo:'DANADA'}],fecha:HOY});
  assert.equal(r.carga,null);assert.equal(r.faltante.estado,'ABIERTO');assert.equal(r.faltante.recomendacion,'DESPACHO_PARCIAL');
  assert.equal(r.faltante.responsable,'Jefatura Comercial');assert.equal(r.faltante.lineas[0].faltante,10);
  assert.ok(repo.T.eventos_wms.some(e=>e.tipo==='ALERTA_FALTANTE'&&e.estado==='ESCALADA'));
  assert.equal(repo.T.cargas_autorizadas.length,0); // sin decisión humana nada viaja a Transporte
  await assert.rejects(()=>responderFaltante(repo,{id_faltante:r.faltante.id,aceptar:true,fecha:HOY}),/solo responde después/);
  await assert.rejects(()=>decidirFaltante(repo,{id_faltante:r.faltante.id,decision:'APROBAR',opcion:'OTRA',fecha:HOY}),/despacho parcial o nueva fecha/);
  await decidirFaltante(repo,{id_faltante:r.faltante.id,decision:'APROBAR',opcion:'PARCIAL',fecha:HOY});
  assert.equal(repo.T.cargas_autorizadas.length,0); // falta el cliente
  const fin=await responderFaltante(repo,{id_faltante:r.faltante.id,aceptar:true,fecha:HOY});
  assert.equal(fin.faltante.estado,'RESUELTO');assert.equal(sumar(fin.carga.lineas.map(l=>l.cajas)),90);
  assert.equal(repo.estado(),'PREPARADO_PARCIAL'); // 90 autorizadas y saldo de 10: un hito por estado, el pedido no se reduce
  // Segundo ciclo: las 10 cajas pendientes generan una orden v2 y una segunda carga.
  const o2=await generarOrden(repo,{id_pedido:id,fecha:HOY});
  assert.equal(o2.orden.version,2);assert.equal(o2.orden.tareas[0].cajas,10);
  const c2=await confirmarPreparacion(repo,{id_orden:o2.orden.id,lineas:todo(o2.orden),fecha:HOY});
  assert.equal(sumar(c2.carga.lineas.map(l=>l.cajas)),10);assert.equal(repo.estado(),'PREPARADO');
});

test('Nueva fecha o rechazo: no se autoriza carga y queda en gestión manual',async()=>{
  const {repo,id}=caso100();
  const {orden}=await generarOrden(repo,{id_pedido:id,fecha:HOY});
  const r=await confirmarPreparacion(repo,{id_orden:orden.id,lineas:[{id_producto:'PRD-001',cajas:0,motivo:'LOTE_RETENIDO'}],fecha:HOY});
  assert.equal(r.faltante.recomendacion,'NUEVA_FECHA'); // nada preparado: no hay despacho parcial posible
  await assert.rejects(()=>decidirFaltante(repo,{id_faltante:r.faltante.id,decision:'APROBAR',opcion:'PARCIAL',fecha:HOY}),/No hay cajas preparadas/);
  await assert.rejects(()=>decidirFaltante(repo,{id_faltante:r.faltante.id,decision:'APROBAR',opcion:'NUEVA_FECHA',nueva_fecha:HOY,fecha:HOY}),/posterior a hoy/);
  await assert.rejects(()=>decidirFaltante(repo,{id_faltante:r.faltante.id,decision:'RECHAZAR',fecha:HOY}),/motivo del rechazo/);
  await decidirFaltante(repo,{id_faltante:r.faltante.id,decision:'APROBAR',opcion:'NUEVA_FECHA',nueva_fecha:'2026-12-20',fecha:HOY});
  const fin=await responderFaltante(repo,{id_faltante:r.faltante.id,aceptar:false,fecha:HOY});
  assert.equal(fin.faltante.estado,'RECHAZADO_CLIENTE');assert.equal(repo.T.cargas_autorizadas.length,0);
  const s=await seguimientoAlmacen(repo,id,{fecha:HOY});
  assert.equal(s.tiene_carga,false);assert.ok(s.eventos.some(e=>e.tipo==='RESPUESTA_CLIENTE'));
});

test('El operario confirma por tarea de picking (lote y ubicación) y el agente valida cada una',async()=>{
  const {repo,id}=caso100();
  const {orden}=await generarOrden(repo,{id_pedido:id,fecha:HOY});
  const t=orden.tareas[0];
  const conf=lotes=>confirmarPreparacion(repo,{id_orden:orden.id,lineas:[{id_producto:'PRD-001',lotes,motivo:'DANADA'}],fecha:HOY});
  await assert.rejects(()=>conf([]),/Falta confirmar la tarea/);
  await assert.rejects(()=>conf([{id_lote:t.id_lote,id_ubicacion:'Z-99',cajas:t.cajas}]),/Falta confirmar la tarea/);
  await assert.rejects(()=>conf([{id_lote:t.id_lote,id_ubicacion:t.id_ubicacion,cajas:t.cajas+1}]),/entre 0 y/);
  const r=await conf([{id_lote:t.id_lote,id_ubicacion:t.id_ubicacion,cajas:t.cajas-10}]);
  assert.equal(r.confirmacion.lineas[0].preparadas,90);assert.equal(r.faltante.lineas[0].faltante,10);
  assert.deepEqual(r.confirmacion.lineas[0].lotes,[{id_lote:t.id_lote,id_ubicacion:t.id_ubicacion,indicadas:t.cajas,preparadas:90}]);
});

test('Controles de la confirmación: cantidades, motivo y productos',async()=>{
  const {repo,id}=caso100();
  const {orden}=await generarOrden(repo,{id_pedido:id,fecha:HOY});
  const conf=lineas=>confirmarPreparacion(repo,{id_orden:orden.id,lineas,fecha:HOY});
  await assert.rejects(()=>conf([{id_producto:'PRD-001',cajas:101}]),/entero entre 0 y 100/);   // no se prepara más de lo indicado
  await assert.rejects(()=>conf([{id_producto:'PRD-001',cajas:-1}]),/entero entre 0 y 100/);
  await assert.rejects(()=>conf([{id_producto:'PRD-001',cajas:99.5}]),/entero/);
  await assert.rejects(()=>conf([{id_producto:'PRD-001',cajas:90}]),/motivo/);                   // menos de lo indicado exige motivo
  await assert.rejects(()=>conf([{id_producto:'PRD-001',cajas:90,motivo:'OTRO'}]),/Describe el motivo/);
  await assert.rejects(()=>conf([{id_producto:'PRD-001',cajas:90,motivo:'INVENTADO'}]),/motivo/);
  await assert.rejects(()=>conf([]),/Confirma la cantidad/);
  await assert.rejects(()=>conf([{id_producto:'PRD-999',cajas:1}]),/Falta confirmar/);
  assert.equal(repo.T.confirmaciones_preparacion.length,0); // ninguna validación fallida deja registros
});

test('Producción: se recibe con vencimiento, pasa por Calidad y se ubica antes de prepararse',async()=>{
  const {repo,id}=caso100({reservado:60,produccion:true});
  const {orden}=await generarOrden(repo,{id_pedido:id,fecha:HOY});
  assert.equal(orden.tareas[0].cajas,60); // solo lo que ya existe; las 40 dependen de producción
  const c=await confirmarPreparacion(repo,{id_orden:orden.id,lineas:todo(orden),fecha:HOY});
  assert.equal(c.faltante,null);assert.equal(repo.estado(),'PREPARADO_PARCIAL'); // 60 preparadas; las 40 restantes dependen de producción
  let s=await seguimientoAlmacen(repo,id,{fecha:HOY});
  assert.match(s.siguiente_paso,/Esperando producción/);
  await assert.rejects(()=>recibirProduccion(repo,{id_pedido:id,id_asignacion:1,fecha_vencimiento:'2027-06-01',fecha:HOY}),/aún no se puede recibir/);
  const hoy2='2026-12-16';
  await assert.rejects(()=>recibirProduccion(repo,{id_pedido:id,id_asignacion:1,fecha:hoy2}),/fecha de vencimiento/);          // ningún lote entra sin vencimiento
  await assert.rejects(()=>recibirProduccion(repo,{id_pedido:id,id_asignacion:1,fecha_vencimiento:'2026-12-01',fecha:hoy2}),/vencido/);
  const rc=await recibirProduccion(repo,{id_pedido:id,id_asignacion:1,fecha_vencimiento:'2027-06-01',fecha:hoy2});
  assert.equal(rc.lote,'LOT-PL-1-1');assert.equal(repo.lotes.find(l=>l.id_lote===rc.lote).calidad,'EN_INSPECCION');
  const dup=await recibirProduccion(repo,{id_pedido:id,id_asignacion:1,fecha_vencimiento:'2027-06-01',fecha:hoy2});
  assert.equal(dup.ya_procesado,true);assert.equal(repo.T.recepciones_wms.length,1);                                            // evento duplicado ignorado
  await assert.rejects(()=>generarOrden(repo,{id_pedido:id,fecha:hoy2}),/dependen de producción/);                              // en inspección no se prepara
  await decidirCalidad(repo,{id_lote:rc.lote,decision:'LIBERAR',fecha:hoy2});
  await assert.rejects(()=>generarOrden(repo,{id_pedido:id,fecha:hoy2}),/primero ubica/);                                       // liberado pero sin ubicar
  await ubicarLote(repo,{id_lote:rc.lote,id_ubicacion:'A-01',fecha:hoy2});
  const o2=await generarOrden(repo,{id_pedido:id,fecha:hoy2});
  assert.deepEqual(o2.orden.tareas.map(t=>[t.id_lote,t.cajas]),[[rc.lote,40]]);
  await confirmarPreparacion(repo,{id_orden:o2.orden.id,lineas:todo(o2.orden),fecha:hoy2});
  assert.equal(repo.estado(),'PREPARADO');
  s=await seguimientoAlmacen(repo,id,{fecha:hoy2});
  assert.equal(sumar(s.cargas.map(c=>sumar(c.lineas.map(l=>l.cajas)))),100);
});

test('Calidad es humana: bloquear exige motivo, y un lote bloqueado no se ubica ni se prepara',async()=>{
  const {repo,id}=caso100({reservado:60,produccion:true});
  await recibirProduccion(repo,{id_pedido:id,id_asignacion:1,fecha_vencimiento:'2027-06-01',fecha:'2026-12-16'});
  await assert.rejects(()=>decidirCalidad(repo,{id_lote:'LOT-PL-1-1',decision:'BLOQUEAR',fecha:HOY}),/motivo del bloqueo/);
  await assert.rejects(()=>decidirCalidad(repo,{id_lote:'LOT-PL-1-1',decision:'TAL VEZ',fecha:HOY}),/inválida/);
  await decidirCalidad(repo,{id_lote:'LOT-PL-1-1',decision:'BLOQUEAR',comentario:'Pruebas fuera de rango',fecha:HOY});
  await assert.rejects(()=>decidirCalidad(repo,{id_lote:'LOT-PL-1-1',decision:'LIBERAR',fecha:HOY}),/ya tiene decisión/);
  await assert.rejects(()=>ubicarLote(repo,{id_lote:'LOT-PL-1-1',id_ubicacion:'A-01',fecha:HOY}),/bloqueado/);
});

test('Ubicar: almacén correcto, capacidad y repetición',async()=>{
  const lotes=[lote('LOT-A','PRD-001',90,{ubic:null}),lote('LOT-F','PRD-003',50,{almacen:'ALM-FRIO',ubic:null}),lote('LOT-B','PRD-001',80,{ubic:'A-02'})];
  const {repo}=crearRepo({lotes,ubicaciones:UBICACIONES,lineas:[],entregas:[]});
  await assert.rejects(()=>ubicarLote(repo,{id_lote:'LOT-A',id_ubicacion:'F-01',fecha:HOY}),/es de ALM-FRIO/);   // frío y seco no se mezclan
  await assert.rejects(()=>ubicarLote(repo,{id_lote:'LOT-A',id_ubicacion:'A-02',fecha:HOY}),/no tiene capacidad/); // 80 + 90 > 100
  await assert.rejects(()=>ubicarLote(repo,{id_lote:'LOT-A',id_ubicacion:'Z-99',fecha:HOY}),/no existe/);
  const ok=await ubicarLote(repo,{id_lote:'LOT-A',id_ubicacion:'A-01',fecha:HOY});
  assert.equal(ok.id_ubicacion,'A-01');
  assert.equal((await ubicarLote(repo,{id_lote:'LOT-A',id_ubicacion:'A-01',fecha:HOY})).ya_procesado,true);
});

test('Un lote vencido o retirado de Calidad no se prepara: gestión manual',async()=>{
  const lotes=[lote('LOT-V','PRD-001',100,{vence:'2026-12-09'})];
  const {repo,pedido}=crearRepo({lineas:[{id_producto:'PRD-001',cajas:100}],entregas:[],lotes,ubicaciones:UBICACIONES});
  repo.reservar('LOT-V',100);
  await assert.rejects(()=>generarOrden(repo,{id_pedido:pedido.id_pedido,fecha:HOY}),/gestión manual con Calidad y Ventas/);
});

test('Reglas puras: reparto en tareas por orden de vencimiento y carga pendiente',()=>{
  const tareas=[{id_lote:'L1',id_ubicacion:'A-01',cajas:30},{id_lote:'L2',id_ubicacion:'A-02',cajas:70}];
  assert.deepEqual(repartirEnTareas(tareas,45).map(t=>t.preparadas),[30,15]);
  assert.deepEqual(repartirEnTareas(tareas,0).map(t=>t.preparadas),[0,0]);
  const conf=[{lineas:[{id_producto:'P',lotes:[{id_lote:'L1',id_ubicacion:'A-01',preparadas:30},{id_lote:'L2',id_ubicacion:'A-02',preparadas:15}]}]}];
  const cargas=[{lineas:[{lotes:[{id_lote:'L1',cajas:30}]}]}];
  const pend=cargaPendiente(conf,cargas,new Map([['L1','P'],['L2','P']]));
  assert.deepEqual(pend,[{id_producto:'P',cajas:15,lotes:[{id_lote:'L2',id_ubicacion:'A-02',cajas:15}]}]);
});

test('La bitácora conserva identificador, origen, destino, versión, estado y correlación en cada paso',async()=>{
  const {repo,id}=caso100();
  const {orden}=await generarOrden(repo,{id_pedido:id,fecha:HOY});
  await confirmarPreparacion(repo,{id_orden:orden.id,lineas:todo(orden),fecha:HOY});
  const ev=repo.T.eventos_wms;
  assert.deepEqual(ev.map(e=>e.tipo),['SOLICITAR_PREPARACION','CONFIRMAR_PREPARACION','AUTORIZAR_CARGA']);
  assert.deepEqual(ev.map(e=>`${e.origen}>${e.destino}`),['ERP>WMS','WMS>ERP','WMS>TMS']);
  for(const e of ev){assert.equal(e.id_pedido,id);assert.ok(e.estado&&e.resultado&&e.fecha_sim&&e.version>=1&&e.clave);}
  // La confirmación informa al ERP la cantidad efectivamente preparada (S11).
  assert.equal(ev[1].detalle.lineas[0].preparadas,100);
});

test('Putaway: el agente PROPONE la ubicación (mismo almacén, con capacidad, agrupa producto); la persona confirma',()=>{
  const inv={ubicaciones:[{id_ubicacion:'A-01',almacen:'ALM-ATE',capacidad_cajas:100},{id_ubicacion:'A-02',almacen:'ALM-ATE',capacidad_cajas:100},{id_ubicacion:'F-01',almacen:'ALM-FRIO',capacidad_cajas:100}],
    lotes:[{id_lote:'X',id_producto:'P1',almacen:'ALM-ATE',cajas:80,id_ubicacion:'A-01'},{id_lote:'Y',id_producto:'P2',almacen:'ALM-ATE',cajas:10,id_ubicacion:'A-02'}]};
  const nuevo=(cajas,id_producto='P1',almacen='ALM-ATE')=>({id_lote:'N',id_producto,almacen,cajas});
  assert.equal(proponerUbicacion(nuevo(15),inv).id_ubicacion,'A-01');                 // agrupa con su producto y cabe
  assert.equal(proponerUbicacion(nuevo(30),inv).id_ubicacion,'A-02');                 // en A-01 no cabe: pasa a otra con capacidad
  assert.equal(proponerUbicacion(nuevo(95),inv),null);                                // no hay espacio: se alerta, no se inventa
  assert.equal(proponerUbicacion(nuevo(20,'P1','ALM-FRIO'),inv).id_ubicacion,'F-01'); // respeta el tipo de almacén
});

test('El panel de inventario trae la sugerencia solo para lotes sin ubicar',async()=>{
  const {repo}=caso100();
  const p=await panelInventario(repo);
  assert.equal(p.lotes.every(l=>l.propuesta===null||!l.id_ubicacion),true);
});

test('Alertas proactivas: lote por vencer, riesgo de faltante y calidad pendiente (con responsable, plazo y prioridad)',async()=>{
  const lotes=[lote('LOT-A','PRD-001',120,{vence:'2026-12-14'})];
  const {repo,pedido}=crearRepo({lineas:[{id_producto:'PRD-001',cajas:100}],entregas:[{id_producto:'PRD-001',cajas:100,fecha:'2026-12-11',origen:'STOCK'}],lotes,ubicaciones:UBICACIONES,asignaciones:[]});
  repo.reservar('LOT-A',70);
  const s=await seguimientoAlmacen(repo,pedido.id_pedido,{fecha:HOY});
  const tipos=s.alertas.map(a=>a.tipo);
  assert.ok(tipos.includes('LOTE_POR_VENCER'));assert.ok(tipos.includes('RIESGO_FALTANTE'));
  const vence=s.alertas.find(a=>a.tipo==='LOTE_POR_VENCER');
  assert.equal(vence.prioridad,'ALTA');assert.equal(vence.evidencia.dias,4);assert.ok(vence.responsable&&vence.plazo);
  const riesgo=s.alertas.find(a=>a.tipo==='RIESGO_FALTANTE');
  assert.equal(riesgo.evidencia.por_preparar,70);assert.equal(riesgo.prioridad,'ALTA'); // entrega prometida mañana
  assert.equal(s.alertas[0].prioridad,'ALTA'); // las más urgentes primero
  assert.equal(repo.T.eventos_wms.length,0);   // avisar no cambia nada
});

test('Sin riesgo no hay ruido: pedido completo con lote vigente no genera alertas',async()=>{
  const {repo,id}=caso100();
  const s=await seguimientoAlmacen(repo,id,{fecha:HOY});
  assert.deepEqual(s.alertas,[]);
});

test('Recepción con diferencia: el lote entra con lo contado y el agente escala a Control de existencias',async()=>{
  const {repo,id}=caso100({reservado:60,produccion:true});
  const hoy2='2026-12-16';
  const rc=await recibirProduccion(repo,{id_pedido:id,id_asignacion:1,fecha_vencimiento:'2027-06-01',cajas_recibidas:35,fecha:hoy2});
  assert.equal(rc.diferencia,-5);
  assert.equal(repo.lotes.find(l=>l.id_lote===rc.lote).cajas,35);                    // lo realmente contado
  const al=repo.T.eventos_wms.find(e=>e.tipo==='ALERTA_RECEPCION');
  assert.equal(al.destino,'CONTROL_EXISTENCIAS');assert.equal(al.detalle.responsable,'Control de existencias');
  assert.deepEqual([al.detalle.evidencia.esperadas,al.detalle.evidencia.recibidas],[40,35]);
  assert.match(al.resultado,/no ajusta inventario/);
  const dup=await recibirProduccion(repo,{id_pedido:id,id_asignacion:1,fecha_vencimiento:'2027-06-01',cajas_recibidas:35,fecha:hoy2});
  assert.equal(dup.ya_procesado,true);assert.equal(repo.T.eventos_wms.filter(e=>e.tipo==='ALERTA_RECEPCION').length,1);
});

test('Recepción sin diferencia no genera alerta; sobrante queda como stock libre del lote',async()=>{
  const a=caso100({reservado:60,produccion:true});
  const r=await recibirProduccion(a.repo,{id_pedido:a.id,id_asignacion:1,fecha_vencimiento:'2027-06-01',fecha:'2026-12-16'});
  assert.equal(r.diferencia,0);assert.equal(a.repo.T.eventos_wms.some(e=>e.tipo==='ALERTA_RECEPCION'),false);
  const b=caso100({reservado:60,produccion:true});
  const r2=await recibirProduccion(b.repo,{id_pedido:b.id,id_asignacion:1,fecha_vencimiento:'2027-06-01',cajas_recibidas:43,fecha:'2026-12-16'});
  assert.equal(r2.diferencia,3);assert.equal(b.repo.lotes.find(l=>l.id_lote===r2.lote).cajas,43);
  assert.equal(b.repo.T.recepciones_wms[0].cajas,40); // a la reserva del pedido solo van las 40 planificadas
});

test('Estados: EN_PREPARACION no es PREPARADO_PARCIAL; el saldo se conserva y la orden v2 no borra el avance',async()=>{
  const {repo,id}=caso100({reservado:60,produccion:true});
  const {orden}=await generarOrden(repo,{id_pedido:id,fecha:HOY});
  assert.equal(repo.estado(),'EN_PREPARACION');                         // orden abierta, nada confirmado
  await confirmarPreparacion(repo,{id_orden:orden.id,lineas:todo(orden),fecha:HOY});
  assert.equal(repo.estado(),'PREPARADO_PARCIAL');
  const s=await seguimientoAlmacen(repo,id,{fecha:HOY});
  assert.deepEqual(s.saldo.map(x=>[x.id_producto,x.cajas,x.en_produccion]),[['PRD-001',40,40]]); // saldo = pedido − autorizado
  assert.equal(s.pedido.total_cajas,100);                               // el pedido no se reduce (S7, caso Andina)
  const hoy2='2026-12-16';
  const rc=await recibirProduccion(repo,{id_pedido:id,id_asignacion:1,fecha_vencimiento:'2027-06-01',fecha:hoy2});
  await decidirCalidad(repo,{id_lote:rc.lote,decision:'LIBERAR',fecha:hoy2});await ubicarLote(repo,{id_lote:rc.lote,id_ubicacion:'A-01',fecha:hoy2});
  const o2=await generarOrden(repo,{id_pedido:id,fecha:hoy2});
  assert.equal(repo.estado(),'PREPARADO_PARCIAL');                      // abrir otra orden conserva el avance
  await confirmarPreparacion(repo,{id_orden:o2.orden.id,lineas:todo(o2.orden),fecha:hoy2});
  assert.equal(repo.estado(),'PREPARADO');
});

test('Alerta por fecha: la producción que llega ANTES de la entrega no es riesgo; si llega DESPUÉS, sí',async()=>{
  const armar=(fechaEntrega2)=>{
    const {repo,pedido}=crearRepo({lineas:[{id_producto:'PRD-001',cajas:100}],
      entregas:[{id_producto:'PRD-001',cajas:50,fecha:'2026-12-11',origen:'STOCK'},{id_producto:'PRD-001',cajas:50,fecha:fechaEntrega2,origen:'PRODUCCION'}],
      lotes:[lote('LOT-A','PRD-001',120)],ubicaciones:UBICACIONES,
      asignaciones:[{id_pedido:'x',id_plan:'PL-1',id_producto:'PRD-001',tipo:'UHT',cajas:50,estado:'CONDICIONAL',fecha_disponibilidad:'2026-12-15'}]});
    repo.reservar('LOT-A',50);return {repo,id:pedido.id_pedido};
  };
  const ok=armar('2026-12-16');
  assert.deepEqual((await seguimientoAlmacen(ok.repo,ok.id,{fecha:HOY})).alertas.filter(a=>a.tipo==='RIESGO_FALTANTE'),[]); // lo planificado a tiempo no alerta
  const tarde=armar('2026-12-14');                                                                                           // producción disponible el 15, entrega el 14
  const al=(await seguimientoAlmacen(tarde.repo,tarde.id,{fecha:HOY})).alertas.find(a=>a.tipo==='RIESGO_FALTANTE');
  assert.equal(al.plazo,'2026-12-14');assert.equal(al.evidencia.requeridas_a_esa_fecha,100);assert.equal(al.evidencia.cubiertas,50);
  assert.match(al.mensaje,/llegan después/);assert.match(al.responsable,/Planeamiento/);
});
