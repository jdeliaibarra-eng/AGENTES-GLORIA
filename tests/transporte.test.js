import test from 'node:test';
import assert from 'node:assert/strict';
import {crearRepo,lote,UBICACIONES} from './repo_almacen.mjs';
import {generarOrden,confirmarPreparacion,seguimientoAlmacen} from '../lib/almacen.js';
import {recibirCarga,confirmarPlan,confirmarDespacho,registrarLlegada,registrarLectura,confirmarEntrega,solicitarReprogramacion,decidirReprogramacion,responderReprogramacion,seguimientoTransporte,proponerPlan,gruposDeCarga,fechaPrometidaDe,RANGO_TEMPERATURA} from '../lib/transporte.js';

const HOY='2026-12-11';
const sumar=xs=>xs.reduce((t,x)=>t+x,0);
// Pedido de 100 cajas listo para transporte: preparado y con la carga autorizada.
async function preparado({cajas=100,fresco=0}={}){
  const lotes=[lote('LOT-A','PRD-001',cajas+20)];
  const lineas=[{id_producto:'PRD-001',cajas}],entregas=[{id_producto:'PRD-001',cajas,fecha:'2026-12-11',origen:'STOCK'}];
  if(fresco){lotes.push(lote('LOT-F','PRD-002',fresco+10,{almacen:'ALM-FRIO',ubic:'F-01'}));lineas.push({id_producto:'PRD-002',cajas:fresco});entregas.push({id_producto:'PRD-002',cajas:fresco,fecha:'2026-12-11',origen:'STOCK'});}
  const {repo,pedido}=crearRepo({lineas,entregas,lotes,ubicaciones:UBICACIONES});
  repo.reservar('LOT-A',cajas);if(fresco)repo.reservar('LOT-F',fresco);
  const {orden}=await generarOrden(repo,{id_pedido:pedido.id_pedido,fecha:HOY});
  await confirmarPreparacion(repo,{id_orden:orden.id,lineas:orden.lineas.map(l=>({id_producto:l.id_producto,cajas:l.a_preparar})),fecha:HOY});
  return {repo,id:pedido.id_pedido};
}
async function planificado(o={}){
  const c=await preparado(o);
  const {viajes}=await recibirCarga(c.repo,{id_pedido:c.id,fecha:HOY});
  return {...c,viajes};
}

test('La carga autorizada genera un viaje por requisito y es idempotente',async()=>{
  const {repo,id}=await preparado({cajas:100,fresco:50});
  const r=await recibirCarga(repo,{id_pedido:id,fecha:HOY});
  assert.deepEqual(r.viajes.map(v=>[v.requisito,v.cajas,v.estado]),[['REFRIGERADO',50,'PENDIENTE_PLANIFICAR'],['SECO',100,'PENDIENTE_PLANIFICAR']]); // lo frío no viaja con lo seco
  const otra=await recibirCarga(repo,{id_pedido:id,fecha:HOY});
  assert.equal(otra.ya_existia,true);assert.equal(repo.T.ordenes_transporte.length,2);
  const ev=repo.T.eventos_tms.find(e=>e.tipo==='SOLICITAR_TRASLADO');
  assert.deepEqual([ev.origen,ev.destino,ev.id_pedido],['WMS','TMS',id]);
});

test('Sin carga autorizada no hay traslado que planificar',async()=>{
  const lotes=[lote('LOT-A','PRD-001',120)];
  const {repo,pedido}=crearRepo({lineas:[{id_producto:'PRD-001',cajas:100}],entregas:[{id_producto:'PRD-001',cajas:100,fecha:HOY,origen:'STOCK'}],lotes,ubicaciones:UBICACIONES});
  await assert.rejects(()=>recibirCarga(repo,{id_pedido:pedido.id_pedido,fecha:HOY}),/carga autorizada/);
});

test('El vehículo propuesto es el que mejor se ajusta, descarta no disponibles y los de poca capacidad',async()=>{
  const {repo,viajes}=await planificado({cajas:100});
  const plan=proponerPlan({viaje:viajes[0],flota:await repo.flota(),viajesActivos:[]});
  assert.equal(plan.vehiculo.id_vehiculo,'VEH-02');
  assert.ok(plan.descartados.some(d=>/VEH-05.*mantenimiento/.test(d)));
  const grande=proponerPlan({viaje:{...viajes[0],cajas:300},flota:await repo.flota(),viajesActivos:[]});
  assert.equal(grande.vehiculo.id_vehiculo,'VEH-01');
  assert.ok(grande.descartados.some(d=>/VEH-02.*capacidad/.test(d)));
});

