// AGENTE DE ALMACÉN (WMS) · GE703 S11.
// Orden de preparación (ERP → WMS) → recibir → ubicar → preparar → confirmar (WMS → ERP) → carga autorizada (WMS → TMS).
// Aquí NO hay IA ni SQL: cada paso valida con reglas, escribe en la bitácora de integración y deja la decisión humana a quien
// corresponde (S5 lámina 26 y S11 «Alertas, agentes y límites»): el agente consulta, valida, recomienda y escala; no libera lotes
// de Calidad, no cambia la promesa al cliente y no ajusta inventario. El acceso a datos se inyecta (repo): en producción es
// PostgreSQL (almacen-db.js) y en las pruebas, una copia en memoria. Todo es genérico: cualquier pedido, producto o cantidad.
import {falla} from './http.js';
import {fechaLimaHoy,fechaValida} from './rules.js';

export const ACTORES={erp:'ERP',wms:'Agente de Almacén',operario:'Operario de almacén',calidad:'Calidad (QM)',jefatura:'Jefatura Comercial',cliente:'Cliente',comercial:'Agente Comercial',tms:'Transporte (TMS)',jefeTransporte:'Jefe de transporte',conductor:'Conductor'};
// Motivos con los que el operario justifica una cantidad menor a la indicada (S11: «confirmación y excepción»).
export const MOTIVOS_FALTANTE={DANADA:'Cajas dañadas',NO_ENCONTRADA:'Cajas no encontradas en la ubicación',DIFERENCIA_CONTEO:'Diferencia de conteo',LOTE_RETENIDO:'Lote retenido en el almacén',OTRO:'Otro (detallar)'};
// Pedidos del Agente Comercial que el almacén puede atender. Un pedido ya PREPARADO no admite otra orden.
const ESTADOS_ATENDIBLES=['REGISTRADO','PROGRAMADO_CONDICIONAL','EN_PREPARACION','PREPARADO_PARCIAL','DESPACHADO_PARCIAL','ENTREGADO_PARCIAL'];
const ESTADOS_FALTANTE_ABIERTO=['ABIERTO','APROBADO_JEFATURA'];

const f10=f=>typeof f==='string'?f.slice(0,10):new Date(f).toISOString().slice(0,10);
const entero=(v,nombre,min=0,max=100000)=>{const n=Number(v);if(!Number.isInteger(n)||n<min||n>max)falla(`${nombre} debe ser un número entero entre ${min} y ${max}.`);return n;};
const suma=(xs,f=x=>x)=>xs.reduce((t,x)=>t+Number(f(x)),0);
const corto=id=>String(id).slice(0,4).toUpperCase();
function sumarDias(iso,n){const d=new Date(iso+'T12:00:00Z');d.setUTCDate(d.getUTCDate()+n);return d.toISOString().slice(0,10);}

// ---------- cálculo de la situación del pedido (puro) ----------
const poLote=(filas,campo)=>{const m=new Map();for(const f of filas||[])for(const l of f.lineas||[])for(const t of l.lotes||[])m.set(t.id_lote,(m.get(t.id_lote)||0)+Number(t[campo]||0));return m;};
const ubicacionDe=(inv,id)=>inv.lotes.find(l=>l.id_lote===id)?.id_ubicacion||null;

/** Qué se puede preparar AHORA: lotes reservados al pedido que siguen liberados por Calidad, vigentes y ubicados, menos lo ya preparado. */
export function situacion({pedido,reservas,produccion,datos,inv,hoy}){
  const preparadoLote=poLote(datos.confirmaciones,'preparadas');
  const autorizadoLote=poLote(datos.cargas,'cajas');
  // Lo que ya salió del almacén (despachado por Transporte) deja de ser trabajo de preparación: la reserva baja a la vez que el stock físico.
  const despachadoLote=poLote(datos.cargas,'despachadas');
  const preparadoPendiente=new Map([...preparadoLote].map(([l,n])=>[l,n-(despachadoLote.get(l)||0)]));
  const productoDe=new Map(reservas.map(r=>[r.id_lote,r.id_producto]));
  for(const l of inv.lotes)productoDe.set(l.id_lote,l.id_producto);
  const vigentes=reservas.filter(r=>r.calidad==='LIBERADO'&&f10(r.fecha_vencimiento)>hoy);
  const tareas=[],sinUbicar=[];
  for(const r of vigentes){
    const pendiente=Number(r.cajas)-(preparadoPendiente.get(r.id_lote)||0);
    if(pendiente<=0)continue;
    const ubic=ubicacionDe(inv,r.id_lote);
    if(!ubic){sinUbicar.push({id_lote:r.id_lote,id_producto:r.id_producto,cajas:pendiente});continue;}
    tareas.push({id_producto:r.id_producto,id_lote:r.id_lote,id_ubicacion:ubic,cajas:pendiente,fecha_vencimiento:f10(r.fecha_vencimiento)});
  }
  const noVigentes=reservas.filter(r=>!(r.calidad==='LIBERADO'&&f10(r.fecha_vencimiento)>hoy)&&Number(r.cajas)>(preparadoPendiente.get(r.id_lote)||0));
  const productos=[...new Set([...pedido.lineas.map(l=>l.id_producto)])];
  const resumen=productos.map(id=>{
    const solicitadas=suma(pedido.lineas.filter(l=>l.id_producto===id),l=>l.cajas);
    const preparadas=suma([...preparadoLote].filter(([lote])=>productoDe.get(lote)===id),([,n])=>n);
    const autorizadas=suma([...autorizadoLote].filter(([lote])=>productoDe.get(lote)===id),([,n])=>n);
    return {id_producto:id,solicitadas,
      por_preparar:suma(tareas.filter(t=>t.id_producto===id),t=>t.cajas),
      sin_ubicar:suma(sinUbicar.filter(t=>t.id_producto===id),t=>t.cajas),
      en_produccion:suma(produccion.filter(p=>p.id_producto===id),p=>p.cajas),
      preparadas,autorizadas,faltan:Math.max(0,solicitadas-autorizadas)};
  });
  return {tareas,sinUbicar,noVigentes,resumen,preparadoLote,preparadoPendiente,autorizadoLote,despachadoLote,productoDe};
}

/** Reparte lo realmente preparado entre las tareas del producto, en el orden de la orden (primero vence, primero sale). */
export function repartirEnTareas(tareas,preparadas){
  let resto=preparadas;
  return tareas.map(t=>{const p=Math.min(resto,t.cajas);resto-=p;return {id_lote:t.id_lote,id_ubicacion:t.id_ubicacion,indicadas:t.cajas,preparadas:p};});
}

/** Lo preparado que todavía no viajó en una carga autorizada, por producto y lote. */
export function cargaPendiente(confirmaciones,cargas,productoDe){
  const prep=poLote(confirmaciones,'preparadas'),aut=poLote(cargas,'cajas');
  const ubic=new Map();
  for(const c of confirmaciones)for(const l of c.lineas)for(const t of l.lotes)ubic.set(t.id_lote,t.id_ubicacion);
  const porProducto=new Map();
  for(const [lote,n] of prep){
    const libre=n-(aut.get(lote)||0);if(libre<=0)continue;
    const id=productoDe.get(lote);
    if(!porProducto.has(id))porProducto.set(id,[]);
    porProducto.get(id).push({id_lote:lote,id_ubicacion:ubic.get(lote),cajas:libre});
  }
  return [...porProducto].map(([id_producto,lotes])=>({id_producto,cajas:suma(lotes,l=>l.cajas),lotes}));
}

