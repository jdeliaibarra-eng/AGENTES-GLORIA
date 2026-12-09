import test from 'node:test';
import assert from 'node:assert/strict';
import {crearRepo,lote,UBICACIONES} from './repo_almacen.mjs';
import {generarOrden,confirmarPreparacion,seguimientoAlmacen,emitirGuiaRemision,anularGuiaRemision} from '../lib/almacen.js';
import {recibirCarga,confirmarPlan,confirmarDespacho,registrarLlegada,registrarLectura,confirmarEntrega,solicitarReprogramacion,decidirReprogramacion,responderReprogramacion,seguimientoTransporte,proponerPlan,gruposDeCarga,fechaPrometidaDe,RANGO_TEMPERATURA} from '../lib/transporte.js';

const HOY='2026-12-11';
// La guía de remisión la emite el almacén antes de la salida; Transporte despacha con ella.
const despachar=async(repo,o)=>{await emitirGuiaRemision(repo,{id_orden:o.id_orden,fecha:o.fecha});return confirmarDespacho(repo,o);};
const sumar=xs=>xs.reduce((t,x)=>t+x,0);
// Pedido de 100 cajas listo para transporte: preparado y con la carga autorizada.
async function preparado({cajas=100,fresco=0,ventana=null}={}){
  const lotes=[lote('LOT-A','PRD-001',cajas+20)];
  const lineas=[{id_producto:'PRD-001',cajas}],entregas=[{id_producto:'PRD-001',cajas,fecha:'2026-12-11',origen:'STOCK'}];
  if(fresco){lotes.push(lote('LOT-F','PRD-002',fresco+10,{almacen:'ALM-FRIO',ubic:'F-01'}));lineas.push({id_producto:'PRD-002',cajas:fresco});entregas.push({id_producto:'PRD-002',cajas:fresco,fecha:'2026-12-11',origen:'STOCK'});}
  const {repo,pedido}=crearRepo({lineas,entregas,lotes,ubicaciones:UBICACIONES,ventana});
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
  await assert.rejects(()=>despachar(repo,{id_orden:viajes[0].id,fecha:HOY}),/planificar primero/i);
  await confirmarPlan(repo,{id_orden:viajes[0].id,id_vehiculo:'VEH-02',fecha:HOY});
  const antes=repo.lotes.find(l=>l.id_lote==='LOT-A').cajas;
  const r=await despachar(repo,{id_orden:viajes[0].id,fecha:HOY});
  assert.equal(r.viaje.estado,'EN_RUTA');
  assert.equal(repo.lotes.find(l=>l.id_lote==='LOT-A').cajas,antes-100);
  assert.equal(sumar(repo.reservasRaw.map(x=>x.cajas)),0);
  assert.equal(repo.estado(),'DESPACHADO');
  const s=await seguimientoAlmacen(repo,id,{fecha:HOY});
  assert.equal(s.pedido.estado,'DESPACHADO');
  assert.equal(repo.T.cargas_autorizadas[0].estado,'DESPACHADA');
  await assert.rejects(()=>despachar(repo,{id_orden:viajes[0].id,fecha:HOY}),/ya está en ruta/);
  assert.equal(repo.T.eventos_tms.filter(e=>e.tipo==='DESPACHO_CONFIRMADO').length,1);
});

test('Despacho no sale si el lote dejó de estar liberado o vigente',async()=>{
  const {repo,viajes}=await planificado({cajas:100});
  await confirmarPlan(repo,{id_orden:viajes[0].id,id_vehiculo:'VEH-02',fecha:HOY});
  repo.lotes.find(l=>l.id_lote==='LOT-A').calidad='BLOQUEADO';
  await assert.rejects(()=>despachar(repo,{id_orden:viajes[0].id,fecha:HOY}),/no está liberado/);
  assert.equal(repo.T.ordenes_transporte[0].estado,'PLANIFICADO');
  assert.equal(repo.lotes.find(l=>l.id_lote==='LOT-A').cajas,120); // nada salió
});

test('Llegada y entrega completa y a tiempo: constancia, pedido ENTREGADO e indicador',async()=>{
  const {repo,id,viajes}=await planificado({cajas:100});
  const v=viajes[0];
  await confirmarPlan(repo,{id_orden:v.id,id_vehiculo:'VEH-02',fecha:HOY});
  await assert.rejects(()=>registrarLlegada(repo,{id_orden:v.id,hora:'09:00',fecha:HOY}),/en ruta/);
  await despachar(repo,{id_orden:v.id,fecha:HOY});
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
  assert.deepEqual(s.indicador,{fallidos:0,compromisos:1,cumplidos_promesa_vigente:1,cumplidos_pedido_original:1});
  assert.match(s.siguiente_paso,/entregado completo/i);
  await assert.rejects(()=>confirmarEntrega(repo,{id_orden:v.id,receptor:'Ana',lineas:[{id_producto:'PRD-001',cajas:100}],hora:'09:30',fecha:HOY}),/ya está entregado/);
  // la cadena de eventos comparte el ID de pedido
  assert.ok(repo.T.eventos_tms.every(e=>e.id_pedido===id));
  assert.deepEqual(repo.T.eventos_tms.map(e=>e.tipo),['SOLICITAR_TRASLADO','PLANIFICAR_TRASLADO','EMITIR_GUIA_REMISION','DESPACHO_CONFIRMADO','HITO_VIAJE','ENTREGA_CONFIRMADA','ACUSE_ERP']);
});

test('Entrega fuera de la promesa: no cumple el indicador, aunque esté completa',async()=>{
  const {repo,id,viajes}=await planificado({cajas:100});
  const v=viajes[0],tarde='2026-12-12';
  await confirmarPlan(repo,{id_orden:v.id,id_vehiculo:'VEH-02',fecha:HOY});
  await despachar(repo,{id_orden:v.id,fecha:HOY});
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
  await despachar(repo,{id_orden:v.id,fecha:HOY});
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
  await despachar(repo,{id_orden:frio.id,fecha:HOY});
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
  await despachar(repo,{id_orden:v.id,fecha:HOY});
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
  await despachar(repo,{id_orden:viajes[0].id,fecha:HOY});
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
  await despachar(repo,{id_orden:viajes[0].id,fecha:HOY});
  await assert.rejects(()=>pedir(repo,viajes[0]),/ya salió del almacén/);
});

test('Entrega reprogramada: cumple la promesa vigente pero no el pedido original',async()=>{
  const {repo,id,viajes}=await planificado({cajas:100});
  const v=viajes[0],nueva='2026-12-15';
  const {reprogramacion:r}=await pedir(repo,v);
  await decidirReprogramacion(repo,{id_reprogramacion:r.id,decision:'APROBAR',fecha:HOY});
  await confirmarPlan(repo,{id_orden:v.id,id_vehiculo:'VEH-02',fecha:HOY});
  await despachar(repo,{id_orden:v.id,fecha:nueva});
  await registrarLlegada(repo,{id_orden:v.id,hora:'09:00',fecha:nueva});
  const e=await confirmarEntrega(repo,{id_orden:v.id,receptor:'Ana',lineas:[{id_producto:'PRD-001',cajas:100}],hora:'09:30',fecha:nueva});
  assert.equal(e.constancia.cumple_promesa_vigente,true);assert.equal(e.constancia.cumple_pedido_original,false);
  const s=await seguimientoTransporte(repo,id,{fecha:nueva});
  assert.deepEqual(s.indicador,{fallidos:0,compromisos:1,cumplidos_promesa_vigente:1,cumplidos_pedido_original:0});
});