test('Planificar valida tipo, estado, capacidad y ocupación del vehículo',async()=>{
  const {repo,viajes}=await planificado({cajas:100,fresco:50});
  const frio=viajes.find(v=>v.requisito==='REFRIGERADO'),seco=viajes.find(v=>v.requisito==='SECO');
  await assert.rejects(()=>confirmarPlan(repo,{id_orden:seco.id,id_vehiculo:'VEH-03',fecha:HOY}),/requiere seco/);
  await assert.rejects(()=>confirmarPlan(repo,{id_orden:frio.id,id_vehiculo:'VEH-01',fecha:HOY}),/requiere refrigerado/);
  await assert.rejects(()=>confirmarPlan(repo,{id_orden:seco.id,id_vehiculo:'VEH-05',fecha:HOY}),/mantenimiento/);
  await assert.rejects(()=>confirmarPlan(repo,{id_orden:seco.id,id_vehiculo:'NOEXISTE',fecha:HOY}),/no encontrado/);
  const ok=await confirmarPlan(repo,{id_orden:seco.id,id_vehiculo:'VEH-02',fecha:HOY});
  assert.equal(ok.viaje.estado,'PLANIFICADO');assert.equal(ok.viaje.ventana,'08:00-12:00');
  await assert.rejects(()=>confirmarPlan(repo,{id_orden:seco.id,id_vehiculo:'VEH-02',fecha:HOY}),/ya está planificado/);
});

test('Un vehículo no puede atender dos viajes a la vez ni cargar más de su capacidad',async()=>{
  const a=await planificado({cajas:100});
  await confirmarPlan(a.repo,{id_orden:a.viajes[0].id,id_vehiculo:'VEH-02',fecha:HOY});
  // un segundo viaje seco en el mismo repositorio
  const v2=await a.repo.insertar('ordenes_transporte',{...a.viajes[0],id:undefined,numero:'VIA-X',clave:'otra',estado:'PENDIENTE_PLANIFICAR',id_vehiculo:null});
  await assert.rejects(()=>confirmarPlan(a.repo,{id_orden:v2.id,id_vehiculo:'VEH-02',fecha:HOY}),/ya está asignado/);
  const b=await planificado({cajas:200});
  await assert.rejects(()=>confirmarPlan(b.repo,{id_orden:b.viajes[0].id,id_vehiculo:'VEH-02',fecha:HOY}),/carga 150/);
});

test('Despacho: exige plan, descuenta stock físico y reserva a la vez, y el pedido pasa a DESPACHADO',async()=>{
  const {repo,id,viajes}=await planificado({cajas:100});
  await assert.rejects(()=>confirmarDespacho(repo,{id_orden:viajes[0].id,fecha:HOY}),/Planifica primero/);
  await confirmarPlan(repo,{id_orden:viajes[0].id,id_vehiculo:'VEH-02',fecha:HOY});
  const antes=repo.lotes.find(l=>l.id_lote==='LOT-A').cajas;
  const r=await confirmarDespacho(repo,{id_orden:viajes[0].id,fecha:HOY});
  assert.equal(r.viaje.estado,'EN_RUTA');
  assert.equal(repo.lotes.find(l=>l.id_lote==='LOT-A').cajas,antes-100);
  assert.equal(sumar(repo.reservasRaw.map(x=>x.cajas)),0);
  assert.equal(repo.estado(),'DESPACHADO');
  const s=await seguimientoAlmacen(repo,id,{fecha:HOY});
  assert.equal(s.pedido.estado,'DESPACHADO');
  assert.equal(repo.T.cargas_autorizadas[0].estado,'DESPACHADA');
  await assert.rejects(()=>confirmarDespacho(repo,{id_orden:viajes[0].id,fecha:HOY}),/ya está en ruta/);
  assert.equal(repo.T.eventos_tms.filter(e=>e.tipo==='DESPACHO_CONFIRMADO').length,1);
});

test('Despacho no sale si el lote dejó de estar liberado o vigente',async()=>{
  const {repo,viajes}=await planificado({cajas:100});
  await confirmarPlan(repo,{id_orden:viajes[0].id,id_vehiculo:'VEH-02',fecha:HOY});
  repo.lotes.find(l=>l.id_lote==='LOT-A').calidad='BLOQUEADO';
  await assert.rejects(()=>confirmarDespacho(repo,{id_orden:viajes[0].id,fecha:HOY}),/no está liberado/);
  assert.equal(repo.T.ordenes_transporte[0].estado,'PLANIFICADO');
  assert.equal(repo.lotes.find(l=>l.id_lote==='LOT-A').cajas,120); // nada salió
});