/** Un estado por hito (S11, trazabilidad): preparar, despachar y entregar son eventos distintos. Se deduce de lo que dicen las cargas. */
export function estadoLogistico(total,cargas){
  const lotes=cargas.flatMap(c=>(c.lineas||[]).flatMap(l=>l.lotes||[]));
  const aut=suma(lotes,t=>t.cajas),desp=suma(lotes,t=>t.despachadas||0),ent=suma(lotes,t=>t.entregadas||0),dev=suma(lotes,t=>t.devueltas||0);
  const enCamino=desp-dev; // lo devuelto al almacén ya no está despachado
  if(ent>=total)return 'ENTREGADO';
  if(ent>0)return 'ENTREGADO_PARCIAL';
  if(dev>0&&enCamino<=0)return 'ENTREGA_FALLIDA';
  if(enCamino>=total)return 'DESPACHADO';
  if(enCamino>0)return 'DESPACHADO_PARCIAL';
  return aut>=total?'PREPARADO':'PREPARADO_PARCIAL';
}

// ---------- iniciativa del agente: proponer ubicación y alertar (puro; las personas deciden) ----------
export const UMBRAL_POR_VENCER_DIAS=30;
export const RESPONSABLES={almacen:'Jefatura de almacén',existencias:'Control de existencias',calidad:ACTORES.calidad,comercial:`${ACTORES.jefatura} y Planeamiento`};
const diasEntre=(a,b)=>Math.round((Date.parse(b+'T12:00:00Z')-Date.parse(a+'T12:00:00Z'))/86400000);

/** Putaway: sugiere dónde ubicar un lote (mismo almacén, con capacidad; primero donde ya hay ese producto, luego el mejor ajuste). Null si no hay espacio. */
export function proponerUbicacion(lote,inv){
  const ocupadas=id=>suma(inv.lotes.filter(l=>l.id_ubicacion===id&&l.id_lote!==lote.id_lote),l=>l.cajas);
  const cand=inv.ubicaciones.filter(u=>u.almacen===lote.almacen)
    .map(u=>({id:u.id_ubicacion,sobra:Number(u.capacidad_cajas)-ocupadas(u.id_ubicacion)-Number(lote.cajas),
      mismo:inv.lotes.some(l=>l.id_ubicacion===u.id_ubicacion&&l.id_producto===lote.id_producto&&l.id_lote!==lote.id_lote)}))
    .filter(c=>c.sobra>=0)
    .sort((a,b)=>(Number(b.mismo)-Number(a.mismo))||(a.sobra-b.sobra)||a.id.localeCompare(b.id));
  return cand.length?{id_ubicacion:cand[0].id,motivo:cand[0].mismo?'agrupa el producto con lo que ya hay allí':'mejor ajuste de capacidad'}:null;
}

/** Avisos que el agente levanta solo, con la forma de la S11: evento, evidencia, prioridad, plazo y responsable. No cambian nada: avisan y escalan. */
export function alertasAlmacen(ctx,s=situacion(ctx)){
  const {pedido,reservas,produccion,datos,inv,hoy}=ctx;const out=[];
  const prometida=(pedido.entregas||[]).map(e=>f10(e.fecha)).sort()[0]||null;
    for(const r of reservas){
    const pend=Number(r.cajas)-(s.preparadoPendiente.get(r.id_lote)||0),v=f10(r.fecha_vencimiento);
    if(pend<=0||r.calidad!=='LIBERADO'||v<=hoy)continue;
    const dias=diasEntre(hoy,v);
    if(dias<=UMBRAL_POR_VENCER_DIAS)out.push({tipo:'LOTE_POR_VENCER',prioridad:dias<=7?'ALTA':'MEDIA',plazo:v,responsable:RESPONSABLES.almacen,
      evidencia:{id_lote:r.id_lote,cajas:pend,fecha_vencimiento:v,dias},mensaje:`El lote ${r.id_lote} (${pend} cajas reservadas) vence en ${dias} día(s). Prepararlo primero o revisar con Comercial.`});
  }
  if(pedido.estado!=='PREPARADO'&&!datos.faltantes.length){
    // Cobertura por fecha: para cada fecha de entrega, lo acumulado que se debe entregar frente a lo ya preparado, lo listo para preparar
    // y la producción que llega a tiempo. Una producción planificada que llega antes de su entrega NO es riesgo.
    const hayEntregas=(pedido.entregas||[]).some(e=>e.id_producto&&e.fecha);
    for(const r of s.resumen){
      const entregas=(hayEntregas?pedido.entregas.filter(e=>e.id_producto===r.id_producto):[{cajas:r.solicitadas,fecha:prometida||hoy}])
        .map(e=>({cajas:Number(e.cajas),fecha:f10(e.fecha)})).sort((x,y)=>x.fecha.localeCompare(y.fecha));
      let requerido=0;
      for(const e of entregas){
        requerido+=e.cajas;
        const aTiempo=suma(produccion.filter(p=>p.id_producto===r.id_producto&&f10(p.fecha_disponibilidad)<=e.fecha),p=>p.cajas);
        const cubierto=r.preparadas+r.por_preparar+r.sin_ubicar+aTiempo;
        if(cubierto>=requerido)continue;
        const tarde=produccion.filter(p=>p.id_producto===r.id_producto&&f10(p.fecha_disponibilidad)>e.fecha);
        const causas=[];
        if(tarde.length)causas.push(`${suma(tarde,p=>p.cajas)} cajas de producción llegan después (${[...new Set(tarde.map(p=>f10(p.fecha_disponibilidad)))].join(', ')})`);
        if(!tarde.length)causas.push('no hay stock liberado ni producción planificada que alcance');
        out.push({tipo:'RIESGO_FALTANTE',prioridad:e.fecha<=sumarDias(hoy,1)?'ALTA':'MEDIA',plazo:e.fecha,responsable:RESPONSABLES.comercial,
          evidencia:{id_producto:r.id_producto,fecha_entrega:e.fecha,requeridas_a_esa_fecha:requerido,cubiertas:cubierto,por_preparar:r.por_preparar,sin_ubicar:r.sin_ubicar,en_produccion:r.en_produccion},
          mensaje:`Para el ${e.fecha} se deben tener ${requerido} cajas de ${r.id_producto} y solo se cubren ${cubierto}: faltan ${requerido-cubierto} (${causas.join('; ')}). Avisar a Comercial y Planeamiento antes de preparar.`});
        break;
      }
    }
  }
  for(const p of produccion.filter(x=>x.estado==='RECIBIDA')){
    const rec=datos.recepciones.find(x=>Number(x.id_asignacion)===Number(p.id_asignacion));
    const dias=rec?diasEntre(f10(rec.fecha),hoy):0;
    if(dias>=1)out.push({tipo:'CALIDAD_PENDIENTE',prioridad:dias>=3?'ALTA':'MEDIA',plazo:hoy,responsable:RESPONSABLES.calidad,
      evidencia:{id_lote:rec.id_lote,cajas:p.cajas,dias_en_inspeccion:dias},mensaje:`El lote ${rec.id_lote} lleva ${dias} día(s) en inspección y frena ${p.cajas} cajas del pedido.`});
  }
  for(const l of inv.lotes.filter(x=>!x.id_ubicacion&&x.calidad!=='BLOQUEADO'&&Number(x.cajas)>0)){
    if(!proponerUbicacion(l,inv))out.push({tipo:'SIN_CAPACIDAD',prioridad:'ALTA',plazo:hoy,responsable:RESPONSABLES.almacen,
      evidencia:{id_lote:l.id_lote,almacen:l.almacen,cajas:l.cajas},mensaje:`No hay ubicación con capacidad en ${l.almacen} para el lote ${l.id_lote} (${l.cajas} cajas).`});
  }
  const orden={ALTA:0,MEDIA:1,BAJA:2};
  return out.sort((a,b)=>orden[a.prioridad]-orden[b.prioridad]||String(a.plazo).localeCompare(String(b.plazo)));
}