// ---------- Accidente, bloqueo o avería en ruta ----------
import {registrarIncidente,estimarIncidente,registrarUbicacion,registrarPosicionGps,GPS,resolverIncidente,registrarEntregaFallida,registrarRetorno,dividirViaje,proponerDivision,reintentarEnvioERP,conciliarManual,simularERP} from '../lib/transporte.js';
import {decidirCalidad,ubicarLote,panelInventario} from '../lib/almacen.js';
async function enRuta(o={}){
  const c=await planificado(o);
  const v=c.viajes.find(x=>x.requisito===(o.fresco?'REFRIGERADO':'SECO'));
  await confirmarPlan(c.repo,{id_orden:v.id,id_vehiculo:o.fresco?'VEH-04':'VEH-02',fecha:HOY});
  await despachar(c.repo,{id_orden:v.id,fecha:HOY});
  return {...c,v};
}
const incidente=(repo,v,o={})=>registrarIncidente(repo,{id_orden:v.id,tipo:'BLOQUEO',descripcion:'Manifestación en la Panamericana',demora_min:45,ubicacion:'Panamericana Sur km 20, Lurín',inoperable:false,hora:'07:40',fecha:HOY,...o});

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

// ---------- Guía de remisión (la emite el almacén) y trazabilidad ----------
test('La guía la emite el ALMACÉN antes de la salida, con la cadena de identificadores y el detalle por lote; Transporte no despacha sin ella',async()=>{
  const {repo,id,viajes}=await planificado({cajas:100});
  const v=viajes[0];
  await assert.rejects(()=>emitirGuiaRemision(repo,{id_orden:v.id,fecha:HOY}),/planificar primero/i); // la guía lleva el vehículo y el conductor
  await confirmarPlan(repo,{id_orden:v.id,id_vehiculo:'VEH-02',fecha:HOY});
  assert.equal((await repo.guias(id)).length,0);
  await assert.rejects(()=>confirmarDespacho(repo,{id_orden:v.id,fecha:HOY}),/emita la guía|emitir la guía/i); // sin guía no sale
  assert.equal(repo.T.ordenes_transporte[0].estado,'PLANIFICADO');
  assert.equal(repo.lotes.find(l=>l.id_lote==='LOT-A').cajas,120);
  const r=await emitirGuiaRemision(repo,{id_orden:v.id,fecha:HOY});
  const g=r.guia;
  assert.match(g.numero,/^T001-\d{8}$/);
  assert.deepEqual([g.id_pedido,g.id_orden,g.numero_viaje,g.estado,g.cajas],[id,v.id,v.numero,'EMITIDA',100]);
  assert.deepEqual([g.tipo,g.modalidad,g.motivo_traslado,g.emitida_por,g.remitente],['GRE_REMITENTE','TRANSPORTE_PRIVADO','VENTA','Operario de almacén','Gloria S.A.']);
  assert.match(g.numero_orden_preparacion,/^OPR-/);assert.match(g.numero_carga,/^CAR-/);
  assert.deepEqual([g.vehiculo.id_vehiculo,g.vehiculo.placa,g.conductor,g.hora_salida],['VEH-02','ABC-102','Conductor B','06:30']);
  assert.equal(g.destinatario.razon_social,'La Alameda');
  assert.deepEqual(g.lineas,[{id_producto:'PRD-001',id_lote:'LOT-A',fecha_vencimiento:'2027-06-01',almacen:'ALM-ATE',id_ubicacion:'A-01',cajas:100}]);
  assert.equal((await emitirGuiaRemision(repo,{id_orden:v.id,fecha:HOY})).ya_existia,true);assert.equal(repo.T.guias_remision.length,1); // una sola guía vigente
  // el evento nace en el almacén (WMS → TMS) y también queda en la bitácora de Transporte, antes de la salida
  const w=repo.T.eventos_wms.find(e=>e.tipo==='EMITIR_GUIA_REMISION'),t=repo.T.eventos_tms.find(e=>e.tipo==='EMITIR_GUIA_REMISION');
  assert.deepEqual([w.origen,w.destino,w.id_pedido,t.origen,t.destino,t.id_pedido],['WMS','TMS',id,'WMS','TMS',id]);
  const d=await confirmarDespacho(repo,{id_orden:v.id,fecha:HOY});
  assert.equal(d.guia.numero,g.numero);
  assert.match(repo.T.eventos_tms.find(e=>e.tipo==='DESPACHO_CONFIRMADO').resultado,new RegExp(g.numero));
  const tipos=repo.T.eventos_tms.map(e=>e.tipo);
  assert.ok(tipos.indexOf('EMITIR_GUIA_REMISION')<tipos.indexOf('DESPACHO_CONFIRMADO'));
  // la pantalla del almacén lo refleja
  const sa=await seguimientoAlmacen(repo,id,{fecha:HOY,tms:true});
  assert.equal(sa.guias.length,1);assert.equal(sa.guias_pendientes.length,0);
});

test('El almacén ve qué viajes esperan guía y su siguiente paso',async()=>{
  const {repo,id,viajes}=await planificado({cajas:100});
  let sa=await seguimientoAlmacen(repo,id,{fecha:HOY,tms:true});
  assert.equal(sa.guias_pendientes.length,0); // aún no hay vehículo planificado
  await confirmarPlan(repo,{id_orden:viajes[0].id,id_vehiculo:'VEH-02',fecha:HOY});
  sa=await seguimientoAlmacen(repo,id,{fecha:HOY,tms:true});
  assert.deepEqual(sa.guias_pendientes.map(g=>[g.numero,g.id_vehiculo,g.cajas]),[[viajes[0].numero,'VEH-02',100]]);
  assert.match(sa.siguiente_paso,/Emitir la guía de remisión/);
  const st=await seguimientoTransporte(repo,id,{fecha:HOY});
  assert.match(st.siguiente_paso,/Esperando que el almacén emita la guía/);
  await emitirGuiaRemision(repo,{id_orden:viajes[0].id,fecha:HOY});
  const st2=await seguimientoTransporte(repo,id,{fecha:HOY});
  assert.match(st2.siguiente_paso,/Confirmar el despacho/);
  // sin las tablas del TMS (sql/07 no instalado) el almacén no consulta guías
  const sin=await seguimientoAlmacen(repo,id,{fecha:HOY});
  assert.deepEqual([sin.tms,sin.guias,sin.guias_pendientes],[false,[],[]]);
});