test('Llegada y entrega completa y a tiempo: constancia, pedido ENTREGADO e indicador',async()=>{
  const {repo,id,viajes}=await planificado({cajas:100});
  const v=viajes[0];
  await confirmarPlan(repo,{id_orden:v.id,id_vehiculo:'VEH-02',fecha:HOY});
  await assert.rejects(()=>registrarLlegada(repo,{id_orden:v.id,hora:'09:00',fecha:HOY}),/en ruta/);
  await confirmarDespacho(repo,{id_orden:v.id,fecha:HOY});
  await assert.rejects(()=>confirmarEntrega(repo,{id_orden:v.id,receptor:'Ana',lineas:[{id_producto:'PRD-001',cajas:100}],hora:'09:30',fecha:HOY}),/llegada/);
  await assert.rejects(()=>registrarLlegada(repo,{id_orden:v.id,hora:'9:00',fecha:HOY}),/HH:MM/);
  await registrarLlegada(repo,{id_orden:v.id,hora:'09:10',fecha:HOY});
  await assert.rejects(()=>confirmarEntrega(repo,{id_orden:v.id,receptor:'  ',lineas:[{id_producto:'PRD-001',cajas:100}],hora:'09:30',fecha:HOY}),/receptor/);
  await assert.rejects(()=>confirmarEntrega(repo,{id_orden:v.id,receptor:'Ana',lineas:[{id_producto:'PRD-001',cajas:101}],hora:'09:30',fecha:HOY}),/entre 0 y 100/);
  const r=await confirmarEntrega(repo,{id_orden:v.id,receptor:'Ana Ruiz',lineas:[{id_producto:'PRD-001',cajas:100}],hora:'09:30',fecha:HOY});
  assert.equal(r.completa,true);assert.equal(r.constancia.cumple_promesa_vigente,true);
  assert.equal(repo.estado(),'ENTREGADO');
  assert.equal(repo.T.ordenes_transporte[0].estado,'ENTREGADO');
  assert.equal(repo.T.cargas_autorizadas[0].estado,'ENTREGADA');
  const s=await seguimientoTransporte(repo,id,{fecha:HOY});
  assert.deepEqual(s.indicador,{compromisos:1,cumplidos_promesa_vigente:1,cumplidos_pedido_original:1});
  assert.match(s.siguiente_paso,/entregado completo/i);
  await assert.rejects(()=>confirmarEntrega(repo,{id_orden:v.id,receptor:'Ana',lineas:[{id_producto:'PRD-001',cajas:100}],hora:'09:30',fecha:HOY}),/ya está entregado/);
  // la cadena de eventos comparte el ID de pedido
  assert.ok(repo.T.eventos_tms.every(e=>e.id_pedido===id));
  assert.deepEqual(repo.T.eventos_tms.map(e=>e.tipo),['SOLICITAR_TRASLADO','PLANIFICAR_TRASLADO','EMITIR_GUIA_REMISION','DESPACHO_CONFIRMADO','HITO_VIAJE','ENTREGA_CONFIRMADA']);
});

test('Entrega fuera de la promesa: no cumple el indicador, aunque esté completa',async()=>{
  const {repo,id,viajes}=await planificado({cajas:100});
  const v=viajes[0],tarde='2026-12-12';
  await confirmarPlan(repo,{id_orden:v.id,id_vehiculo:'VEH-02',fecha:HOY});
  await confirmarDespacho(repo,{id_orden:v.id,fecha:HOY});
  await registrarLlegada(repo,{id_orden:v.id,hora:'09:10',fecha:tarde});
  const r=await confirmarEntrega(repo,{id_orden:v.id,receptor:'Ana',lineas:[{id_producto:'PRD-001',cajas:100}],hora:'09:30',fecha:tarde});
  assert.equal(r.constancia.completa,true);assert.equal(r.constancia.a_tiempo,false);assert.equal(r.constancia.cumple_promesa_vigente,false);
  const s=await seguimientoTransporte(repo,id,{fecha:tarde});
  assert.equal(s.indicador.cumplidos_promesa_vigente,0);
});

test('Entrega con diferencia: exige observación, queda ENTREGADO_PARCIAL y alerta a Comercial',async()=>{
  const {repo,id,viajes}=await planificado({cajas:100});
  const v=viajes[0];
  await confirmarPlan(repo,{id_orden:v.id,id_vehiculo:'VEH-02',fecha:HOY});
  await confirmarDespacho(repo,{id_orden:v.id,fecha:HOY});
  await registrarLlegada(repo,{id_orden:v.id,hora:'09:10',fecha:HOY});
  await assert.rejects(()=>confirmarEntrega(repo,{id_orden:v.id,receptor:'Ana',lineas:[{id_producto:'PRD-001',cajas:95}],hora:'09:30',fecha:HOY}),/observación/);
  const r=await confirmarEntrega(repo,{id_orden:v.id,receptor:'Ana',lineas:[{id_producto:'PRD-001',cajas:95}],observacion:'5 cajas golpeadas',hora:'09:30',fecha:HOY});
  assert.equal(r.completa,false);assert.equal(r.constancia.cumple_promesa_vigente,false);
  assert.equal(repo.estado(),'ENTREGADO_PARCIAL');
  assert.equal(repo.T.ordenes_transporte[0].estado,'ENTREGADO_CON_DIFERENCIA');
  const s=await seguimientoTransporte(repo,id,{fecha:HOY});
  const a=s.alertas.find(x=>x.tipo==='DIFERENCIA_EN_ENTREGA');
  assert.ok(a);assert.equal(a.prioridad,'ALTA');assert.match(a.responsable,/Jefatura Comercial/);
});