// ---------- carga y bitácora ----------
async function cargar(repo,id,{fecha}={}){
  const pedido=await repo.pedido(id);
  if(!pedido)falla('Pedido no encontrado.',404);
  // En secuencia: todas las consultas comparten una sola conexión y transacción.
  const datos=await repo.datos(id),reservas=await repo.reservas(id),produccion=await repo.produccion(id),inv=await repo.inventario();
  return {pedido,datos,reservas,produccion,inv,hoy:fecha||fechaLimaHoy()};
}
async function evento(repo,hoy,e){
  if(e.clave){const previo=await repo.eventoPorClave(e.clave);if(previo)return previo;}
  return repo.insertar('eventos_wms',{id_pedido:e.id_pedido??null,id_orden:e.id_orden??null,tipo:e.tipo,origen:e.origen,destino:e.destino,
    version:e.version??1,estado:e.estado,resultado:e.resultado,actor:e.actor,detalle:e.detalle??null,clave:e.clave??null,fecha_sim:hoy});
}
const totalPedido=pedido=>suma(pedido.lineas,l=>l.cajas);

// ---------- 1 · Orden de preparación: ERP → WMS ----------
export async function generarOrden(repo,{id_pedido,fecha}={}){
  const ctx=await cargar(repo,id_pedido,{fecha});const {pedido,datos,hoy}=ctx;
  if(!ESTADOS_ATENDIBLES.includes(pedido.estado))falla(pedido.estado==='PREPARADO'?'Todo el pedido ya fue preparado y autorizado.':`El pedido está en estado ${pedido.estado}; el almacén no puede prepararlo.`,409);
  const abierta=datos.ordenes.find(o=>o.estado==='PENDIENTE_PREPARAR');
  if(abierta)return {orden:abierta,ya_existia:true};
  if(datos.faltantes.some(f=>ESTADOS_FALTANTE_ABIERTO.includes(f.estado)))falla('Hay un faltante pendiente de decisión (Jefatura Comercial y cliente). No se genera otra orden hasta resolverlo.',409);
  const s=situacion({...ctx,});
  if(!s.tareas.length){
    if(s.sinUbicar.length)falla(`No hay cajas listas: primero ubica los lotes ${[...new Set(s.sinUbicar.map(t=>t.id_lote))].join(', ')}.`,409);
    if(s.noVigentes.length)falla(`Los lotes reservados ${[...new Set(s.noVigentes.map(r=>r.id_lote))].join(', ')} ya no están liberados o vigentes; el pedido requiere gestión manual con Calidad y Ventas.`,409);
    if(ctx.produccion.length)falla('Las cajas restantes dependen de producción: recibe la producción y espera la liberación de Calidad.',409);
    falla('No hay cajas pendientes de preparar.',409);
  }
  const version=(datos.ordenes.reduce((m,o)=>Math.max(m,Number(o.version)),0))+1;
  const numero=`OPR-${corto(id_pedido)}-${version}`;
  const lineas=s.resumen.filter(r=>r.por_preparar>0).map(r=>({id_producto:r.id_producto,solicitadas:r.solicitadas,a_preparar:r.por_preparar}));
  const prometida=(pedido.entregas||[]).map(e=>f10(e.fecha)).sort()[0]||null;
  const orden=await repo.insertar('ordenes_preparacion',{numero,id_pedido,version,clave:`ORDEN:${id_pedido}:v${version}`,estado:'PENDIENTE_PREPARAR',lineas,tareas:s.tareas,
    destino:pedido.cliente?{cliente:pedido.cliente.razon_social,direccion:pedido.cliente.direccion,distrito:pedido.cliente.distrito}:null,fecha_prometida:prometida,fecha:hoy});
  // Con cajas ya autorizadas el pedido conserva «Preparado parcial»: abrir otra orden no borra ese avance.
  if(!datos.cargas.length)await repo.setEstadoPedido(id_pedido,'EN_PREPARACION');
  await evento(repo,hoy,{id_pedido,id_orden:orden.id,tipo:'SOLICITAR_PREPARACION',origen:'ERP',destino:'WMS',version,estado:'ACEPTADA',actor:ACTORES.erp,
    resultado:`Orden ${numero}: ${suma(s.tareas,t=>t.cajas)} cajas en ${s.tareas.length} tarea(s) de picking`,clave:`ORDEN:${id_pedido}:v${version}`,
    detalle:{lineas,tareas:s.tareas,fecha_prometida:prometida}});
  return {orden,ya_existia:false};
}

// ---------- 2 · Recibir producción (el almacén registra las cajas y su estado) ----------
export async function recibirProduccion(repo,{id_pedido,id_asignacion,fecha_vencimiento,cajas_recibidas,fecha}={}){
  const ctx=await cargar(repo,id_pedido,{fecha});const {hoy}=ctx;
  const a=ctx.produccion.find(p=>Number(p.id_asignacion)===Number(id_asignacion));
  if(!a)falla('Esa asignación de producción no pertenece al pedido.',404);
  const clave=`RECIBIR:${a.id_asignacion}`;
  const previo=await repo.eventoPorClave(clave);
  if(previo)return {ya_procesado:true,evento:previo};
  if(a.estado!=='CONDICIONAL')falla('Esta producción ya fue recibida.',409);
  if(f10(a.fecha_disponibilidad)>hoy)falla(`La producción ${a.id_plan} estará disponible el ${f10(a.fecha_disponibilidad)}; aún no se puede recibir.`,409);
  if(!fechaValida(fecha_vencimiento))falla('Registra la fecha de vencimiento del lote recibido (AAAA-MM-DD): ningún lote entra sin vencimiento ni estado.');
  if(fecha_vencimiento<=hoy)falla('El lote ya estaría vencido; no se puede recibir.');
  const id_lote=`LOT-${a.id_plan}-${a.id_asignacion}`;
  const almacen=a.tipo==='FRESCA'?'ALM-FRIO':'ALM-ATE';
  // Lo contado puede diferir de lo planificado: el lote entra con lo realmente recibido y la diferencia se escala (el agente no ajusta inventario).
  const esperadas=Number(a.cajas);
  const recibidas=cajas_recibidas===undefined||cajas_recibidas===null||cajas_recibidas===''?esperadas:entero(cajas_recibidas,'Cajas recibidas',1);
  const diferencia=recibidas-esperadas;
  await repo.crearLote({id_lote,id_producto:a.id_producto,almacen,cajas:recibidas,calidad:'EN_INSPECCION',fecha_vencimiento});
  await repo.marcarAsignacion(a.id_asignacion,'RECIBIDA');
  // A la reserva del pedido solo va lo planificado: un sobrante queda como stock libre del lote.
  const recepcion=await repo.insertar('recepciones_wms',{id_pedido,id_asignacion:a.id_asignacion,id_plan:a.id_plan,id_lote,id_producto:a.id_producto,cajas:Math.min(recibidas,esperadas),
    fecha_vencimiento,estado_calidad:'EN_INSPECCION',registrada_por:ACTORES.operario,fecha:hoy});
  await evento(repo,hoy,{id_pedido,tipo:'RECEPCION_REGISTRADA',origen:'WMS',destino:'ERP',estado:diferencia?'CON_DIFERENCIA':'EN_INSPECCION',actor:ACTORES.operario,clave,
    resultado:`Lote ${id_lote}: ${recibidas} de ${esperadas} cajas de ${a.id_producto} recibidas de ${a.id_plan}; en inspección hasta la decisión de Calidad`,detalle:{id_lote,almacen,fecha_vencimiento,esperadas,recibidas,diferencia}});
  let alerta=null;
  if(diferencia){
    alerta=await evento(repo,hoy,{id_pedido,tipo:'ALERTA_RECEPCION',origen:'WMS',destino:'CONTROL_EXISTENCIAS',estado:'ESCALADA',actor:ACTORES.wms,clave:`RECEP_DIF:${a.id_asignacion}`,
      resultado:`Recepción ${id_lote}: ${diferencia<0?`faltan ${-diferencia}`:`sobran ${diferencia}`} cajas respecto del plan ${a.id_plan} (${esperadas} esperadas). Investiga ${RESPONSABLES.existencias}; el agente no ajusta inventario.`,
      detalle:{prioridad:diferencia<0?'ALTA':'MEDIA',plazo:hoy,responsable:RESPONSABLES.existencias,evidencia:{id_lote,id_plan:a.id_plan,esperadas,recibidas,diferencia},
        efecto_pedido:diferencia<0?`El pedido queda con ${-diferencia} cajas menos de producción: revisar la promesa con ${RESPONSABLES.comercial}.`:null}});
  }
  return {recepcion,lote:id_lote,diferencia,alerta};
}