test('Anular la guía: motivo obligatorio, solo antes de la salida; se emite otra y el número no se reutiliza',async()=>{
  const {repo,id,viajes}=await planificado({cajas:100});
  const v=viajes[0];
  await confirmarPlan(repo,{id_orden:v.id,id_vehiculo:'VEH-02',fecha:HOY});
  const g1=(await emitirGuiaRemision(repo,{id_orden:v.id,fecha:HOY})).guia;
  await assert.rejects(()=>anularGuiaRemision(repo,{id_guia:g1.id,motivo:' ',fecha:HOY}),/motivo/);
  await anularGuiaRemision(repo,{id_guia:g1.id,motivo:'Error en el destinatario',fecha:HOY});
  assert.equal(repo.T.guias_remision[0].estado,'ANULADA');
  await assert.rejects(()=>confirmarDespacho(repo,{id_orden:v.id,fecha:HOY}),/guía de remisión/); // anulada = sin guía
  const g2=(await emitirGuiaRemision(repo,{id_orden:v.id,fecha:HOY})).guia;
  assert.deepEqual([g1.numero,g2.numero],['T001-00000001','T001-00000002']);
  await assert.rejects(()=>anularGuiaRemision(repo,{id_guia:g1.id,motivo:'otra vez',fecha:HOY}),/ya está anulada/);
  await confirmarDespacho(repo,{id_orden:v.id,fecha:HOY});
  await assert.rejects(()=>anularGuiaRemision(repo,{id_guia:g2.id,motivo:'tarde',fecha:HOY}),/ya está en ruta|no puede anularse|solo se anula/);
  const s=await seguimientoTransporte(repo,id,{fecha:HOY});
  assert.equal(s.viajes[0].guia.numero,g2.numero); // la vigente, no la anulada
  assert.equal(s.viajes[0].guias_viaje.length,2);
});

test('Con la guía emitida no se reprograma el viaje hasta anularla',async()=>{
  const {repo,viajes}=await planificado({cajas:100});
  const v=viajes[0];
  await confirmarPlan(repo,{id_orden:v.id,id_vehiculo:'VEH-02',fecha:HOY});
  const g=(await emitirGuiaRemision(repo,{id_orden:v.id,fecha:HOY})).guia;
  await assert.rejects(()=>pedir(repo,v),/anularla antes de reprogramar/);
  await anularGuiaRemision(repo,{id_guia:g.id,motivo:'Cambio de fecha',fecha:HOY});
  await pedir(repo,v);
});