test('Cadena de frío: lectura dentro y fuera de rango; fuera de rango alerta a Calidad sin decidir por ella',async()=>{
  const {repo,id,viajes}=await planificado({cajas:100,fresco:50});
  const frio=viajes.find(v=>v.requisito==='REFRIGERADO'),seco=viajes.find(v=>v.requisito==='SECO');
  await confirmarPlan(repo,{id_orden:frio.id,id_vehiculo:'VEH-04',fecha:HOY});
  await assert.rejects(()=>registrarLectura(repo,{id_orden:frio.id,temperatura:4,hora:'07:00',fecha:HOY}),/en ruta/);
  await confirmarDespacho(repo,{id_orden:frio.id,fecha:HOY});
  await assert.rejects(()=>registrarLectura(repo,{id_orden:seco.id,temperatura:4,hora:'07:00',fecha:HOY}),/refrigerados/);
  await assert.rejects(()=>registrarLectura(repo,{id_orden:frio.id,temperatura:'',hora:'07:00',fecha:HOY}),/temperatura/);
  await assert.rejects(()=>registrarLectura(repo,{id_orden:frio.id,temperatura:99,hora:'07:00',fecha:HOY}),/temperatura/);
  const a=await registrarLectura(repo,{id_orden:frio.id,temperatura:4,hora:'07:00',fecha:HOY});
  assert.equal(a.fuera_de_rango,false);
  let s=await seguimientoTransporte(repo,id,{fecha:HOY});
  assert.ok(!s.alertas.some(x=>x.tipo==='TEMPERATURA_FUERA_DE_RANGO'));
  const b=await registrarLectura(repo,{id_orden:frio.id,temperatura:RANGO_TEMPERATURA.max+3,hora:'07:30',fecha:HOY});
  assert.equal(b.fuera_de_rango,true);
  s=await seguimientoTransporte(repo,id,{fecha:HOY});
  const al=s.alertas.find(x=>x.tipo==='TEMPERATURA_FUERA_DE_RANGO');
  assert.ok(al);assert.match(al.responsable,/Calidad/);assert.equal(al.prioridad,'ALTA');
  assert.equal(repo.T.eventos_tms.filter(e=>e.tipo==='LECTURA_TEMPERATURA').at(-1).detalle.unidad,'°C'); // dato con unidad, momento y contexto
  assert.equal(repo.lotes.find(l=>l.id_lote==='LOT-F').calidad,'LIBERADO'); // el agente no bloquea el lote
});

test('Llegada fuera de la ventana genera alerta de retraso (informa, no cambia la promesa)',async()=>{
  const {repo,id,viajes}=await planificado({cajas:100});
  const v=viajes[0];
  await confirmarPlan(repo,{id_orden:v.id,id_vehiculo:'VEH-02',fecha:HOY});
  await confirmarDespacho(repo,{id_orden:v.id,fecha:HOY});
  await registrarLlegada(repo,{id_orden:v.id,hora:'13:15',fecha:HOY});
  const s=await seguimientoTransporte(repo,id,{fecha:HOY});
  const al=s.alertas.find(x=>x.tipo==='RETRASO_EN_ENTREGA');
  assert.ok(al);assert.equal(al.evidencia.retraso_min,75);
  assert.equal(s.pedido.estado,'DESPACHADO');
});

test('Sin vehículo con capacidad: alerta al jefe de transporte, sin prometer fecha',async()=>{
  const {repo,id}=await planificado({cajas:500});
  const s=await seguimientoTransporte(repo,id,{fecha:HOY});
  const al=s.alertas.find(x=>x.tipo==='SIN_VEHICULO');
  assert.ok(al);assert.match(al.responsable,/Jefe de transporte/);
  assert.equal(s.viajes[0].propuesta.vehiculo,null);
});

test('La carga se parte por almacén y la fecha prometida sigue a la entrega del pedido',async()=>{
  const {repo,id}=await preparado({cajas:100,fresco:50});
  const ctx=await repo.datos(id);
  const g=gruposDeCarga(ctx.cargas[0],await repo.inventario());
  assert.deepEqual([...g.keys()],['REFRIGERADO','SECO']);
  const ped=await repo.pedido(id);
  assert.equal(fechaPrometidaDe(ped,ctx.cargas,ctx.cargas[0],g.get('SECO')),'2026-12-11');
});

test('Entrega parcial en dos cajas: el saldo entregado se reparte en lotes y el pedido no queda ENTREGADO',async()=>{
  const lotes=[lote('LOT-A','PRD-001',60),lote('LOT-B','PRD-001',60,{vence:'2027-07-01'})];
  const {repo,pedido}=crearRepo({lineas:[{id_producto:'PRD-001',cajas:100}],entregas:[{id_producto:'PRD-001',cajas:100,fecha:HOY,origen:'STOCK'}],lotes,ubicaciones:UBICACIONES});
  repo.reservar('LOT-A',60);repo.reservar('LOT-B',40);
  const {orden}=await generarOrden(repo,{id_pedido:pedido.id_pedido,fecha:HOY});
  await confirmarPreparacion(repo,{id_orden:orden.id,lineas:orden.lineas.map(l=>({id_producto:l.id_producto,cajas:l.a_preparar})),fecha:HOY});
  const {viajes}=await recibirCarga(repo,{id_pedido:pedido.id_pedido,fecha:HOY});
  await confirmarPlan(repo,{id_orden:viajes[0].id,id_vehiculo:'VEH-01',fecha:HOY});
  await confirmarDespacho(repo,{id_orden:viajes[0].id,fecha:HOY});
  assert.equal(repo.lotes.find(l=>l.id_lote==='LOT-A').cajas,0);
  assert.equal(repo.lotes.find(l=>l.id_lote==='LOT-B').cajas,20);
  await registrarLlegada(repo,{id_orden:viajes[0].id,hora:'09:00',fecha:HOY});
  await confirmarEntrega(repo,{id_orden:viajes[0].id,receptor:'Ana',lineas:[{id_producto:'PRD-001',cajas:70}],observacion:'30 rechazadas',hora:'09:20',fecha:HOY});
  const c=repo.T.cargas_autorizadas[0].lineas[0].lotes;
  assert.equal(sumar(c.map(t=>t.entregadas||0)),70);
  assert.equal(repo.estado(),'ENTREGADO_PARCIAL');
});