// ---------- 3 · Decisión de Calidad (humano): el agente NO libera producto en inspección ----------
export async function decidirCalidad(repo,{id_lote,decision,comentario,fecha}={}){
  const hoy=fecha||fechaLimaHoy();
  if(!['LIBERAR','BLOQUEAR'].includes(decision))falla('Decisión de Calidad inválida.');
  const lote=await repo.lote(id_lote);
  if(!lote)falla('Lote no encontrado.',404);
  if(lote.calidad!=='EN_INSPECCION')falla(`El lote ${id_lote} ya tiene decisión de Calidad (${lote.calidad}).`,409);
  if(decision==='BLOQUEAR'&&!String(comentario||'').trim())falla('Indica el motivo del bloqueo.');
  const recepcion=await repo.recepcionDeLote(id_lote);
  if(decision==='LIBERAR'){
    await repo.cambiarCalidadLote(id_lote,'LIBERADO');
    // La producción liberada deja de ser «plan» y pasa a ser stock físico reservado a ese pedido: la disponibilidad de los demás no cambia.
    if(recepcion)await repo.convertirAsignacionEnReserva({id_asignacion:recepcion.id_asignacion,id_pedido:recepcion.id_pedido,id_lote,id_plan:recepcion.id_plan,cajas:Number(recepcion.cajas)});
  }else await repo.cambiarCalidadLote(id_lote,'BLOQUEADO');
  const e=await evento(repo,hoy,{id_pedido:recepcion?.id_pedido??null,tipo:'DECISION_CALIDAD',origen:'CALIDAD',destino:'WMS',estado:decision==='LIBERAR'?'LIBERADO':'BLOQUEADO',actor:ACTORES.calidad,
    clave:`CALIDAD:${id_lote}`,resultado:decision==='LIBERAR'?`Lote ${id_lote} liberado por Calidad`:`Lote ${id_lote} bloqueado por Calidad: ${String(comentario).trim()}`,detalle:{id_lote}});
  return {lote:id_lote,calidad:decision==='LIBERAR'?'LIBERADO':'BLOQUEADO',evento:e};
}

// ---------- 4 · Ubicar (cada lote queda asociado a una ubicación) ----------
export async function ubicarLote(repo,{id_lote,id_ubicacion,fecha}={}){
  const hoy=fecha||fechaLimaHoy();
  const lote=await repo.lote(id_lote),inv=await repo.inventario();
  if(!lote)falla('Lote no encontrado.',404);
  const ubic=inv.ubicaciones.find(u=>u.id_ubicacion===id_ubicacion);
  if(!ubic)falla('Ubicación no existe.',404);
  if(lote.calidad==='BLOQUEADO')falla(`El lote ${id_lote} está bloqueado por Calidad; no se ubica.`,409);
  if(lote.id_ubicacion===id_ubicacion)return {ya_procesado:true,id_lote,id_ubicacion};
  if(ubic.almacen!==lote.almacen)falla(`La ubicación ${id_ubicacion} es de ${ubic.almacen}; el lote ${id_lote} es de ${lote.almacen}.`,409);
  const ocupadas=suma(inv.lotes.filter(l=>l.id_ubicacion===id_ubicacion&&l.id_lote!==id_lote),l=>l.cajas);
  if(ocupadas+Number(lote.cajas)>Number(ubic.capacidad_cajas))falla(`La ubicación ${id_ubicacion} no tiene capacidad: ${ocupadas} de ${ubic.capacidad_cajas} cajas ocupadas.`,409);
  await repo.ubicar(id_lote,id_ubicacion,ACTORES.operario);
  const e=await evento(repo,hoy,{tipo:'UBICACION_REGISTRADA',origen:'WMS',destino:'ERP',estado:'UBICADO',actor:ACTORES.operario,
    resultado:`Lote ${id_lote} ubicado en ${id_ubicacion}`,detalle:{id_lote,id_ubicacion,anterior:lote.id_ubicacion||null}});
  return {id_lote,id_ubicacion,evento:e};
}