test('Un viaje, una guía; la numeración es correlativa y la constancia y el estado de la guía siguen la entrega',async()=>{
  const {repo,id,viajes}=await planificado({cajas:100,fresco:50});
  const frio=viajes.find(v=>v.requisito==='REFRIGERADO'),seco=viajes.find(v=>v.requisito==='SECO');
  await confirmarPlan(repo,{id_orden:seco.id,id_vehiculo:'VEH-02',fecha:HOY});
  await confirmarPlan(repo,{id_orden:frio.id,id_vehiculo:'VEH-04',fecha:HOY});
  const a=await despachar(repo,{id_orden:seco.id,fecha:HOY}),b=await despachar(repo,{id_orden:frio.id,fecha:HOY});
  assert.deepEqual([a.guia.numero,b.guia.numero],['T001-00000001','T001-00000002']);
  await assert.rejects(()=>despachar(repo,{id_orden:seco.id,fecha:HOY}),/la guía se emite antes de la salida|ya está en ruta/);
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

test('Una guía no se emite si un lote dejó de estar liberado: no hay documento ni salida',async()=>{
  const {repo,id,viajes}=await planificado({cajas:100});
  await confirmarPlan(repo,{id_orden:viajes[0].id,id_vehiculo:'VEH-02',fecha:HOY});
  repo.lotes.find(l=>l.id_lote==='LOT-A').calidad='BLOQUEADO';
  await assert.rejects(()=>emitirGuiaRemision(repo,{id_orden:viajes[0].id,fecha:HOY}),/no está liberado/);
  assert.equal((await repo.guias(id)).length,0);
});

test('Un transbordo por avería actualiza el vehículo y el conductor de la guía vigente',async()=>{
  const {repo,v}=await enRuta({cajas:100});
  const r=await incidente(repo,v,{tipo:'AVERIA',descripcion:'Falla de motor',demora_min:120,inoperable:true});
  await resolverIncidente(repo,{id_incidente:r.incidente.id,opcion:'REEMPLAZAR_VEHICULO',id_vehiculo:'VEH-01',fecha:HOY});
  const g=repo.T.guias_remision[0];
  assert.deepEqual([g.vehiculo.id_vehiculo,g.vehiculo.placa,g.conductor],['VEH-01','ABC-101','Conductor A']);
});

// ---------- Entrega fallida / rechazo y retorno al almacén ----------
async function enDestino(o={}){
  const c=await planificado(o);
  const v=c.viajes.find(x=>x.requisito===(o.fresco?'REFRIGERADO':'SECO'));
  await confirmarPlan(c.repo,{id_orden:v.id,id_vehiculo:o.fresco?'VEH-04':'VEH-02',fecha:HOY});
  await despachar(c.repo,{id_orden:v.id,fecha:HOY});
  await registrarLlegada(c.repo,{id_orden:v.id,hora:'09:00',fecha:HOY});
  return {...c,v};
}
const fallida=(repo,v,o={})=>registrarEntregaFallida(repo,{id_orden:v.id,motivo:'CLIENTE_RECHAZA',observacion:'Cliente rechaza: cerró el local',hora:'09:20',fecha:HOY,...o});
const retorno=(repo,v,o={})=>registrarRetorno(repo,{id_orden:v.id,lineas:[{id_producto:'PRD-001',cajas:100}],condicion:'BUEN_ESTADO',hora:'11:00',fecha:HOY,...o});

test('Rechazo total: queda ENTREGA_FALLIDA, alerta a Jefatura y el vehículo sigue ocupado hasta el retorno',async()=>{
  const {repo,id,v}=await enDestino({cajas:100});
  await assert.rejects(()=>confirmarEntrega(repo,{id_orden:v.id,receptor:'Ana',lineas:[{id_producto:'PRD-001',cajas:0}],hora:'09:30',fecha:HOY}),/entrega fallida/);
  await assert.rejects(()=>fallida(repo,v,{motivo:'X'}),/motivo/);
  await assert.rejects(()=>fallida(repo,v,{observacion:' '}),/evidencia/);
  await fallida(repo,v);
  assert.equal(repo.T.ordenes_transporte[0].estado,'ENTREGA_FALLIDA');
  assert.equal(repo.T.guias_remision[0].estado,'NO_ENTREGADA');
  assert.equal(repo.estado(),'DESPACHADO'); // las cajas aún no están en el almacén
  const s=await seguimientoTransporte(repo,id,{fecha:HOY});
  const al=s.alertas.find(a=>a.tipo==='ENTREGA_FALLIDA');
  assert.ok(al);assert.match(al.responsable,/Jefatura Comercial/);assert.match(s.siguiente_paso,/retorno/i);
  assert.equal(s.indicador.fallidos,1);assert.equal(s.indicador.compromisos,1);assert.equal(s.indicador.cumplidos_promesa_vigente,0);
  assert.equal((await repo.viajesActivos()).length,1);
  await assert.rejects(()=>fallida(repo,v),/ya está entrega fallida/);
});

test('Retorno: las cajas entran como lote EN INSPECCIÓN, no se mezclan con el stock liberado y Calidad decide',async()=>{
  const {repo,id,v}=await enDestino({cajas:100});
  await fallida(repo,v);
  const stockAntes=repo.lotes.find(l=>l.id_lote==='LOT-A').cajas; // 20 que sobraban
  await assert.rejects(()=>retorno(repo,v,{lineas:[{id_producto:'PRD-001',cajas:101}]}),/entre 0 y 100/);
  await assert.rejects(()=>retorno(repo,v,{condicion:'DANADA'}),/estado de la mercadería/);
  await assert.rejects(()=>retorno(repo,v,{lineas:[{id_producto:'PRD-009',cajas:1}]}),/no viaja/);
  await assert.rejects(()=>retorno(repo,v,{lineas:[{id_producto:'PRD-001',cajas:0}]}),/al menos una caja/);
  const r=await retorno(repo,v);
  assert.deepEqual(r.lotes.map(l=>[l.id_lote,l.id_lote_origen,l.cajas]),[['RET-LOT-A-1','LOT-A',100]]);
  const nuevo=repo.lotes.find(l=>l.id_lote==='RET-LOT-A-1');
  assert.deepEqual([nuevo.calidad,nuevo.cajas,nuevo.id_ubicacion,nuevo.fecha_vencimiento],['EN_INSPECCION',100,null,'2027-06-01']);
  assert.equal(repo.lotes.find(l=>l.id_lote==='LOT-A').cajas,stockAntes); // el lote original no se toca
  assert.equal(repo.T.ordenes_transporte[0].estado,'RETORNADO');
  assert.equal(repo.T.guias_remision[0].estado,'RETORNADA');
  assert.equal(repo.estado(),'ENTREGA_FALLIDA');
  assert.equal(repo.T.cargas_autorizadas[0].estado,'CERRADA_CON_RETORNO');
  assert.equal((await repo.viajesActivos()).length,0); // el vehículo queda libre
  await assert.rejects(()=>retorno(repo,v),/no tiene cajas pendientes/);
  const ev=repo.T.eventos_tms.find(e=>e.tipo==='RETORNO_ALMACEN');
  assert.deepEqual([ev.origen,ev.destino,ev.id_pedido],['TMS','WMS',id]);
  // Calidad decide con el flujo normal del almacén; recién liberado se ubica
  const panel=await panelInventario(repo);
  assert.ok(panel.lotes.some(l=>l.id_lote==='RET-LOT-A-1'&&l.calidad==='EN_INSPECCION'));
  await assert.rejects(()=>decidirCalidad(repo,{id_lote:'RET-LOT-A-1',decision:'BLOQUEAR',fecha:HOY}),/motivo/);
  await decidirCalidad(repo,{id_lote:'RET-LOT-A-1',decision:'LIBERAR',fecha:HOY});
  await ubicarLote(repo,{id_lote:'RET-LOT-A-1',id_ubicacion:'A-01',fecha:HOY});
  assert.equal(repo.lotes.find(l=>l.id_lote==='RET-LOT-A-1').id_ubicacion,'A-01');
});

test('Retorno parcial y rechazo parcial: las cajas no recibidas también vuelven y el saldo se conserva',async()=>{
  const {repo,id,v}=await enDestino({cajas:100});
  await confirmarEntrega(repo,{id_orden:v.id,receptor:'Ana',lineas:[{id_producto:'PRD-001',cajas:70}],observacion:'30 rechazadas por golpes',hora:'09:30',fecha:HOY});
  assert.equal(repo.estado(),'ENTREGADO_PARCIAL');
  let s=await seguimientoTransporte(repo,id,{fecha:HOY});
  assert.ok(s.alertas.some(a=>a.tipo==='RETORNO_PENDIENTE'));
  const r1=await retorno(repo,v,{lineas:[{id_producto:'PRD-001',cajas:10}],condicion:'DANADA',observacion:'Golpeadas'});
  assert.equal(r1.pendiente,20);assert.equal(repo.T.ordenes_transporte[0].estado,'ENTREGADO_CON_DIFERENCIA');
  const r2=await retorno(repo,v,{lineas:[{id_producto:'PRD-001',cajas:20}]});
  assert.equal(r2.pendiente,0);
  assert.deepEqual(repo.lotes.filter(l=>l.id_lote.startsWith('RET-')).map(l=>[l.id_lote,l.cajas]),[['RET-LOT-A-1',10],['RET-LOT-A-2',20]]);
  assert.equal(repo.estado(),'ENTREGADO_PARCIAL');
  assert.equal(repo.T.eventos_tms.filter(e=>e.tipo==='RETORNO_ALMACEN').length,2);
  await assert.rejects(()=>retorno(repo,v),/no tiene cajas pendientes/);
  s=await seguimientoTransporte(repo,id,{fecha:HOY});
  assert.ok(!s.alertas.some(a=>a.tipo==='RETORNO_PENDIENTE'));
});

// ---------- Sin vehículo: dividir el viaje ----------
test('Sin vehículo con capacidad: el agente propone dividir y el jefe lo confirma; cada parte sigue su camino con su guía',async()=>{
  const {repo,id,viajes}=await planificado({cajas:500}); // el mayor disponible carga 400
  const v=viajes[0];
  const s0=await seguimientoTransporte(repo,id,{fecha:HOY});
  assert.equal(s0.viajes[0].division.posible,true);
  assert.match(s0.alertas.find(a=>a.tipo==='SIN_VEHICULO').mensaje,/dividir/i);
  assert.deepEqual(s0.viajes[0].division.partes,[{id_vehiculo:'VEH-01',cajas:400},{id_vehiculo:'VEH-02',cajas:100}]);
  const r=await dividirViaje(repo,{id_orden:v.id,fecha:HOY});
  assert.deepEqual(r.viajes.map(h=>[h.numero.slice(-2),h.cajas,h.estado,h.id_viaje_origen]),[['-A',400,'PENDIENTE_PLANIFICAR',v.id],['-B',100,'PENDIENTE_PLANIFICAR',v.id]]);
  assert.equal(repo.T.ordenes_transporte.find(x=>x.id===v.id).estado,'DIVIDIDO');
  assert.equal(r.viajes.reduce((t,h)=>t+h.lineas.reduce((a,l)=>a+l.lotes.reduce((b,x)=>b+x.cajas,0),0),0),500); // no se pierde ni se duplica ninguna caja
  await assert.rejects(()=>dividirViaje(repo,{id_orden:v.id,fecha:HOY}),/ya está dividido/);
  // cada parte se planifica y despacha como un viaje normal
  await confirmarPlan(repo,{id_orden:r.viajes[0].id,id_vehiculo:'VEH-01',fecha:HOY});
  await confirmarPlan(repo,{id_orden:r.viajes[1].id,id_vehiculo:'VEH-02',fecha:HOY});
  const a=await despachar(repo,{id_orden:r.viajes[0].id,fecha:HOY}),b=await despachar(repo,{id_orden:r.viajes[1].id,fecha:HOY});
  assert.notEqual(a.guia.numero,b.guia.numero);
  assert.equal(repo.lotes.find(l=>l.id_lote==='LOT-A').cajas,20); // 520 - 500
  assert.equal(repo.estado(),'DESPACHADO');
  for(const h of r.viajes){
    await registrarLlegada(repo,{id_orden:h.id,hora:'09:00',fecha:HOY});
    await confirmarEntrega(repo,{id_orden:h.id,receptor:'Ana',lineas:[{id_producto:'PRD-001',cajas:h.cajas}],hora:'09:30',fecha:HOY});
  }
  assert.equal(repo.estado(),'ENTREGADO');
  const s=await seguimientoTransporte(repo,id,{fecha:HOY});
  assert.equal(s.indicador.compromisos,2); // entrega partida = 2 compromisos
});

test('Dividir valida: solo sin vehículo suficiente, solo por planificar y solo si la flota alcanza',async()=>{
  const a=await planificado({cajas:100});
  await assert.rejects(()=>dividirViaje(a.repo,{id_orden:a.viajes[0].id,fecha:HOY}),/planifícalo sin dividir/);
  const b=await planificado({cajas:900}); // 400 + 150 = 550 < 900
  const d=proponerDivision({viaje:b.viajes[0],flota:await b.repo.flota(),viajesActivos:[]});
  assert.equal(d.posible,false);assert.match(d.motivo,/faltan 350/);
  await assert.rejects(()=>dividirViaje(b.repo,{id_orden:b.viajes[0].id,fecha:HOY}),/faltan 350/);
  const c=await planificado({cajas:500});
  await confirmarPlan(c.repo,{id_orden:c.viajes[0].id,id_vehiculo:'VEH-01',fecha:HOY}).catch(()=>{});
  await assert.rejects(()=>dividirViaje(c.repo,{id_orden:'00000000-0000-4000-8000-999999999999',fecha:HOY}),/no encontrado/);
});

test('La división reparte lotes sin cortar más de lo necesario y mantiene la promesa de cada parte',async()=>{
  const lotes=[lote('LOT-A','PRD-001',300),lote('LOT-B','PRD-001',300,{vence:'2027-07-01',ubic:'A-02'})];
  const {repo,pedido}=crearRepo({lineas:[{id_producto:'PRD-001',cajas:500}],entregas:[{id_producto:'PRD-001',cajas:500,fecha:HOY,origen:'STOCK'}],lotes,ubicaciones:[{id_ubicacion:'A-01',almacen:'ALM-ATE',capacidad_cajas:600},{id_ubicacion:'A-02',almacen:'ALM-ATE',capacidad_cajas:600}]});
  repo.reservar('LOT-A',300);repo.reservar('LOT-B',200);
  const {orden}=await generarOrden(repo,{id_pedido:pedido.id_pedido,fecha:HOY});
  await confirmarPreparacion(repo,{id_orden:orden.id,lineas:orden.lineas.map(l=>({id_producto:l.id_producto,cajas:l.a_preparar})),fecha:HOY});
  const {viajes}=await recibirCarga(repo,{id_pedido:pedido.id_pedido,fecha:HOY});
  const r=await dividirViaje(repo,{id_orden:viajes[0].id,fecha:HOY});
  assert.deepEqual(r.viajes[0].lineas[0].lotes,[{id_lote:'LOT-A',id_ubicacion:'A-01',cajas:300},{id_lote:'LOT-B',id_ubicacion:'A-02',cajas:100}]);
  assert.deepEqual(r.viajes[1].lineas[0].lotes,[{id_lote:'LOT-B',id_ubicacion:'A-02',cajas:100}]);
  assert.ok(r.viajes.every(h=>h.fecha_prometida===viajes[0].fecha_prometida));
  // el lote B sale en dos viajes: la salida total no excede lo autorizado
  await confirmarPlan(repo,{id_orden:r.viajes[0].id,id_vehiculo:'VEH-01',fecha:HOY});await confirmarPlan(repo,{id_orden:r.viajes[1].id,id_vehiculo:'VEH-02',fecha:HOY});
  await despachar(repo,{id_orden:r.viajes[0].id,fecha:HOY});await despachar(repo,{id_orden:r.viajes[1].id,fecha:HOY});
  assert.equal(repo.lotes.find(l=>l.id_lote==='LOT-B').cajas,100);
  assert.equal(repo.T.cargas_autorizadas[0].estado,'DESPACHADA');
});

// ---------- La confirmación de entrega no llega al ERP ----------
test('Con el ERP disponible, la entrega queda acusada y el pedido avanza',async()=>{
  const {repo,id,v}=await enDestino({cajas:100});
  const e=await confirmarEntrega(repo,{id_orden:v.id,receptor:'Ana',lineas:[{id_producto:'PRD-001',cajas:100}],hora:'09:30',fecha:HOY});
  assert.equal(e.acuse.estado,'RECIBIDO');assert.equal(repo.estado(),'ENTREGADO');
  const ev=repo.T.eventos_tms.find(x=>x.tipo==='ACUSE_ERP');
  assert.deepEqual([ev.origen,ev.destino,ev.estado],['ERP','TMS','RECIBIDO']);
});

test('ERP sin acuse: el pedido NO avanza en el ERP, alerta, reintento sin duplicar y luego recibido',async()=>{
  const {repo,id,v}=await enDestino({cajas:100});
  await simularERP(repo,{disponible:false});
  const e=await confirmarEntrega(repo,{id_orden:v.id,receptor:'Ana',lineas:[{id_producto:'PRD-001',cajas:100}],hora:'09:30',fecha:HOY});
  assert.equal(e.acuse.estado,'NO_RECIBIDO');
  assert.equal(repo.T.ordenes_transporte[0].estado,'ENTREGADO'); // el hecho físico ya ocurrió en el TMS
  assert.equal(repo.estado(),'DESPACHADO'); // pero el ERP no lo sabe: no avanza
  let s=await seguimientoTransporte(repo,id,{fecha:HOY});
  const al=s.alertas.find(a=>a.tipo==='ENTREGA_NO_RECIBIDA_ERP');
  assert.ok(al);assert.equal(al.prioridad,'ALTA');assert.equal(al.evidencia.estado_pedido_en_erp,'DESPACHADO');assert.match(al.mensaje,/no debe facturarse/);
  assert.match(s.siguiente_paso,/ERP/);
  const r1=await reintentarEnvioERP(repo,{id_acuse:e.acuse.id,fecha:HOY}); // sigue caído
  assert.deepEqual([r1.recibido,r1.intentos],[false,2]);assert.equal(repo.estado(),'DESPACHADO');
  await simularERP(repo,{disponible:true});
  const r2=await reintentarEnvioERP(repo,{id_acuse:e.acuse.id,fecha:HOY});
  assert.deepEqual([r2.recibido,r2.intentos],[true,3]);
  assert.equal(repo.estado(),'ENTREGADO');
  assert.equal(repo.T.constancias_entrega.length,1);assert.equal(repo.T.acuses_erp.length,1); // no se duplicó la entrega ni el acuse
  s=await seguimientoTransporte(repo,id,{fecha:HOY});
  assert.ok(!s.alertas.some(a=>a.tipo==='ENTREGA_NO_RECIBIDA_ERP'));
  await assert.rejects(()=>reintentarEnvioERP(repo,{id_acuse:e.acuse.id,fecha:HOY}),/ya fue recibido/);
  assert.deepEqual(repo.T.eventos_tms.map(x=>x.tipo).filter(t=>/ACUSE/.test(t)),['SIN_ACUSE_ERP','SIN_ACUSE_ERP','ACUSE_ERP']);
});

test('Conciliación manual: exige evidencia, deja el pedido al día y cierra el acuse',async()=>{
  const {repo,id,v}=await enDestino({cajas:100});
  await simularERP(repo,{disponible:false});
  const e=await confirmarEntrega(repo,{id_orden:v.id,receptor:'Ana',lineas:[{id_producto:'PRD-001',cajas:100}],hora:'09:30',fecha:HOY});
  for(let i=0;i<3;i++)await reintentarEnvioERP(repo,{id_acuse:e.acuse.id,fecha:HOY});
  const s=await seguimientoTransporte(repo,id,{fecha:HOY});
  assert.match(s.alertas.find(a=>a.tipo==='ENTREGA_NO_RECIBIDA_ERP').mensaje,/Se agotaron los reintentos/);
  await assert.rejects(()=>conciliarManual(repo,{id_acuse:e.acuse.id,evidencia:'ok',fecha:HOY}),/evidencia/);
  const c=await conciliarManual(repo,{id_acuse:e.acuse.id,evidencia:'Registrada a mano en el ERP por Control de existencias, ticket 4412',fecha:HOY});
  assert.equal(c.acuse.estado,'CONCILIADO');assert.equal(repo.estado(),'ENTREGADO');
  await assert.rejects(()=>conciliarManual(repo,{id_acuse:e.acuse.id,evidencia:'otra evidencia distinta',fecha:HOY}),/ya fue recibido o conciliado/);
  const ev=repo.T.eventos_tms.find(x=>x.tipo==='CONCILIACION_MANUAL');
  assert.deepEqual([ev.origen,ev.destino,ev.estado],['TMS','ERP','CONCILIADO']);assert.match(ev.detalle.evidencia,/ticket 4412/);
});

test('Mientras el ERP no acusa, otros hitos del pedido no lo adelantan por su cuenta (p. ej. un retorno)',async()=>{
  const {repo,v}=await enDestino({cajas:100});
  await simularERP(repo,{disponible:false});
  await confirmarEntrega(repo,{id_orden:v.id,receptor:'Ana',lineas:[{id_producto:'PRD-001',cajas:70}],observacion:'30 rechazadas',hora:'09:30',fecha:HOY});
  await retorno(repo,v,{lineas:[{id_producto:'PRD-001',cajas:30}]});
  assert.equal(repo.estado(),'DESPACHADO'); // sigue como lo conoce el ERP
});

// ---------- Ventana de recepción del cliente ----------
test('La ventana de entrega es el horario que el cliente dijo al Agente Comercial: define la ventana y la hora de salida',async()=>{
  const {repo,id,viajes}=await planificado({cajas:100,ventana:{desde:'10:00',hasta:'12:30'}});
  const v=viajes[0];
  assert.deepEqual(v.destino.ventana_cliente,{desde:'10:00',hasta:'12:30'});
  const s0=await seguimientoTransporte(repo,id,{fecha:HOY});
  const p=s0.viajes[0].propuesta;
  assert.deepEqual([p.ventana,p.ventana_origen,p.hora_salida,p.hora_llegada_estimada],['10:00-12:30','CLIENTE','08:30','10:00']); // llega al abrir su ventana
  await confirmarPlan(repo,{id_orden:v.id,id_vehiculo:'VEH-02',fecha:HOY});
  const g=repo.T.ordenes_transporte[0];
  assert.deepEqual([g.ventana,g.hora_salida,g.hora_llegada_estimada],['10:00-12:30','08:30','10:00']);
  await despachar(repo,{id_orden:v.id,fecha:HOY});
  const r=await registrarLlegada(repo,{id_orden:v.id,hora:'12:45',fecha:HOY});
  assert.equal(r.retraso,true); // se mide contra el horario del cliente, no contra uno fijo
});

test('Sin horario del cliente se usa la ventana por defecto (pedidos anteriores a sql/08)',async()=>{
  const {repo,id,viajes}=await planificado({cajas:100});
  assert.equal(viajes[0].destino.ventana_cliente,null);
  const p=(await seguimientoTransporte(repo,id,{fecha:HOY})).viajes[0].propuesta;
  assert.deepEqual([p.ventana,p.ventana_origen,p.hora_salida],['08:00-12:00','DEFECTO','06:30']);
});

test('Una ventana temprana no hace salir antes de la hora base del almacén',async()=>{
  const {repo,id}=await planificado({cajas:100,ventana:{desde:'07:00',hasta:'09:00'}});
  const p=(await seguimientoTransporte(repo,id,{fecha:HOY})).viajes[0].propuesta;
  assert.deepEqual([p.hora_salida,p.hora_llegada_estimada,p.ventana_alcanzable],['06:30','08:00',true]);
});

test('Si la ventana del cliente termina antes de la primera llegada posible, no se planifica: hay que coordinar con él',async()=>{
  const {repo,viajes}=await planificado({cajas:100,ventana:{desde:'06:00',hasta:'07:30'}});
  await assert.rejects(()=>confirmarPlan(repo,{id_orden:viajes[0].id,id_vehiculo:'VEH-02',fecha:HOY}),/otro horario con él/);
  assert.equal(repo.T.ordenes_transporte[0].estado,'PENDIENTE_PLANIFICAR');
});

test('Incidente: la ubicación es obligatoria y queda como última ubicación conocida del viaje',async()=>{
  const {repo,id,v}=await enRuta({cajas:100});
  await assert.rejects(()=>incidente(repo,v,{ubicacion:''}),/dónde está el vehículo/i);
  await assert.rejects(()=>incidente(repo,v,{ubicacion:'',lat:-12.1}),/latitud y longitud juntas/);
  await assert.rejects(()=>incidente(repo,v,{ubicacion:'x',lat:95,lng:10}),/coordenadas no son válidas/);
  await incidente(repo,v,{ubicacion:'Panamericana Sur km 20',lat:-12.27,lng:-76.87});
  const s=await seguimientoTransporte(repo,id,{fecha:HOY});
  const vi=s.viajes.find(x=>x.id===v.id);
  assert.match(vi.ultima_ubicacion.referencia,/Panamericana Sur km 20/);
  assert.equal(vi.ultima_ubicacion.lat,-12.27);
  assert.match(s.alertas.find(a=>a.tipo==='INCIDENTE_EN_RUTA').mensaje,/Panamericana Sur km 20/);
});

test('Reportar ubicación: lecturas inmutables con hora, y la última es la que se muestra',async()=>{
  const {repo,id,v}=await enRuta({cajas:100});
  await assert.rejects(()=>registrarUbicacion(repo,{id_orden:v.id,referencia:'',hora:'07:10',fecha:HOY}),/Indica dónde está/);
  await assert.rejects(()=>registrarUbicacion(repo,{id_orden:v.id,referencia:'Lurín',hora:'7:10',fecha:HOY}),/HH:MM/);
  await registrarUbicacion(repo,{id_orden:v.id,referencia:'Av. Argentina, Callao',hora:'07:10',fecha:HOY});
  await registrarUbicacion(repo,{id_orden:v.id,referencia:'Ovalo Higuereta, Surco',hora:'07:50',fecha:HOY});
  const vi=(await seguimientoTransporte(repo,id,{fecha:HOY})).viajes.find(x=>x.id===v.id);
  assert.equal(vi.ubicaciones.length,2);
  assert.equal(vi.ultima_ubicacion.referencia,'Ovalo Higuereta, Surco');
});

test('Incidente sin estimación: no se inventa la hora; no se puede resolver hasta estimar; luego recalcula',async()=>{
  const {repo,id,v}=await enRuta({cajas:100});
  const r=await incidente(repo,v,{sin_estimacion:true,demora_min:undefined});
  assert.equal(r.sin_estimacion,true);assert.equal(r.eta_prevista,null);assert.equal(r.fuera_de_ventana,null);
  let s=await seguimientoTransporte(repo,id,{fecha:HOY});
  const al=s.alertas.find(a=>a.tipo==='INCIDENTE_EN_RUTA');
  assert.match(al.mensaje,/no se puede estimar/i);assert.equal(al.evidencia.sin_estimacion,true);
  await assert.rejects(()=>resolverIncidente(repo,{id_incidente:r.incidente.id,opcion:'CONTINUAR',fecha:HOY}),/Aún no hay una estimación/);
  await assert.rejects(()=>estimarIncidente(repo,{id_incidente:r.incidente.id,demora_min:-1,fecha:HOY}),/entre 0 y 480/);
  const e=await estimarIncidente(repo,{id_incidente:r.incidente.id,demora_min:90,fecha:HOY});
  assert.equal(e.eta_prevista,'09:30');
  s=await seguimientoTransporte(repo,id,{fecha:HOY});
  assert.doesNotMatch(s.alertas.find(a=>a.tipo==='INCIDENTE_EN_RUTA').mensaje,/no se puede estimar/i);
  await resolverIncidente(repo,{id_incidente:r.incidente.id,opcion:'CONTINUAR',fecha:HOY});
});

test('Incidente sin estimación con vehículo inoperable: sí se acepta (no exige demora) pero estimar exige > 0',async()=>{
  const {repo,v}=await enRuta({cajas:100});
  const r=await incidente(repo,v,{tipo:'AVERIA',inoperable:true,sin_estimacion:true,demora_min:undefined});
  await assert.rejects(()=>estimarIncidente(repo,{id_incidente:r.incidente.id,demora_min:0,fecha:HOY}),/reemplazo/);
});

const T0=Date.parse('2026-12-11T12:00:00Z'); // 07:00 en Lima

test('GPS del celular: guarda la posición con hora fijada por el servidor y precisión',async()=>{
  const {repo,id,v}=await enRuta({cajas:100});
  const r=await registrarPosicionGps(repo,{id_orden:v.id,lat:-12.0464,lng:-77.0428,precision_m:12.4,fecha:HOY,ahora:T0});
  assert.equal(r.omitida,false);
  const vi=(await seguimientoTransporte(repo,id,{fecha:HOY,ahora:T0+60000})).viajes.find(x=>x.id===v.id);
  assert.equal(vi.ultima_ubicacion.lat,-12.0464);assert.equal(vi.ultima_ubicacion.hora,'07:00');assert.equal(vi.ultima_ubicacion.precision_m,12);
  assert.equal(vi.ultima_ubicacion.fuente,'GPS');assert.equal(vi.gps.activo,true);assert.equal(vi.gps.sin_senal,false);
});

test('GPS: valida coordenadas y solo acepta viajes en ruta',async()=>{
  const {repo,v}=await enRuta({cajas:100});
  for(const [la,lo] of [[undefined,-77],[-12,''],['x',1],[91,0],[0,181]])
    await assert.rejects(()=>registrarPosicionGps(repo,{id_orden:v.id,lat:la,lng:lo,fecha:HOY,ahora:T0}),/coordenadas no son válidas/);
  await assert.rejects(()=>registrarPosicionGps(repo,{id_orden:v.id,lat:-12,lng:-77,precision_m:-1,fecha:HOY,ahora:T0}),/precisión/);
  const p=await planificado({cajas:100}); // planificado, aún no salió
  await assert.rejects(()=>registrarPosicionGps(p.repo,{id_orden:p.viajes[0].id,lat:-12,lng:-77,fecha:HOY,ahora:T0}),/en ruta/);
});

test('GPS: descarta envíos demasiado seguidos o del mismo punto, pero acepta si se movió',async()=>{
  const {repo,id,v}=await enRuta({cajas:100});
  const g=(la,lo,dt)=>registrarPosicionGps(repo,{id_orden:v.id,lat:la,lng:lo,fecha:HOY,ahora:T0+dt*1000});
  assert.equal((await g(-12.0464,-77.0428,0)).omitida,false);
  assert.equal((await g(-12.0500,-77.0500,GPS.min_intervalo_s-1)).omitida,true);   // muy seguido
  assert.equal((await g(-12.04641,-77.04281,20)).omitida,true);                   // mismo punto (~1 m)
  assert.equal((await g(-12.0500,-77.0500,20)).omitida,false);                    // se movió ~900 m
  assert.equal((await g(-12.0500,-77.0500,20+GPS.mismo_punto_s+1)).omitida,false); // latido: mismo punto pero pasó el minuto
  const vi=(await seguimientoTransporte(repo,id,{fecha:HOY,ahora:T0+200000})).viajes.find(x=>x.id===v.id);
  assert.equal(vi.ubicaciones.length,3);
});

test('GPS: sin señal por más de 5 min genera alerta al jefe de transporte; con señal no',async()=>{
  const {repo,id,v}=await enRuta({cajas:100});
  await registrarPosicionGps(repo,{id_orden:v.id,lat:-12.0464,lng:-77.0428,fecha:HOY,ahora:T0});
  let s=await seguimientoTransporte(repo,id,{fecha:HOY,ahora:T0+(GPS.sin_senal_min-1)*60000});
  assert.equal(s.alertas.some(a=>a.tipo==='SIN_SENAL_GPS'),false);
  s=await seguimientoTransporte(repo,id,{fecha:HOY,ahora:T0+(GPS.sin_senal_min+1)*60000});
  const al=s.alertas.find(a=>a.tipo==='SIN_SENAL_GPS');
  assert.ok(al);assert.match(al.responsable,/Jefe de transporte/);assert.equal(al.evidencia.minutos_sin_senal,GPS.sin_senal_min+1);
  assert.match(al.mensaje,/no asume que el vehículo está detenido/);
});

test('Sin GPS (solo reportes manuales) no hay alerta de señal: nunca se esperó señal',async()=>{
  const {repo,id,v}=await enRuta({cajas:100});
  await registrarUbicacion(repo,{id_orden:v.id,referencia:'Lurín',hora:'07:10',fecha:HOY});
  const s=await seguimientoTransporte(repo,id,{fecha:HOY,ahora:T0+3600000});
  assert.equal(s.alertas.some(a=>a.tipo==='SIN_SENAL_GPS'),false);
  assert.equal(s.viajes.find(x=>x.id===v.id).gps.activo,false);
});

test('GPS simulado se marca como tal',async()=>{
  const {repo,id,v}=await enRuta({cajas:100});
  await registrarPosicionGps(repo,{id_orden:v.id,lat:-12.2,lng:-76.9,simulado:true,fecha:HOY,ahora:T0});
  const vi=(await seguimientoTransporte(repo,id,{fecha:HOY,ahora:T0}) ).viajes.find(x=>x.id===v.id);
  assert.equal(vi.ultima_ubicacion.fuente,'GPS_SIMULADO');assert.equal(vi.gps.simulado,true);
});

// Servicios de ruta simulados: los tests no llaman a internet.
const rutaFalsa=(minutos=40,{ubica=true,falla=false}={})=>{const llamadas={ubicar:0,ruta:0};return {llamadas,
  ubicarDestino:async()=>{llamadas.ubicar++;return ubica?{lat:-12.0433,lng:-76.9733,consulta:'Ate, Lima, Perú',nivel:'DISTRITO'}:null;},
  rutaPorCalles:async()=>{llamadas.ruta++;return falla?null:{minutos,km:18.4};}};};

test('GPS + ruta: estima el tiempo restante por calles y lo muestra en el viaje',async()=>{
  const {repo,id,v}=await enRuta({cajas:100});const ruta=rutaFalsa(40);
  const r=await registrarPosicionGps(repo,{id_orden:v.id,lat:-12.279,lng:-76.87,fecha:HOY,ahora:T0,ruta});
  assert.equal(r.eta.minutos,40);assert.equal(r.eta.hora_llegada,'07:40');assert.equal(r.eta.destino_aproximado,true);
  const vi=(await seguimientoTransporte(repo,id,{fecha:HOY,ahora:T0+1000})).viajes.find(x=>x.id===v.id);
  assert.equal(vi.gps.eta.minutos,40);assert.equal(vi.gps.eta.km,18.4);
});

test('GPS + ruta: consulta la ruta como máximo una vez por minuto y ubica el destino una sola vez',async()=>{
  const {repo,v}=await enRuta({cajas:100});const ruta=rutaFalsa(40);
  const g=(la,dt)=>registrarPosicionGps(repo,{id_orden:v.id,lat:la,lng:-76.87,fecha:HOY,ahora:T0+dt*1000,ruta});
  await g(-12.279,0);await g(-12.270,20);await g(-12.260,40);
  assert.equal(ruta.llamadas.ruta,1);assert.equal(ruta.llamadas.ubicar,1);
  await g(-12.250,61);
  assert.equal(ruta.llamadas.ruta,2);assert.equal(ruta.llamadas.ubicar,1); // destino ya guardado
});

test('GPS + ruta: si el servicio falla, la posición se guarda igual y se conserva la última estimación',async()=>{
  const {repo,id,v}=await enRuta({cajas:100});
  await registrarPosicionGps(repo,{id_orden:v.id,lat:-12.279,lng:-76.87,fecha:HOY,ahora:T0,ruta:rutaFalsa(40)});
  const r=await registrarPosicionGps(repo,{id_orden:v.id,lat:-12.2,lng:-76.9,fecha:HOY,ahora:T0+90000,ruta:rutaFalsa(0,{falla:true})});
  assert.equal(r.omitida,false);assert.equal(r.eta.minutos,40);
  const sin=await enRuta({cajas:100});
  const r2=await registrarPosicionGps(sin.repo,{id_orden:sin.v.id,lat:-12.2,lng:-76.9,fecha:HOY,ahora:T0,ruta:rutaFalsa(0,{ubica:false})});
  assert.equal(r2.omitida,false);assert.equal(r2.eta,null);
  const r3=await registrarPosicionGps((await enRuta({cajas:100})).repo,{id_orden:'x',lat:0,lng:0,ahora:T0,ruta:rutaFalsa()}).catch(e=>e);
  assert.ok(r3 instanceof Error);
});

test('GPS + ruta: avisa si por la ruta llegaría fuera de la ventana del cliente (solo viajes de hoy)',async()=>{
  const {repo,id,v}=await enRuta({cajas:100});
  const ahora=Date.parse(HOY+'T15:00:00Z'); // 10:00 en Lima, el día del viaje
  await registrarPosicionGps(repo,{id_orden:v.id,lat:-12.279,lng:-76.87,fecha:HOY,ahora,ruta:rutaFalsa(150)}); // llegaría 12:30; ventana 08:00-12:00
  let s=await seguimientoTransporte(repo,id,{fecha:HOY,ahora});
  assert.equal(s.viajes.find(x=>x.id===v.id).gps.eta.hora_llegada,'12:30');
  const al=s.alertas.find(a=>a.tipo==='LLEGADA_FUERA_DE_VENTANA');
  assert.ok(al);assert.equal(al.prioridad,'ALTA');assert.match(al.mensaje,/no promete hora/);
  // Otro día (el reloj real no corresponde al viaje): no se compara con la ventana.
  s=await seguimientoTransporte(repo,id,{fecha:HOY,ahora:ahora-86400000*3});
  assert.equal(s.alertas.some(a=>a.tipo==='LLEGADA_FUERA_DE_VENTANA'),false);
  // Una ruta que cabe en la ventana no alerta.
  const ok=await enRuta({cajas:100});
  await registrarPosicionGps(ok.repo,{id_orden:ok.v.id,lat:-12.279,lng:-76.87,fecha:HOY,ahora,ruta:rutaFalsa(30)});
  assert.equal((await seguimientoTransporte(ok.repo,ok.id,{fecha:HOY,ahora})).alertas.some(a=>a.tipo==='LLEGADA_FUERA_DE_VENTANA'),false);
});