// ---------- Reprogramación ----------
const pedir=(repo,v,o={})=>solicitarReprogramacion(repo,{id_orden:v.id,nueva_fecha:'2026-12-15',motivo:'Cliente sin personal para recibir',origen:'CLIENTE',fecha:HOY,...o});

test('Reprogramar: el cliente pide, Jefatura aprueba y el viaje vuelve a planificarse con nueva versión',async()=>{
  const {repo,id,viajes}=await planificado({cajas:100});
  const v=viajes[0];
  await confirmarPlan(repo,{id_orden:v.id,id_vehiculo:'VEH-02',fecha:HOY});
  const {reprogramacion:r}=await pedir(repo,v);
  assert.equal(r.estado,'SOLICITADA');assert.equal(r.fecha_anterior,'2026-12-11');
  assert.equal(repo.T.ordenes_transporte[0].fecha_vigente,'2026-12-11'); // nada cambia hasta que decide Jefatura
  const d=await decidirReprogramacion(repo,{id_reprogramacion:r.id,decision:'APROBAR',fecha:HOY});
  assert.equal(d.reprogramacion.estado,'APLICADA');
  const nv=repo.T.ordenes_transporte[0];
  assert.deepEqual([nv.version,nv.fecha_vigente,nv.fecha_prometida,nv.estado,nv.id_vehiculo],[2,'2026-12-15','2026-12-11','PENDIENTE_PLANIFICAR',null]);
  // el vehículo queda libre y el viaje puede volver a planificarse
  await confirmarPlan(repo,{id_orden:v.id,id_vehiculo:'VEH-02',fecha:HOY});
  assert.deepEqual(repo.T.eventos_tms.map(e=>e.tipo).filter(t=>/REPROG|PLANIFICAR_T/.test(t)),['PLANIFICAR_TRASLADO','SOLICITAR_REPROGRAMACION','DECIDIR_REPROGRAMACION','REPROGRAMAR_ENTREGA','PLANIFICAR_TRASLADO']);
  assert.equal(repo.T.eventos_tms.find(e=>e.tipo==='REPROGRAMAR_ENTREGA').version,2);
  assert.ok(repo.T.eventos_tms.every(e=>e.id_pedido===id));
});

test('Reprogramar: si propone Gloria, además del visto bueno de Jefatura el cliente debe aceptar',async()=>{
  const {repo,viajes}=await planificado({cajas:100});
  const {reprogramacion:r}=await pedir(repo,viajes[0],{origen:'GLORIA'});
  await assert.rejects(()=>responderReprogramacion(repo,{id_reprogramacion:r.id,aceptar:true,fecha:HOY}),/no espera respuesta/); // antes de Jefatura
  const d=await decidirReprogramacion(repo,{id_reprogramacion:r.id,decision:'APROBAR',fecha:HOY});
  assert.equal(d.reprogramacion.estado,'APROBADA_JEFATURA');
  assert.equal(repo.T.ordenes_transporte[0].version,1); // aún no se aplica
  const a=await responderReprogramacion(repo,{id_reprogramacion:r.id,aceptar:true,fecha:HOY});
  assert.equal(a.reprogramacion.estado,'APLICADA');assert.equal(repo.T.ordenes_transporte[0].fecha_vigente,'2026-12-15');
});

test('Reprogramar: si el cliente no acepta o Jefatura rechaza, la fecha y la versión no cambian',async()=>{
  const a=await planificado({cajas:100});
  const {reprogramacion:r1}=await pedir(a.repo,a.viajes[0],{origen:'GLORIA'});
  await decidirReprogramacion(a.repo,{id_reprogramacion:r1.id,decision:'APROBAR',fecha:HOY});
  const x=await responderReprogramacion(a.repo,{id_reprogramacion:r1.id,aceptar:false,fecha:HOY});
  assert.equal(x.reprogramacion.estado,'RECHAZADA_CLIENTE');assert.equal(a.repo.T.ordenes_transporte[0].fecha_vigente,'2026-12-11');
  const b=await planificado({cajas:100});
  const {reprogramacion:r2}=await pedir(b.repo,b.viajes[0]);
  await assert.rejects(()=>decidirReprogramacion(b.repo,{id_reprogramacion:r2.id,decision:'RECHAZAR',fecha:HOY}),/Explica por qué/);
  const y=await decidirReprogramacion(b.repo,{id_reprogramacion:r2.id,decision:'RECHAZAR',comentario:'Sin capacidad ese día',fecha:HOY});
  assert.equal(y.reprogramacion.estado,'RECHAZADA_JEFATURA');
  assert.deepEqual([b.repo.T.ordenes_transporte[0].version,b.repo.T.ordenes_transporte[0].fecha_vigente],[1,'2026-12-11']);
  await assert.rejects(()=>decidirReprogramacion(b.repo,{id_reprogramacion:r2.id,decision:'APROBAR',fecha:HOY}),/ya fue decidida/);
});