// ---------- 5 · Preparar y confirmar: WMS → ERP (cantidad efectivamente preparada y excepción) ----------
/** Valida lo que el operario registró en cada tarea de picking: misma ubicación que la orden y sin pasar de lo indicado. */
function confirmarPorTarea(tareas,lotes,id_producto){
  return tareas.map(t=>{
    const x=lotes.find(y=>y.id_lote===t.id_lote&&y.id_ubicacion===t.id_ubicacion);
    if(!x)falla(`Falta confirmar la tarea ${t.id_lote} (${t.id_ubicacion}) de ${id_producto}.`);
    return {id_lote:t.id_lote,id_ubicacion:t.id_ubicacion,indicadas:t.cajas,preparadas:entero(x.cajas,`Cajas preparadas de ${t.id_lote} en ${t.id_ubicacion}`,0,t.cajas)};
  });
}
export async function confirmarPreparacion(repo,{id_orden,lineas,fecha}={}){
  const orden=await repo.orden(id_orden);
  if(!orden)falla('Orden de preparación no encontrada.',404);
  const hoy=fecha||fechaLimaHoy();
  if(orden.estado!=='PENDIENTE_PREPARAR')falla(`La orden ${orden.numero} ya fue confirmada (${orden.estado}).`,409);
  if(!Array.isArray(lineas)||!lineas.length)falla('Confirma la cantidad preparada de cada producto de la orden.');
  const ctx=await cargar(repo,orden.id_pedido,{fecha:hoy});const {pedido,datos}=ctx;
  const confs=[];let hayFaltante=false;
  for(const l of orden.lineas){
    const dato=lineas.find(x=>x.id_producto===l.id_producto);
    if(!dato)falla(`Falta confirmar la cantidad preparada de ${l.id_producto}.`);
    const tareas=orden.tareas.filter(t=>t.id_producto===l.id_producto);
    // El operario puede confirmar por tarea de picking (lote y ubicación) o, como antes, el total del producto.
    const porTarea=Array.isArray(dato.lotes)?confirmarPorTarea(tareas,dato.lotes,l.id_producto):null;
    const preparadas=porTarea?suma(porTarea,t=>t.preparadas):entero(dato.cajas,`Cajas preparadas de ${l.id_producto}`,0,l.a_preparar);
    if(preparadas<l.a_preparar){
      if(!Object.hasOwn(MOTIVOS_FALTANTE,dato.motivo))falla(`Indica el motivo por el que de ${l.id_producto} se prepararon ${preparadas} de ${l.a_preparar} cajas.`);
      if(dato.motivo==='OTRO'&&!String(dato.detalle||'').trim())falla('Describe el motivo «Otro» del faltante.');
      hayFaltante=true;
    }
    confs.push({id_producto:l.id_producto,indicadas:l.a_preparar,preparadas,faltante:l.a_preparar-preparadas,
      motivo:preparadas<l.a_preparar?dato.motivo:null,detalle:preparadas<l.a_preparar?String(dato.detalle||'').trim().slice(0,200)||null:null,
      lotes:porTarea||repartirEnTareas(tareas,preparadas)});
  }
  for(const x of lineas)if(!orden.lineas.some(l=>l.id_producto===x.id_producto))falla(`El producto ${x.id_producto} no está en la orden.`);
  const conf=await repo.insertar('confirmaciones_preparacion',{id_orden:orden.id,id_pedido:orden.id_pedido,lineas:confs,registrada_por:ACTORES.operario,fecha:hoy});
  const confirmaciones=[...datos.confirmaciones,conf];
  const totalPrep=suma(confs,c=>c.preparadas),totalInd=suma(confs,c=>c.indicadas);
  await evento(repo,hoy,{id_pedido:orden.id_pedido,id_orden:orden.id,tipo:'CONFIRMAR_PREPARACION',origen:'WMS',destino:'ERP',version:orden.version,
    estado:hayFaltante?'CON_FALTANTE':'COMPLETA',actor:ACTORES.operario,clave:`CONFIRMAR:${orden.id}`,
    resultado:`${totalPrep} de ${totalInd} cajas preparadas${hayFaltante?` · faltan ${totalInd-totalPrep}`:''}`,detalle:{orden:orden.numero,lineas:confs.map(c=>({id_producto:c.id_producto,indicadas:c.indicadas,preparadas:c.preparadas,faltante:c.faltante,motivo:c.motivo}))}});
  if(!hayFaltante){
    await repo.actualizar('ordenes_preparacion',orden.id,{estado:'PREPARADA'});
    const carga=await crearCarga(repo,{pedido,orden,confirmaciones,cargas:datos.cargas,productoDe:productoMapa(ctx,confirmaciones),hoy});
    return {orden:{...orden,estado:'PREPARADA'},confirmacion:conf,faltante:null,carga};
  }
  // Excepción: el agente NO decide si se despacha parcial o se cambia la fecha. Recomienda y escala (S11, «Alertas, agentes y límites»).
  const recomendacion=totalPrep>0?'DESPACHO_PARCIAL':'NUEVA_FECHA';
  const prioridad=orden.fecha_prometida&&f10(orden.fecha_prometida)<=sumarDias(hoy,1)?'ALTA':'MEDIA';
  const motivos=[...new Set(confs.filter(c=>c.faltante>0).map(c=>c.motivo))];
  const faltante=await repo.insertar('faltantes_preparacion',{id_orden:orden.id,id_pedido:orden.id_pedido,lineas:confs.filter(c=>c.faltante>0).map(c=>({id_producto:c.id_producto,indicadas:c.indicadas,preparadas:c.preparadas,faltante:c.faltante,motivo:c.motivo,detalle:c.detalle})),
    recomendacion,prioridad,plazo:hoy,responsable:ACTORES.jefatura,estado:'ABIERTO'});
  await repo.actualizar('ordenes_preparacion',orden.id,{estado:'PREPARADA_CON_FALTANTE'});
  await evento(repo,hoy,{id_pedido:orden.id_pedido,id_orden:orden.id,tipo:'ALERTA_FALTANTE',origen:'WMS',destino:'JEFATURA',version:orden.version,estado:'ESCALADA',actor:ACTORES.wms,
    clave:`ALERTA:${orden.id}`,resultado:`Faltan ${totalInd-totalPrep} cajas en ${orden.numero} (${motivos.map(m=>MOTIVOS_FALTANTE[m]).join(', ')}). Recomendación: ${recomendacion==='DESPACHO_PARCIAL'?'despacho parcial de lo preparado':'informar nueva fecha'}. Decide ${ACTORES.jefatura}; el cliente debe aceptar.`,
    detalle:{prioridad,plazo:hoy,responsable:ACTORES.jefatura,evidencia:{orden:orden.numero,lineas:faltante.lineas},ajuste_inventario:motivos.some(m=>['DIFERENCIA_CONTEO','NO_ENCONTRADA','DANADA'].includes(m))?'Pendiente: Control de existencias investiga y ajusta (el agente no ajusta inventario)':null}});
  return {orden:{...orden,estado:'PREPARADA_CON_FALTANTE'},confirmacion:conf,faltante,carga:null};
}
const productoMapa=(ctx,confirmaciones)=>{
  const m=new Map(ctx.reservas.map(r=>[r.id_lote,r.id_producto]));
  for(const l of ctx.inv.lotes)m.set(l.id_lote,l.id_producto);
  for(const c of confirmaciones)for(const l of c.lineas)for(const t of l.lotes)if(!m.has(t.id_lote))m.set(t.id_lote,l.id_producto);
  return m;
};

// ---------- 6 · Carga autorizada: WMS → TMS ----------
async function crearCarga(repo,{pedido,orden,confirmaciones,cargas,productoDe,hoy}){
  const lineas=cargaPendiente(confirmaciones,cargas,productoDe);
  if(!lineas.length)falla('No hay cajas preparadas pendientes de autorizar.',409);
  const numero=`CAR-${corto(pedido.id_pedido)}-${cargas.length+1}`;
  const carga=await repo.insertar('cargas_autorizadas',{numero,id_pedido:pedido.id_pedido,id_orden:orden.id,lineas,estado:'LISTA_PARA_DESPACHO',fecha:hoy});
  // Un hito por estado (S11, trazabilidad): preparar no es despachar ni entregar. El saldo se conserva (S7, caso Andina).
  await repo.setEstadoPedido(pedido.id_pedido,estadoLogistico(totalPedido(pedido),[...cargas,carga]));
  await evento(repo,hoy,{id_pedido:pedido.id_pedido,id_orden:orden.id,tipo:'AUTORIZAR_CARGA',origen:'WMS',destino:'TMS',version:orden.version,estado:'LISTA_PARA_DESPACHO',actor:ACTORES.wms,
    clave:`CARGA:${orden.id}`,resultado:`Carga ${numero}: ${suma(lineas,l=>l.cajas)} cajas listas para despacho`,detalle:{numero,lineas}});
  return carga;
}

// ---------- 7 · Decisión sobre el faltante: Jefatura Comercial y cliente (no el agente) ----------
export async function decidirFaltante(repo,{id_faltante,decision,opcion,nueva_fecha,comentario,fecha}={}){
  const hoy=fecha||fechaLimaHoy();
  const f=await repo.faltante(id_faltante);
  if(!f)falla('Faltante no encontrado.',404);
  if(f.estado!=='ABIERTO')falla('Este faltante ya fue decidido.',409);
  if(!['APROBAR','RECHAZAR'].includes(decision))falla('Decisión inválida.');
  const ctx=await cargar(repo,f.id_pedido,{fecha:hoy});
  let cambios,resultado;
  if(decision==='RECHAZAR'){
    if(!String(comentario||'').trim())falla('Indica el motivo del rechazo: queda en gestión manual.');
    cambios={estado:'RECHAZADO_JEFATURA',comentario:String(comentario).trim(),decidido_por:ACTORES.jefatura,decidido_en:new Date().toISOString()};
    resultado='Jefatura Comercial rechazó la propuesta: el faltante queda en gestión manual';
  }else{
    if(!['PARCIAL','NUEVA_FECHA'].includes(opcion))falla('Elige despacho parcial o nueva fecha.');
    if(opcion==='PARCIAL'&&cargaPendiente(ctx.datos.confirmaciones,ctx.datos.cargas,productoMapa(ctx,ctx.datos.confirmaciones)).length===0)falla('No hay cajas preparadas para un despacho parcial.',409);
    if(opcion==='NUEVA_FECHA'&&(!fechaValida(nueva_fecha)||nueva_fecha<=hoy))falla('Indica una nueva fecha posterior a hoy (AAAA-MM-DD).');
    cambios={estado:'APROBADO_JEFATURA',opcion,nueva_fecha:opcion==='NUEVA_FECHA'?nueva_fecha:null,comentario:String(comentario||'').trim()||null,decidido_por:ACTORES.jefatura,decidido_en:new Date().toISOString()};
    resultado=opcion==='PARCIAL'?'Jefatura Comercial aprobó el despacho parcial; falta la aceptación del cliente':`Jefatura Comercial aprobó la nueva fecha ${nueva_fecha}; falta la aceptación del cliente`;
  }
  const act=await repo.actualizar('faltantes_preparacion',f.id,cambios);
  await evento(repo,hoy,{id_pedido:f.id_pedido,id_orden:f.id_orden,tipo:'DECISION_FALTANTE',origen:'JEFATURA',destino:'ERP',estado:cambios.estado,actor:ACTORES.jefatura,clave:`DECISION:${f.id}`,resultado,detalle:{opcion:cambios.opcion??null,nueva_fecha:cambios.nueva_fecha??null}});
  return {faltante:act};
}

export async function responderFaltante(repo,{id_faltante,aceptar,fecha}={}){
  const hoy=fecha||fechaLimaHoy();
  const f=await repo.faltante(id_faltante);
  if(!f)falla('Faltante no encontrado.',404);
  if(f.estado!=='APROBADO_JEFATURA')falla('El cliente solo responde después de que Jefatura Comercial apruebe una opción.',409);
  const ctx=await cargar(repo,f.id_pedido,{fecha:hoy});
  const orden=await repo.orden(f.id_orden);
  if(!aceptar){
    const act=await repo.actualizar('faltantes_preparacion',f.id,{estado:'RECHAZADO_CLIENTE',resuelto_en:new Date().toISOString()});
    await evento(repo,hoy,{id_pedido:f.id_pedido,id_orden:f.id_orden,tipo:'RESPUESTA_CLIENTE',origen:'CLIENTE',destino:'ERP',estado:'RECHAZADO_CLIENTE',actor:ACTORES.cliente,clave:`CLIENTE:${f.id}`,resultado:'El cliente rechazó la alternativa: queda en gestión manual'});
    return {faltante:act,carga:null};
  }
  let carga=null;
  if(f.opcion==='PARCIAL'){
    carga=await crearCarga(repo,{pedido:ctx.pedido,orden,confirmaciones:ctx.datos.confirmaciones,cargas:ctx.datos.cargas,productoDe:productoMapa(ctx,ctx.datos.confirmaciones),hoy});
    await repo.actualizar('ordenes_preparacion',orden.id,{estado:'PREPARADA_PARCIAL_AUTORIZADA'});
  }else await repo.actualizar('ordenes_preparacion',orden.id,{estado:'REPROGRAMADA'});
  const act=await repo.actualizar('faltantes_preparacion',f.id,{estado:'RESUELTO',resuelto_en:new Date().toISOString()});
  await evento(repo,hoy,{id_pedido:f.id_pedido,id_orden:f.id_orden,tipo:'PROMESA_ACTUALIZADA',origen:'ERP',destino:'COMERCIAL',estado:'CONFIRMADA',actor:ACTORES.cliente,clave:`PROMESA:${f.id}`,
    resultado:f.opcion==='PARCIAL'?'El cliente aceptó el despacho parcial; el resto se programa con una nueva orden':`El cliente aceptó la nueva fecha ${f10(f.nueva_fecha)}`,detalle:{opcion:f.opcion,nueva_fecha:f.nueva_fecha?f10(f.nueva_fecha):null}});
  return {faltante:act,carga};
}