test('Reprogramar valida estado del viaje, fecha, motivo, trámite abierto y vigencia del lote',async()=>{
  const {repo,viajes}=await planificado({cajas:100});
  const v=viajes[0];
  await assert.rejects(()=>pedir(repo,v,{nueva_fecha:'2026-12-10'}),/anterior a hoy/);
  await assert.rejects(()=>pedir(repo,v,{nueva_fecha:'2026-12-11'}),/misma que la actual/);
  await assert.rejects(()=>pedir(repo,v,{nueva_fecha:'2026-02-31'}),/fecha válida/);
  await assert.rejects(()=>pedir(repo,v,{nueva_fecha:'mañana'}),/fecha válida/);
  await assert.rejects(()=>pedir(repo,v,{motivo:'  '}),/motivo/);
  await assert.rejects(()=>pedir(repo,v,{origen:'OTRO'}),/quién pide/);
  await assert.rejects(()=>pedir(repo,v,{nueva_fecha:'2027-06-01'}),/vence/); // el lote vence el 2027-06-01
  await pedir(repo,v);
  await assert.rejects(()=>pedir(repo,v,{nueva_fecha:'2026-12-16'}),/en trámite/);
  const s=await seguimientoTransporte(repo,viajes[0].id_pedido,{fecha:HOY});
  assert.ok(s.alertas.some(a=>a.tipo==='REPROGRAMACION_PENDIENTE'&&/Jefatura Comercial/.test(a.responsable)));
  assert.equal(s.viajes[0].reprogramable,false);
});

test('Un viaje en ruta no se reprograma: sería un rechazo o entrega fallida',async()=>{
  const {repo,viajes}=await planificado({cajas:100});
  await confirmarPlan(repo,{id_orden:viajes[0].id,id_vehiculo:'VEH-02',fecha:HOY});
  await confirmarDespacho(repo,{id_orden:viajes[0].id,fecha:HOY});
  await assert.rejects(()=>pedir(repo,viajes[0]),/ya salió del almacén/);
});

test('Entrega reprogramada: cumple la promesa vigente pero no el pedido original',async()=>{
  const {repo,id,viajes}=await planificado({cajas:100});
  const v=viajes[0],nueva='2026-12-15';
  const {reprogramacion:r}=await pedir(repo,v);
  await decidirReprogramacion(repo,{id_reprogramacion:r.id,decision:'APROBAR',fecha:HOY});
  await confirmarPlan(repo,{id_orden:v.id,id_vehiculo:'VEH-02',fecha:HOY});
  await confirmarDespacho(repo,{id_orden:v.id,fecha:nueva});
  await registrarLlegada(repo,{id_orden:v.id,hora:'09:00',fecha:nueva});
  const e=await confirmarEntrega(repo,{id_orden:v.id,receptor:'Ana',lineas:[{id_producto:'PRD-001',cajas:100}],hora:'09:30',fecha:nueva});
  assert.equal(e.constancia.cumple_promesa_vigente,true);assert.equal(e.constancia.cumple_pedido_original,false);
  const s=await seguimientoTransporte(repo,id,{fecha:nueva});
  assert.deepEqual(s.indicador,{compromisos:1,cumplidos_promesa_vigente:1,cumplidos_pedido_original:0});
});

// ---------- Accidente, bloqueo o avería en ruta ----------
import {registrarIncidente,resolverIncidente} from '../lib/transporte.js';
async function enRuta(o={}){
  const c=await planificado(o);
  const v=c.viajes.find(x=>x.requisito===(o.fresco?'REFRIGERADO':'SECO'));
  await confirmarPlan(c.repo,{id_orden:v.id,id_vehiculo:o.fresco?'VEH-04':'VEH-02',fecha:HOY});
  await confirmarDespacho(c.repo,{id_orden:v.id,fecha:HOY});
  return {...c,v};
}
const incidente=(repo,v,o={})=>registrarIncidente(repo,{id_orden:v.id,tipo:'BLOQUEO',descripcion:'Manifestación en la Panamericana',demora_min:45,inoperable:false,hora:'07:40',fecha:HOY,...o});