// ---------- Vista de seguimiento (lo que ve el almacén, Jefatura y el cliente) ----------
export async function seguimientoAlmacen(repo,id_pedido,{fecha,tms=false}={}){
  const ctx=await cargar(repo,id_pedido,{fecha});const {pedido,datos,produccion,inv,hoy}=ctx;
  const s=situacion(ctx);
  const faltanteAbierto=datos.faltantes.find(f=>ESTADOS_FALTANTE_ABIERTO.includes(f.estado))||null;
  const ordenAbierta=datos.ordenes.find(o=>o.estado==='PENDIENTE_PREPARAR')||null;
  let siguiente;
  if(pedido.estado==='ENTREGADO')siguiente='El pedido fue entregado al cliente.';
  else if(pedido.estado==='DESPACHADO')siguiente='Todo el pedido salió del almacén. Transporte sigue el viaje y la entrega.';
  else if(pedido.estado==='PREPARADO')siguiente='Todo el pedido está preparado y autorizado. Sigue Transporte.';
  else if(faltanteAbierto)siguiente=faltanteAbierto.estado==='ABIERTO'?'Jefatura Comercial decide: despacho parcial o nueva fecha.':'El cliente debe aceptar o rechazar la alternativa aprobada.';
  else if(ordenAbierta)siguiente='Preparar: recoger las cajas según las tareas y confirmar la cantidad realmente preparada.';
  else if(s.tareas.length)siguiente='El ERP envía la orden de preparación al WMS.';
  else if(s.sinUbicar.length)siguiente=`Ubicar los lotes ${[...new Set(s.sinUbicar.map(t=>t.id_lote))].join(', ')} para poder prepararlos.`;
  else if(produccion.some(p=>p.estado==='CONDICIONAL'))siguiente='Esperando producción: se recibe cuando esté disponible y luego Calidad decide.';
  else if(produccion.some(p=>p.estado==='RECIBIDA'))siguiente='Producción recibida: espera la decisión de Calidad.';
  else siguiente='Sin pasos pendientes en el almacén.';
  const abierta=datos.cargas.length>0;
  // Guías de remisión (remitente): las emite el almacén, antes de que salga la mercadería, cuando Transporte ya planificó vehículo y conductor.
  // Solo se consultan si las tablas del TMS existen en esta simulación (sql/07).
  const viajes=tms?await repo.viajes(id_pedido):[],guias=tms?await repo.guias(id_pedido):[];
  const vigente=id=>guias.find(g=>g.id_orden===id&&g.estado!=='ANULADA');
  const guiasPendientes=viajes.filter(v=>v.estado==='PLANIFICADO'&&!vigente(v.id)).map(v=>({id_orden:v.id,numero:v.numero,cajas:v.cajas,requisito:v.requisito,id_vehiculo:v.id_vehiculo,conductor:v.conductor,hora_salida:v.hora_salida}));
  if(guiasPendientes.length&&!['ENTREGADO'].includes(pedido.estado))siguiente=`Emitir la guía de remisión del viaje ${guiasPendientes[0].numero}: sin guía no sale la mercadería.`;
  return {pedido:{id_pedido:pedido.id_pedido,estado:pedido.estado,cliente:pedido.cliente,lineas:pedido.lineas,entregas:pedido.entregas,total_cajas:totalPedido(pedido)},
    fecha_sim:hoy,resumen:s.resumen,tareas_pendientes:s.tareas,sin_ubicar:s.sinUbicar,produccion,
    ordenes:datos.ordenes,confirmaciones:datos.confirmaciones,faltantes:datos.faltantes,cargas:datos.cargas,recepciones:datos.recepciones,eventos:datos.eventos,
    saldo:s.resumen.filter(r=>r.faltan>0).map(r=>({id_producto:r.id_producto,cajas:r.faltan,en_produccion:r.en_produccion,por_preparar:r.por_preparar})),siguiente_paso:siguiente,tiene_carga:abierta,inventario:inv,alertas:alertasAlmacen(ctx,s),tms,guias,guias_pendientes:guiasPendientes,viajes_con_guia:viajes.filter(v=>v.estado==='PLANIFICADO'&&vigente(v.id)).map(v=>v.numero)};
}

/** Inventario del almacén (lotes, ubicaciones y ocupación) para ubicar y para las decisiones de Calidad. */
export async function panelInventario(repo){
  const inv=await repo.inventario();
  return {lotes:inv.lotes.map(l=>({...l,propuesta:!l.id_ubicacion&&l.calidad!=='BLOQUEADO'?proponerUbicacion(l,inv):null})),ubicaciones:inv.ubicaciones.map(u=>({...u,ocupadas:suma(inv.lotes.filter(l=>l.id_ubicacion===u.id_ubicacion),l=>l.cajas)}))};
}

// ---------- Salida física del almacén y entrega (los registra Transporte; el WMS conserva el stock y la carga) ----------
export {cargar as cargarContextoAlmacen,evento as eventoAlmacen,totalPedido as totalCajasPedido};

/** El WMS confirma la salida física: baja el stock del lote y su reserva, y deja constancia en la carga. Una salida no es una entrega (S11, Teoría 12). */
export async function registrarSalida(repo,{carga,id_pedido,lotes,hoy,clave,referencia,actor=ACTORES.operario}){
  const lineas=JSON.parse(JSON.stringify(carga.lineas));
  for(const x of lotes){
    const t=lineas.flatMap(l=>l.lotes).find(y=>y.id_lote===x.id_lote);
    if(!t)falla(`El lote ${x.id_lote} no pertenece a la carga ${carga.numero}.`,409);
    if((t.despachadas||0)+x.cajas>t.cajas)falla(`El lote ${x.id_lote} ya salió o excede lo autorizado en la carga ${carga.numero}.`,409);
    await repo.descontarStock({id_pedido,id_lote:x.id_lote,cajas:x.cajas});
    t.despachadas=(t.despachadas||0)+x.cajas;
  }
  const todo=lineas.flatMap(l=>l.lotes).every(t=>(t.despachadas||0)>=t.cajas);
  const act=await repo.actualizar('cargas_autorizadas',carga.id,{lineas,estado:todo?'DESPACHADA':'LISTA_PARA_DESPACHO'});
  await evento(repo,hoy,{id_pedido,tipo:'SALIDA_REGISTRADA',origen:'WMS',destino:'TMS',estado:'SALIDA_CONFIRMADA',actor,clave,
    resultado:`Salen ${suma(lotes,x=>x.cajas)} cajas del almacén (${referencia}); stock y reserva descontados`,detalle:{carga:carga.numero,lotes}});
  return act;
}

/** Deja constancia en la carga de lo realmente entregado, repartido por lote en el orden del viaje. */
export async function registrarEntregaCarga(repo,{carga,lotes}){
  const lineas=JSON.parse(JSON.stringify(carga.lineas));
  for(const x of lotes){
    const t=lineas.flatMap(l=>l.lotes).find(y=>y.id_lote===x.id_lote);
    if(!t)falla(`El lote ${x.id_lote} no pertenece a la carga ${carga.numero}.`,409);
    t.entregadas=(t.entregadas||0)+x.cajas;
  }
  const todo=lineas.flatMap(l=>l.lotes).every(t=>(t.entregadas||0)>=t.cajas);
  const sinSalir=lineas.flatMap(l=>l.lotes).some(t=>(t.despachadas||0)<t.cajas);
  return repo.actualizar('cargas_autorizadas',carga.id,{lineas,estado:todo?'ENTREGADA':sinSalir?'LISTA_PARA_DESPACHO':'DESPACHADA'});
}

/** Deja constancia en la carga de las cajas que volvieron al almacén (entrega fallida o rechazo). */
export async function registrarRetornoCarga(repo,{carga,lotes}){
  const lineas=JSON.parse(JSON.stringify(carga.lineas));
  for(const x of lotes){
    const t=lineas.flatMap(l=>l.lotes).find(y=>y.id_lote===x.id_lote);
    if(!t)falla(`El lote ${x.id_lote} no pertenece a la carga ${carga.numero}.`,409);
    t.devueltas=(t.devueltas||0)+x.cajas;
  }
  const todos=lineas.flatMap(l=>l.lotes);
  const cerrada=todos.every(t=>(t.entregadas||0)+(t.devueltas||0)>=t.cajas);
  const hayDev=todos.some(t=>(t.devueltas||0)>0);
  return repo.actualizar('cargas_autorizadas',carga.id,{lineas,estado:cerrada&&hayDev?'CERRADA_CON_RETORNO':carga.estado});
}


// ---------- Guía de remisión (GRE remitente): la emite el ALMACÉN antes de que salga la mercadería ----------
// Gloria es dueña de los bienes: emite la guía de remisión remitente a partir de la salida (venta) del almacén, con productos, cantidades, puntos de
// partida y llegada y el motivo del traslado. Como la flota es propia (transporte privado, supuesto G6), la guía lleva el vehículo y el conductor que
// planificó Transporte. La guía de transportista (GRE-T) solo aplica si se contrata a un tercero: no se modela. Fuente: SUNAT / gob.pe (no son PPT).
export const REMITENTE='Gloria S.A.';
export const SERIE_GUIA='T001';