test('Bloqueo en ruta: el agente calcula la nueva llegada y alerta; la llegada espera la decisión del jefe de transporte',async()=>{
  const {repo,id,v}=await enRuta({cajas:100});
  const r=await incidente(repo,v);
  assert.equal(r.eta_prevista,'08:45'); // llegada estimada 08:00 + 45 min
  assert.equal(r.fuera_de_ventana,false);
  let s=await seguimientoTransporte(repo,id,{fecha:HOY});
  const al=s.alertas.find(a=>a.tipo==='INCIDENTE_EN_RUTA');
  assert.ok(al);assert.match(al.responsable,/Jefe de transporte/);assert.equal(al.prioridad,'ALTA');
  assert.match(s.siguiente_paso,/incidente/i);
  await assert.rejects(()=>registrarLlegada(repo,{id_orden:v.id,hora:'08:45',fecha:HOY}),/incidente en ruta por resolver/);
  await assert.rejects(()=>incidente(repo,v),/ya tiene un incidente/);
  const d=await resolverIncidente(repo,{id_incidente:r.incidente.id,opcion:'CONTINUAR',fecha:HOY});
  assert.equal(d.eta_nueva,'08:45');assert.equal(repo.T.ordenes_transporte[0].hora_llegada_estimada,'08:45');
  assert.equal(repo.T.ordenes_transporte[0].estado,'EN_RUTA');
  await assert.rejects(()=>resolverIncidente(repo,{id_incidente:r.incidente.id,opcion:'CONTINUAR',fecha:HOY}),/ya fue resuelto/);
  await registrarLlegada(repo,{id_orden:v.id,hora:'08:45',fecha:HOY});
  assert.deepEqual(repo.T.eventos_tms.map(e=>e.tipo).filter(t=>/INCIDENTE/.test(t)),['INCIDENTE_EN_RUTA','RESOLVER_INCIDENTE']);
});

test('Si la demora saca la llegada de la ventana, alerta a Comercial para informar al cliente (sin cambiar la promesa)',async()=>{
  const {repo,id,v}=await enRuta({cajas:100});
  const r=await incidente(repo,v,{tipo:'ACCIDENTE',demora_min:300});
  assert.equal(r.fuera_de_ventana,true);
  const d=await resolverIncidente(repo,{id_incidente:r.incidente.id,opcion:'CONTINUAR',fecha:HOY});
  assert.equal(d.fuera_de_ventana,true);
  const s=await seguimientoTransporte(repo,id,{fecha:HOY});
  const al=s.alertas.find(a=>a.tipo==='RETRASO_PREVISTO');
  assert.ok(al);assert.match(al.responsable,/Jefatura Comercial/);
  assert.equal(repo.T.ordenes_transporte[0].fecha_vigente,'2026-12-11'); // la promesa no cambia sola
});

test('Vehículo inoperable: obliga al reemplazo (mismo tipo, libre, con capacidad) y deja el original averiado',async()=>{
  const {repo,v}=await enRuta({cajas:100});
  const r=await incidente(repo,v,{tipo:'AVERIA',descripcion:'Falla de motor',demora_min:120,inoperable:true});
  await assert.rejects(()=>resolverIncidente(repo,{id_incidente:r.incidente.id,opcion:'CONTINUAR',fecha:HOY}),/no puede continuar/);
  await assert.rejects(()=>resolverIncidente(repo,{id_incidente:r.incidente.id,opcion:'REEMPLAZAR_VEHICULO',id_vehiculo:'VEH-03',fecha:HOY}),/debe ser seco/);
  await assert.rejects(()=>resolverIncidente(repo,{id_incidente:r.incidente.id,opcion:'REEMPLAZAR_VEHICULO',id_vehiculo:'VEH-05',fecha:HOY}),/mantenimiento/);
  await assert.rejects(()=>resolverIncidente(repo,{id_incidente:r.incidente.id,opcion:'REEMPLAZAR_VEHICULO',id_vehiculo:'VEH-02',fecha:HOY}),/ya está asignado/); // el que está averiado sigue en el viaje
  const d=await resolverIncidente(repo,{id_incidente:r.incidente.id,opcion:'REEMPLAZAR_VEHICULO',id_vehiculo:'VEH-01',fecha:HOY});
  assert.equal(repo.T.ordenes_transporte[0].id_vehiculo,'VEH-01');
  assert.equal(repo.flotaRaw.find(x=>x.id_vehiculo==='VEH-02').estado,'AVERIADO');
  assert.equal(d.eta_nueva,'10:00');
  assert.equal(repo.T.incidentes_ruta[0].estado,'RESUELTO');
});

test('Incidente con producto refrigerado: alerta a Calidad, sin bloquear el lote',async()=>{
  const {repo,id,v}=await enRuta({cajas:100,fresco:50});
  await incidente(repo,v,{demora_min:60});
  const s=await seguimientoTransporte(repo,id,{fecha:HOY});
  const al=s.alertas.find(a=>a.tipo==='CADENA_DE_FRIO_EN_RIESGO');
  assert.ok(al);assert.match(al.responsable,/Calidad/);
  assert.equal(repo.lotes.find(l=>l.id_lote==='LOT-F').calidad,'LIBERADO');
  await assert.rejects(()=>resolverIncidente(repo,{id_incidente:repo.T.incidentes_ruta[0].id,opcion:'REEMPLAZAR_VEHICULO',id_vehiculo:'VEH-04',fecha:HOY}),/puede continuar/);
});

test('Registrar incidente valida estado del viaje, tipo, evidencia y demora',async()=>{
  const c=await planificado({cajas:100});
  await assert.rejects(()=>incidente(c.repo,c.viajes[0]),/en ruta/);
  const {repo,v}=await enRuta({cajas:100});
  await assert.rejects(()=>incidente(repo,v,{tipo:'OTRO'}),/tipo de incidente/);
  await assert.rejects(()=>incidente(repo,v,{descripcion:' '}),/Describe/);
  await assert.rejects(()=>incidente(repo,v,{demora_min:-5}),/demora/);
  await assert.rejects(()=>incidente(repo,v,{demora_min:'x'}),/demora/);
  await assert.rejects(()=>incidente(repo,v,{inoperable:true,demora_min:0}),/reemplazo/);
  await assert.rejects(()=>incidente(repo,v,{hora:'7:40'}),/HH:MM/);
});