export function lotesDelViaje(viaje){return viaje.lineas.flatMap(l=>l.lotes.map(t=>({id_lote:t.id_lote,cajas:Number(t.cajas),id_producto:l.id_producto})));}
/** Controles antes de que salga la mercadería (caso Andina): lote correcto, liberado, vigente y con cantidad física. */
export function controlarLotes(lotes,inv,hoy){
  for(const t of lotes){
    const l=inv.lotes.find(x=>x.id_lote===t.id_lote);
    if(!l)falla(`El lote ${t.id_lote} no existe en el inventario.`,409);
    if(l.id_producto!==t.id_producto)falla(`El lote ${t.id_lote} no corresponde al producto ${t.id_producto}.`,409);
    if(l.calidad!=='LIBERADO'||f10(l.fecha_vencimiento)<=hoy)falla(`El lote ${t.id_lote} ya no está liberado o vigente: no sale. Gestión manual con Calidad y Comercial.`,409);
    if(Number(l.cajas)<t.cajas)falla(`El lote ${t.id_lote} tiene ${l.cajas} cajas físicas y el viaje lleva ${t.cajas}.`,409);
  }
}

export async function emitirGuiaRemision(repo,{id_orden,fecha}={}){
  const viaje=await repo.viaje(id_orden);
  if(!viaje)falla('Viaje no encontrado.',404);
  const guias=await repo.guias(viaje.id_pedido);
  const previa=guias.find(g=>g.id_orden===viaje.id&&g.estado!=='ANULADA');
  if(previa)return {guia:previa,ya_existia:true};
  if(viaje.estado==='PENDIENTE_PLANIFICAR')falla('Transporte debe planificar primero el vehículo y el conductor: la guía los lleva.',409);
  if(viaje.estado!=='PLANIFICADO')falla(`El viaje ${viaje.numero} ya está ${String(viaje.estado).replaceAll('_',' ').toLowerCase()}: la guía se emite antes de la salida.`,409);
  const {pedido,datos,inv,hoy}=await cargar(repo,viaje.id_pedido,{fecha});
  const carga=datos.cargas.find(c=>c.id===viaje.id_carga);
  if(!carga)falla('La carga autorizada del viaje no existe.',404);
  controlarLotes(lotesDelViaje(viaje),inv,hoy);
  const n=await repo.siguienteNumeroGuia();
  const numero=`${SERIE_GUIA}-${String(n).padStart(8,'0')}`;
  const veh=(await repo.flota()).find(v=>v.id_vehiculo===viaje.id_vehiculo);
  const orden=datos.ordenes.find(o=>o.id===carga.id_orden);
  const lineas=viaje.lineas.flatMap(l=>l.lotes.map(t=>{
    const lote=inv.lotes.find(x=>x.id_lote===t.id_lote);
    return {id_producto:l.id_producto,id_lote:t.id_lote,fecha_vencimiento:lote?f10(lote.fecha_vencimiento):null,almacen:lote?.almacen||null,id_ubicacion:t.id_ubicacion||null,cajas:t.cajas};
  }));
  const guia=await repo.insertar('guias_remision',{numero,id_orden:viaje.id,id_pedido:viaje.id_pedido,id_carga:viaje.id_carga,numero_viaje:viaje.numero,numero_carga:carga.numero,
    numero_orden_preparacion:orden?.numero||null,remitente:REMITENTE,tipo:'GRE_REMITENTE',modalidad:'TRANSPORTE_PRIVADO',motivo_traslado:'VENTA',emitida_por:ACTORES.operario,
    destinatario:{razon_social:pedido.cliente?.razon_social||null,ruc:pedido.cliente?.ruc||null,direccion:pedido.cliente?.direccion||null,distrito:pedido.cliente?.distrito||null},
    punto_partida:[...new Set(lineas.map(l=>l.almacen).filter(Boolean))].join(', ')||null,vehiculo:{id_vehiculo:veh?.id_vehiculo||viaje.id_vehiculo,placa:veh?.placa||null,tipo:viaje.requisito},conductor:viaje.conductor,
    fecha_traslado:hoy,hora_salida:viaje.hora_salida,lineas,cajas:viaje.cajas,estado:'EMITIDA'});
  const resumen=`Guía de remisión ${numero} del viaje ${viaje.numero}: ${viaje.cajas} cajas, ${lineas.length} lote(s), placa ${veh?.placa||'—'}`;
  const detalle={guia:numero,tipo:'GRE_REMITENTE',pedido:viaje.id_pedido,orden_preparacion:orden?.numero||null,carga:carga.numero,viaje:viaje.numero,lineas};
  await evento(repo,hoy,{id_pedido:viaje.id_pedido,id_orden:carga.id_orden,tipo:'EMITIR_GUIA_REMISION',origen:'WMS',destino:'TMS',version:viaje.version,estado:'EMITIDA',actor:ACTORES.operario,clave:`GUIA:${numero}`,resultado:resumen,detalle});
  // Transporte la recibe con la carga: queda también en su bitácora (misma clave, sin duplicar).
  if(!(await repo.eventoTmsPorClave(`GUIA:${numero}`)))
    await repo.insertar('eventos_tms',{id_pedido:viaje.id_pedido,id_orden:viaje.id,tipo:'EMITIR_GUIA_REMISION',origen:'WMS',destino:'TMS',version:viaje.version,estado:'EMITIDA',resultado:resumen,actor:ACTORES.operario,detalle,clave:`GUIA:${numero}`,fecha_sim:hoy});
  return {guia,ya_existia:false};
}

/** Una guía emitida y aún no usada puede anularse (con motivo) para corregir y volver a emitirla: el número no se reutiliza. */
export async function anularGuiaRemision(repo,{id_guia,motivo,fecha}={}){
  const g=await repo.guia(id_guia);
  if(!g)falla('Guía no encontrada.',404);
  if(g.estado!=='EMITIDA')falla(`La guía ${g.numero} ya está ${String(g.estado).replaceAll('_',' ').toLowerCase()}: solo se anula una guía emitida cuyo viaje no salió.`,409);
  const razon=String(motivo||'').trim();
  if(!razon)falla('Indica el motivo de la anulación.');
  const viaje=await repo.viaje(g.id_orden);
  if(viaje.estado!=='PLANIFICADO')falla(`El viaje ${viaje.numero} ya está ${String(viaje.estado).replaceAll('_',' ').toLowerCase()}: la guía no puede anularse.`,409);
  const hoy=fecha||fechaLimaHoy();
  const act=await repo.actualizar('guias_remision',g.id,{estado:'ANULADA',motivo_anulacion:razon.slice(0,200)});
  const detalle={guia:g.numero,motivo:razon.slice(0,200)};
  const resumen=`Guía ${g.numero} anulada (${razon.slice(0,200)}); el viaje ${viaje.numero} necesita una nueva guía antes de salir`;
  await evento(repo,hoy,{id_pedido:g.id_pedido,tipo:'ANULAR_GUIA_REMISION',origen:'WMS',destino:'TMS',estado:'ANULADA',actor:ACTORES.operario,clave:`GUIA:${g.numero}:ANULADA`,resultado:resumen,detalle});
  if(!(await repo.eventoTmsPorClave(`GUIA:${g.numero}:ANULADA`)))
    await repo.insertar('eventos_tms',{id_pedido:g.id_pedido,id_orden:viaje.id,tipo:'ANULAR_GUIA_REMISION',origen:'WMS',destino:'TMS',version:viaje.version,estado:'ANULADA',resultado:resumen,actor:ACTORES.operario,detalle,clave:`GUIA:${g.numero}:ANULADA`,fecha_sim:hoy});
  return {guia:act};
}