// ---------- Guía de remisión y trazabilidad ----------
test('Al despachar se emite la guía de remisión con la cadena de identificadores y el detalle por lote',async()=>{
  const {repo,id,viajes}=await planificado({cajas:100});
  const v=viajes[0];
  assert.equal((await repo.guias(id)).length,0); // no hay guía antes del despacho
  await confirmarPlan(repo,{id_orden:v.id,id_vehiculo:'VEH-02',fecha:HOY});
  assert.equal((await repo.guias(id)).length,0);
  const r=await confirmarDespacho(repo,{id_orden:v.id,fecha:HOY});
  const g=r.guia;
  assert.match(g.numero,/^T001-\d{8}$/);
  assert.deepEqual([g.id_pedido,g.id_orden,g.numero_viaje,g.estado,g.cajas],[id,v.id,v.numero,'EMITIDA',100]);
  assert.match(g.numero_orden_preparacion,/^OPR-/);assert.match(g.numero_carga,/^CAR-/);
  assert.deepEqual([g.vehiculo.id_vehiculo,g.vehiculo.placa,g.conductor,g.hora_salida],['VEH-02','ABC-102','Conductor B','06:30']);
  assert.equal(g.destinatario.razon_social,'La Alameda');assert.equal(g.destinatario.distrito,'Comas');
  assert.deepEqual(g.lineas,[{id_producto:'PRD-001',id_lote:'LOT-A',fecha_vencimiento:'2027-06-01',almacen:'ALM-ATE',id_ubicacion:'A-01',cajas:100}]);
  assert.equal(repo.T.guias_remision.length,1);
  const ev=repo.T.eventos_tms.find(e=>e.tipo==='EMITIR_GUIA_REMISION');
  assert.equal(ev.id_pedido,id);assert.equal(ev.detalle.guia,g.numero);
  assert.match(repo.T.eventos_tms.find(e=>e.tipo==='DESPACHO_CONFIRMADO').resultado,new RegExp(g.numero));
});

test('Un viaje, una guía; la numeración es correlativa y la constancia y el estado de la guía siguen la entrega',async()=>{
  const {repo,id,viajes}=await planificado({cajas:100,fresco:50});
  const frio=viajes.find(v=>v.requisito==='REFRIGERADO'),seco=viajes.find(v=>v.requisito==='SECO');
  await confirmarPlan(repo,{id_orden:seco.id,id_vehiculo:'VEH-02',fecha:HOY});
  await confirmarPlan(repo,{id_orden:frio.id,id_vehiculo:'VEH-04',fecha:HOY});
  const a=await confirmarDespacho(repo,{id_orden:seco.id,fecha:HOY}),b=await confirmarDespacho(repo,{id_orden:frio.id,fecha:HOY});
  assert.deepEqual([a.guia.numero,b.guia.numero],['T001-00000001','T001-00000002']);
  await assert.rejects(()=>confirmarDespacho(repo,{id_orden:seco.id,fecha:HOY}),/ya está en ruta/);
  assert.equal(repo.T.guias_remision.length,2);
  await registrarLlegada(repo,{id_orden:seco.id,hora:'09:00',fecha:HOY});
  const e=await confirmarEntrega(repo,{id_orden:seco.id,receptor:'Ana',lineas:[{id_producto:'PRD-001',cajas:90}],observacion:'10 golpeadas',hora:'09:20',fecha:HOY});
  assert.equal(e.constancia.numero_guia,'T001-00000001');
  assert.equal(repo.T.guias_remision.find(g=>g.id_orden===seco.id).estado,'ENTREGADA_CON_DIFERENCIA');
  assert.equal(repo.T.guias_remision.find(g=>g.id_orden===frio.id).estado,'EMITIDA');
  const s=await seguimientoTransporte(repo,id,{fecha:HOY});
  const t=s.trazabilidad.find(x=>x.viaje===seco.numero);
  assert.deepEqual([t.id_pedido,t.guia,t.lotes],[id,'T001-00000001',['LOT-A']]);
  assert.match(t.orden_preparacion,/^OPR-/);assert.match(t.carga,/^CAR-/);assert.match(t.entrega,/Ana/);
  assert.equal(s.trazabilidad.find(x=>x.viaje===frio.numero).entrega,null);
});

test('Un despacho rechazado por control no emite guía',async()=>{
  const {repo,id,viajes}=await planificado({cajas:100});
  await confirmarPlan(repo,{id_orden:viajes[0].id,id_vehiculo:'VEH-02',fecha:HOY});
  repo.lotes.find(l=>l.id_lote==='LOT-A').calidad='BLOQUEADO';
  await assert.rejects(()=>confirmarDespacho(repo,{id_orden:viajes[0].id,fecha:HOY}),/no está liberado/);
  assert.equal((await repo.guias(id)).length,0);
});
