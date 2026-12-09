// AGENTE DE TRANSPORTE (TMS) · GE703 S11 (Teoría 10 a 13).
// Carga autorizada (WMS → TMS) → vehículo y capacidad → secuencia y horario → despacho (salida del almacén) → hitos del viaje →
// constancia de entrega (TMS → ERP). Una salida del almacén y una entrega son eventos distintos (Teoría 12).
// Aquí NO hay IA ni SQL: cada paso valida con reglas, escribe en la bitácora y deja la decisión a quien corresponde. El agente
// propone el vehículo y el horario y calcula el efecto; no promete fechas ni libera producto (S11, «Alertas, agentes y límites»).
// El acceso a datos se inyecta (repo): PostgreSQL en producción, una copia en memoria en las pruebas.
import {falla} from './http.js';
import {fechaLimaHoy} from './rules.js';
import {ubicarDestino,rutaPorCalles} from './ruta.js';
import {ACTORES,cargarContextoAlmacen,registrarSalida,registrarEntregaCarga,registrarRetornoCarga,estadoLogistico,totalCajasPedido,repartirEnTareas,controlarLotes,lotesDelViaje} from './almacen.js';

// SUPUESTOS PROPIOS (las PPT no fijan flota, horarios ni umbrales): se declaran aquí y en TRANSPORTE.md.
export const VENTANA_ENTREGA={desde:'08:00',hasta:'12:00'};
export const HORA_SALIDA='06:30';
export const MINUTOS_DE_RUTA=90;
export const RANGO_TEMPERATURA={min:0,max:6,unidad:'°C'};
export const RESPONSABLES_TMS={transporte:ACTORES.jefeTransporte,calidad:ACTORES.calidad,comercial:`${ACTORES.jefatura} y Planeamiento`};
export const MOTIVOS_FALLA={CLIENTE_RECHAZA:'El cliente rechaza el pedido',CLIENTE_AUSENTE:'Nadie recibe (cliente ausente)',DIRECCION_INCORRECTA:'Dirección incorrecta o inaccesible',FUERA_DE_HORARIO:'Fuera del horario de recepción',OTRO:'Otro (detallar)'};
export const CONDICIONES_RETORNO={BUEN_ESTADO:'Buen estado',DANADA:'Mercadería dañada',CADENA_DE_FRIO_ROTA:'Cadena de frío interrumpida'};
const ACTIVOS=['PLANIFICADO','EN_RUTA','EN_DESTINO'];
const HORA=/^([01]\d|2[0-3]):[0-5]\d$/;

const f10=f=>typeof f==='string'?f.slice(0,10):new Date(f).toISOString().slice(0,10);
const suma=(xs,f=x=>x)=>xs.reduce((t,x)=>t+Number(f(x)),0);
const corto=id=>String(id).slice(0,4).toUpperCase();
const entero=(v,nombre,min=0,max=100000)=>{const n=Number(v);if(!Number.isInteger(n)||n<min||n>max)falla(`${nombre} debe ser un número entero entre ${min} y ${max}.`);return n;};
const minutos=h=>{const [a,b]=h.split(':').map(Number);return a*60+b;};
const sumarMinutos=(h,n)=>{const t=minutos(h)+n;return `${String(Math.floor(t/60)%24).padStart(2,'0')}:${String(t%60).padStart(2,'0')}`;};
const hora=(v,nombre)=>{if(typeof v!=='string'||!HORA.test(v))falla(`${nombre} debe tener el formato HH:MM.`);return v;};

async function evento(repo,hoy,e){
  if(e.clave){const previo=await repo.eventoTmsPorClave(e.clave);if(previo)return previo;}
  return repo.insertar('eventos_tms',{id_pedido:e.id_pedido??null,id_orden:e.id_orden??null,tipo:e.tipo,origen:e.origen,destino:e.destino,
    version:e.version??1,estado:e.estado,resultado:e.resultado,actor:e.actor,detalle:e.detalle??null,clave:e.clave??null,fecha_sim:hoy});
}

// ---------- reglas puras ----------
/** Una carga se parte por requisito: lo refrigerado no viaja con lo seco (la leche fresca viaja en frío). */
export function gruposDeCarga(carga,inv){
  const grupos=new Map();
  for(const l of carga.lineas)for(const t of l.lotes){
    const req=inv.lotes.find(x=>x.id_lote===t.id_lote)?.almacen==='ALM-FRIO'?'REFRIGERADO':'SECO';
    if(!grupos.has(req))grupos.set(req,new Map());
    const g=grupos.get(req);
    if(!g.has(l.id_producto))g.set(l.id_producto,{id_producto:l.id_producto,cajas:0,lotes:[]});
    const linea=g.get(l.id_producto);linea.cajas+=Number(t.cajas);linea.lotes.push({id_lote:t.id_lote,id_ubicacion:t.id_ubicacion,cajas:Number(t.cajas)});
  }
  return new Map([...grupos].sort(([a],[b])=>a.localeCompare(b)).map(([r,g])=>[r,[...g.values()]]));
}

/** Fecha prometida del viaje: cada entrega del pedido se consume en orden por las cargas (la primera entrega cubre las primeras cajas). */
export function fechaPrometidaDe(pedido,cargas,carga,lineas){
  const antes=cargas.slice(0,cargas.findIndex(c=>c.id===carga.id)).flatMap(c=>c.lineas);
  const fechas=lineas.map(l=>{
    let previas=suma(antes.filter(x=>x.id_producto===l.id_producto),x=>x.cajas);
    const entregas=(pedido.entregas||[]).filter(e=>e.id_producto===l.id_producto).sort((a,b)=>f10(a.fecha).localeCompare(f10(b.fecha)));
    for(const e of entregas){if(previas<Number(e.cajas))return f10(e.fecha);previas-=Number(e.cajas);}
    return entregas.length?f10(entregas.at(-1).fecha):null;
  }).filter(Boolean).sort();
  return fechas[0]||null;
}

/** Propuesta del agente: el vehículo compatible, disponible y con capacidad que mejor se ajusta; más el horario. Una persona la confirma. */
export function proponerPlan({viaje,flota,viajesActivos}){
  const ocupados=new Set(viajesActivos.filter(v=>v.id!==viaje.id&&v.id_vehiculo).map(v=>v.id_vehiculo));
  const descartados=[];
  const aptos=flota.filter(v=>v.tipo===viaje.requisito).filter(v=>{
    if(v.estado!=='DISPONIBLE'){descartados.push(`${v.id_vehiculo}: ${String(v.estado).toLowerCase()}`);return false;}
    if(ocupados.has(v.id_vehiculo)){descartados.push(`${v.id_vehiculo}: ya asignado a otro viaje`);return false;}
    if(Number(v.capacidad_cajas)<Number(viaje.cajas)){descartados.push(`${v.id_vehiculo}: capacidad ${v.capacidad_cajas} < ${viaje.cajas} cajas`);return false;}
    return true;
  }).sort((a,b)=>a.capacidad_cajas-b.capacidad_cajas||a.id_vehiculo.localeCompare(b.id_vehiculo));
  const elegido=aptos[0]||null;
  // La ventana es la disponibilidad del cliente para recibir (la dijo al Agente Comercial); sin ella se usa la ventana por defecto.
  // La salida se programa para llegar al inicio de esa ventana, sin salir antes de la hora base del almacén.
  const vc=viaje.destino?.ventana_cliente;
  const ventana=vc?{desde:vc.desde,hasta:vc.hasta}:VENTANA_ENTREGA;
  const salida=vc&&minutos(sumarMinutos(vc.desde,-MINUTOS_DE_RUTA))>minutos(HORA_SALIDA)?sumarMinutos(vc.desde,-MINUTOS_DE_RUTA):HORA_SALIDA;
  const llegada=sumarMinutos(salida,MINUTOS_DE_RUTA);
  return {vehiculo:elegido,alternativas:aptos.slice(1),descartados,ventana:`${ventana.desde}-${ventana.hasta}`,ventana_origen:vc?'CLIENTE':'DEFECTO',ventana_alcanzable:minutos(llegada)<=minutos(ventana.hasta),hora_salida:salida,
    hora_llegada_estimada:llegada,
    motivo:elegido?`menor capacidad que alcanza (${elegido.capacidad_cajas} cajas para ${viaje.cajas})`:`no hay vehículo ${viaje.requisito.toLowerCase()} disponible con capacidad para ${viaje.cajas} cajas`};
}

/** El pedido avanza de estado en el ERP solo si el ERP confirmó lo anterior: mientras haya un acuse sin recibir, el estado queda como estaba (S14: conciliación). */
async function sincronizarEstadoPedido(repo,id_pedido,fecha){
  if((await repo.acuses(id_pedido)).some(a=>a.estado==='NO_RECIBIDO'))return false;
  const ctx=await cargarContextoAlmacen(repo,id_pedido,{fecha});
  await repo.setEstadoPedido(id_pedido,estadoLogistico(totalCajasPedido(ctx.pedido),ctx.datos.cargas));
  return true;
}

// ---------- 1 · Recibir la carga autorizada: WMS → TMS ----------
export async function recibirCarga(repo,{id_pedido,fecha}={}){
  const ctx=await cargarContextoAlmacen(repo,id_pedido,{fecha});const {pedido,datos,inv,hoy}=ctx;
  const viajes=await repo.viajes(id_pedido);
  const pendientes=datos.cargas.filter(c=>c.estado==='LISTA_PARA_DESPACHO'&&!viajes.some(v=>v.id_carga===c.id));
  if(!pendientes.length){
    if(viajes.length)return {viajes,ya_existia:true};
    falla('Todavía no hay una carga autorizada: el almacén debe confirmar la preparación primero.',409);
  }
  if(!pedido.cliente?.direccion)falla('La carga no tiene dirección de entrega del cliente: no se puede planificar el traslado.',409);
  const creados=[];let n=viajes.length;
  for(const carga of pendientes){
    for(const [requisito,lineas] of gruposDeCarga(carga,inv)){
      const clave=`VIAJE:${carga.id}:${requisito}`;
      n+=1;
      const numero=`VIA-${corto(id_pedido)}-${n}`;
      const prometida=fechaPrometidaDe(pedido,datos.cargas,carga,lineas);
      // Si el cliente aceptó una nueva fecha para el resto, las cargas posteriores a esa decisión se miden contra ella.
      const nueva=datos.faltantes.filter(f=>f.estado==='RESUELTO'&&f.opcion==='NUEVA_FECHA'&&f.nueva_fecha&&String(f.resuelto_en)<=String(carga.creado_en)).map(f=>f10(f.nueva_fecha)).sort().at(-1)||null;
      const viaje=await repo.insertar('ordenes_transporte',{numero,id_pedido,id_carga:carga.id,requisito,clave,version:1,estado:'PENDIENTE_PLANIFICAR',lineas,cajas:suma(lineas,l=>l.cajas),
        destino:{cliente:pedido.cliente.razon_social,direccion:pedido.cliente.direccion,distrito:pedido.cliente.distrito,ventana_cliente:pedido.ventana||null},fecha_prometida:prometida,fecha_vigente:nueva||prometida,fecha:hoy});
      await evento(repo,hoy,{id_pedido,id_orden:viaje.id,tipo:'SOLICITAR_TRASLADO',origen:'WMS',destino:'TMS',estado:'ACEPTADA',actor:ACTORES.tms,clave:`TRASLADO:${carga.id}:${requisito}`,
        resultado:`Carga ${carga.numero} recibida: ${viaje.cajas} cajas ${requisito.toLowerCase()}s para ${pedido.cliente.razon_social}; viaje ${numero} por planificar`,detalle:{carga:carga.numero,requisito,lineas,fecha_prometida:prometida}});
      creados.push(viaje);
    }
  }
  return {viajes:creados,ya_existia:false};
}

// ---------- 2 · Planificar vehículo, secuencia y horario ----------
export async function confirmarPlan(repo,{id_orden,id_vehiculo,fecha}={}){
  const viaje=await repo.viaje(id_orden);
  if(!viaje)falla('Viaje no encontrado.',404);
  const hoy=fecha||fechaLimaHoy();
  if(viaje.estado!=='PENDIENTE_PLANIFICAR')falla(`El viaje ${viaje.numero} ya está ${String(viaje.estado).replaceAll('_',' ').toLowerCase()}.`,409);
  const flota=await repo.flota(),activos=await repo.viajesActivos();
  const v=flota.find(x=>x.id_vehiculo===id_vehiculo);
  if(!v)falla('Vehículo no encontrado.',404);
  if(v.tipo!==viaje.requisito)falla(`El vehículo ${v.id_vehiculo} es ${v.tipo.toLowerCase()}; este viaje requiere ${viaje.requisito.toLowerCase()}.`,409);
  if(v.estado!=='DISPONIBLE')falla(`El vehículo ${v.id_vehiculo} está en ${String(v.estado).toLowerCase()}.`,409);
  if(activos.some(a=>a.id!==viaje.id&&a.id_vehiculo===v.id_vehiculo))falla(`El vehículo ${v.id_vehiculo} ya está asignado a otro viaje.`,409);
  if(Number(v.capacidad_cajas)<Number(viaje.cajas))falla(`El vehículo ${v.id_vehiculo} carga ${v.capacidad_cajas} cajas y el viaje lleva ${viaje.cajas}.`,409);
  const plan=proponerPlan({viaje,flota,viajesActivos:activos});
  if(!plan.ventana_alcanzable)falla(`El cliente solo puede recibir entre ${plan.ventana.replace('-',' y ')} y la primera llegada posible es ${plan.hora_llegada_estimada}: hay que coordinar otro horario con él.`,409);
  const act=await repo.actualizar('ordenes_transporte',viaje.id,{estado:'PLANIFICADO',id_vehiculo:v.id_vehiculo,conductor:v.conductor,ventana:plan.ventana,hora_salida:plan.hora_salida,hora_llegada_estimada:plan.hora_llegada_estimada});
  await evento(repo,hoy,{id_pedido:viaje.id_pedido,id_orden:viaje.id,tipo:'PLANIFICAR_TRASLADO',origen:'TMS',destino:'ERP',version:viaje.version,estado:'PLANIFICADO',actor:ACTORES.jefeTransporte,clave:`PLAN:${viaje.id}:v${viaje.version}`,
    resultado:`Viaje ${viaje.numero}: ${v.id_vehiculo} (${v.capacidad_cajas} cajas) para ${viaje.cajas} cajas; sale ${plan.hora_salida}, llegada estimada ${plan.hora_llegada_estimada}, ventana ${plan.ventana}`,
    detalle:{vehiculo:v.id_vehiculo,conductor:v.conductor,ventana:plan.ventana,hora_salida:plan.hora_salida,hora_llegada_estimada:plan.hora_llegada_estimada,fecha_prometida:viaje.fecha_prometida}});
  return {viaje:act};
}

/** La guía vigente del viaje (la emite el almacén; las anuladas no cuentan). */
const guiaVigente=(guias,id_orden)=>guias.find(g=>g.id_orden===id_orden&&g.estado!=='ANULADA')||null;

// ---------- 3 · Despacho: la salida física del almacén ----------
export async function confirmarDespacho(repo,{id_orden,fecha}={}){
  const viaje=await repo.viaje(id_orden);
  if(!viaje)falla('Viaje no encontrado.',404);
  if(viaje.estado!=='PLANIFICADO')falla(viaje.estado==='PENDIENTE_PLANIFICAR'?'Planifica primero el vehículo y el horario.':`El viaje ${viaje.numero} ya está ${String(viaje.estado).replaceAll('_',' ').toLowerCase()}.`,409);
  const ctx=await cargarContextoAlmacen(repo,viaje.id_pedido,{fecha});const {pedido,datos,inv,hoy}=ctx;
  const carga=datos.cargas.find(c=>c.id===viaje.id_carga);
  if(!carga)falla('La carga autorizada del viaje no existe.',404);
  // Sin guía de remisión no sale la mercadería: la emite el almacén antes de la salida (GRE remitente) con el vehículo y el conductor planificados.
  const guia=guiaVigente(await repo.guias(viaje.id_pedido),viaje.id);
  if(!guia)falla('El almacén debe emitir la guía de remisión antes de que salga la mercadería.',409);
  // Controles antes de despachar (caso Andina): pedido liberado, producto y lote correctos, cantidad conforme, salida autorizada.
  const lotes=lotesDelViaje(viaje);
  controlarLotes(lotes,inv,hoy);
  const cargaAct=await registrarSalida(repo,{carga,id_pedido:viaje.id_pedido,lotes:lotes.map(t=>({id_lote:t.id_lote,cajas:t.cajas})),hoy,clave:`SALIDA:${viaje.id}`,referencia:viaje.numero});
  const act=await repo.actualizar('ordenes_transporte',viaje.id,{estado:'EN_RUTA'});
  await sincronizarEstadoPedido(repo,viaje.id_pedido,hoy);
  await evento(repo,hoy,{id_pedido:viaje.id_pedido,id_orden:viaje.id,tipo:'DESPACHO_CONFIRMADO',origen:'TMS',destino:'ERP',version:viaje.version,estado:'EN_RUTA',actor:ACTORES.conductor,clave:`DESPACHO:${viaje.id}`,
    resultado:`Viaje ${viaje.numero}: ${viaje.cajas} cajas salieron del almacén en ${viaje.id_vehiculo} (${viaje.conductor}) a las ${viaje.hora_salida}; guía de remisión ${guia.numero}`,
    detalle:{guia:guia.numero,vehiculo:viaje.id_vehiculo,lotes:lotes.map(t=>({id_lote:t.id_lote,cajas:t.cajas})),hora_salida:viaje.hora_salida}});
  return {viaje:act,carga:cargaAct,guia};
}

// ---------- 4 · Seguimiento: hitos del viaje y lecturas de temperatura ----------
export async function registrarLlegada(repo,{id_orden,hora:h,fecha}={}){
  const viaje=await repo.viaje(id_orden);
  if(!viaje)falla('Viaje no encontrado.',404);
  if(viaje.estado!=='EN_RUTA')falla(viaje.estado==='EN_DESTINO'?'La llegada ya fue registrada.':'El viaje debe estar en ruta para registrar la llegada.',409);
  if((await repo.incidentes(viaje.id_pedido)).some(i=>i.id_orden===viaje.id&&i.estado==='ABIERTO'))falla('Hay un incidente en ruta por resolver: el jefe de transporte debe decidir antes de registrar la llegada.',409);
  const llegada=hora(h,'La hora de llegada');
  const hoy=fecha||fechaLimaHoy();
  const [desde,hasta]=viaje.ventana.split('-');
  const retraso=minutos(llegada)>minutos(hasta);
  const act=await repo.actualizar('ordenes_transporte',viaje.id,{estado:'EN_DESTINO'});
  await evento(repo,hoy,{id_pedido:viaje.id_pedido,id_orden:viaje.id,tipo:'HITO_VIAJE',origen:'TMS',destino:'ERP',version:viaje.version,estado:retraso?'LLEGADA_CON_RETRASO':'LLEGADA',actor:ACTORES.conductor,clave:`LLEGADA:${viaje.id}`,
    resultado:`Viaje ${viaje.numero} llegó a ${viaje.destino?.distrito||'destino'} a las ${llegada} (ventana ${viaje.ventana}${retraso?`; ${minutos(llegada)-minutos(hasta)} min fuera`:''})`,
    detalle:{hora:llegada,ventana:viaje.ventana,retraso_min:retraso?minutos(llegada)-minutos(hasta):0,antes_de_ventana:minutos(llegada)<minutos(desde)}});
  return {viaje:act,retraso};
}

export async function registrarLectura(repo,{id_orden,temperatura,hora:h,fecha}={}){
  const viaje=await repo.viaje(id_orden);
  if(!viaje)falla('Viaje no encontrado.',404);
  if(viaje.requisito!=='REFRIGERADO')falla('Solo los viajes refrigerados llevan control de temperatura.',409);
  if(!['EN_RUTA','EN_DESTINO'].includes(viaje.estado))falla('La temperatura se registra mientras el viaje está en ruta.',409);
  const t=Number(temperatura);
  if(temperatura===''||temperatura===null||temperatura===undefined||!Number.isFinite(t)||t<-30||t>50)falla('La temperatura debe ser un número entre -30 y 50 °C.');
  const momento=hora(h,'La hora de la lectura');
  const hoy=fecha||fechaLimaHoy();
  const fuera=t<RANGO_TEMPERATURA.min||t>RANGO_TEMPERATURA.max;
  const e=await evento(repo,hoy,{id_pedido:viaje.id_pedido,id_orden:viaje.id,tipo:'LECTURA_TEMPERATURA',origen:'TMS',destino:'ERP',version:viaje.version,estado:fuera?'FUERA_DE_RANGO':'EN_RANGO',actor:ACTORES.conductor,
    resultado:`Viaje ${viaje.numero}: ${t} ${RANGO_TEMPERATURA.unidad} a las ${momento} (rango autorizado ${RANGO_TEMPERATURA.min} a ${RANGO_TEMPERATURA.max})`,
    detalle:{valor:t,unidad:RANGO_TEMPERATURA.unidad,momento,contexto:viaje.numero,vehiculo:viaje.id_vehiculo,rango:RANGO_TEMPERATURA}});
  return {lectura:e,fuera_de_rango:fuera};
}

// ---------- 5 · Constancia de entrega: TMS → ERP ----------
export async function confirmarEntrega(repo,{id_orden,receptor,lineas,observacion,hora:h,fecha}={}){
  const viaje=await repo.viaje(id_orden);
  if(!viaje)falla('Viaje no encontrado.',404);
  if(viaje.estado!=='EN_DESTINO')falla(viaje.estado==='EN_RUTA'?'Registra primero la llegada al cliente.':`El viaje ${viaje.numero} ya está ${String(viaje.estado).replaceAll('_',' ').toLowerCase()}.`,409);
  const quien=String(receptor||'').trim();
  if(!quien)falla('Anota quién recibió la mercadería: la constancia exige receptor.');
  if(quien.length>80)falla('El nombre del receptor es demasiado largo.');
  if(!Array.isArray(lineas)||!lineas.length)falla('Anota las cajas recibidas de cada producto.');
  const momento=hora(h,'La hora de entrega');
  const hoy=fecha||fechaLimaHoy();
  const detalle=[];
  for(const l of viaje.lineas){
    const dato=lineas.find(x=>x.id_producto===l.id_producto);
    if(!dato)falla(`Falta anotar las cajas recibidas de ${l.id_producto}.`);
    detalle.push({id_producto:l.id_producto,despachadas:l.cajas,recibidas:entero(dato.cajas,`Cajas recibidas de ${l.id_producto}`,0,l.cajas)});
  }
  for(const x of lineas)if(!viaje.lineas.some(l=>l.id_producto===x.id_producto))falla(`El producto ${x.id_producto} no viaja en ${viaje.numero}.`);
  const recibidas=suma(detalle,d=>d.recibidas);
  if(recibidas===0)falla('Si el cliente rechaza todo el envío, regístralo como entrega fallida (rechazo): las cajas vuelven al almacén.',409);
  const completa=detalle.every(d=>d.recibidas===d.despachadas);
  const obs=String(observacion||'').trim().slice(0,300);
  if(!completa&&!obs)falla('Hay una diferencia entre lo despachado y lo recibido: describe la observación en la constancia.');
  const aTiempoVigente=!viaje.fecha_vigente||hoy<=f10(viaje.fecha_vigente);
  const aTiempoOriginal=!viaje.fecha_prometida||hoy<=f10(viaje.fecha_prometida);
  const guia=guiaVigente(await repo.guias(viaje.id_pedido),viaje.id);
  const constancia=await repo.insertar('constancias_entrega',{id_orden:viaje.id,id_pedido:viaje.id_pedido,receptor:quien,lineas:detalle,observacion:obs||null,hora:momento,numero_guia:guia?.numero||null,fecha:hoy,completa,a_tiempo:aTiempoVigente,
    cumple_promesa_vigente:completa&&aTiempoVigente,cumple_pedido_original:completa&&aTiempoOriginal,registrada_por:ACTORES.conductor});
  const ctx=await cargarContextoAlmacen(repo,viaje.id_pedido,{fecha:hoy});
  const carga=ctx.datos.cargas.find(c=>c.id===viaje.id_carga);
  const lotes=detalle.flatMap(d=>{
    const l=viaje.lineas.find(x=>x.id_producto===d.id_producto);
    return repartirEnTareas(l.lotes,d.recibidas).map(t=>({id_lote:t.id_lote,cajas:t.preparadas}));
  });
  const cargaAct=await registrarEntregaCarga(repo,{carga,lotes});
  if(guia)await repo.actualizar('guias_remision',guia.id,{estado:completa?'ENTREGADA':'ENTREGADA_CON_DIFERENCIA'});
  const lineasViaje=JSON.parse(JSON.stringify(viaje.lineas));
  for(const l of lineasViaje){const rep=repartirEnTareas(l.lotes,detalle.find(d=>d.id_producto===l.id_producto).recibidas);for(const t of l.lotes)t.entregadas=rep.find(x=>x.id_lote===t.id_lote)?.preparadas||0;}
  await repo.actualizar('ordenes_transporte',viaje.id,{estado:completa?'ENTREGADO':'ENTREGADO_CON_DIFERENCIA',lineas:lineasViaje});
  await evento(repo,hoy,{id_pedido:viaje.id_pedido,id_orden:viaje.id,tipo:'ENTREGA_CONFIRMADA',origen:'TMS',destino:'ERP',version:viaje.version,estado:completa?'COMPLETA':'CON_DIFERENCIA',actor:ACTORES.conductor,clave:`ENTREGA:${viaje.id}`,
    resultado:`Viaje ${viaje.numero}: ${recibidas} de ${viaje.cajas} cajas recibidas por ${quien} a las ${momento}${completa?'':` · diferencia de ${viaje.cajas-recibidas}`}`,
    detalle:{guia:guia?.numero||null,lineas:detalle,observacion:obs||null,a_tiempo_promesa_vigente:aTiempoVigente,a_tiempo_pedido_original:aTiempoOriginal,
      ...(completa?{}:{prioridad:'ALTA',plazo:hoy,responsable:RESPONSABLES_TMS.comercial,evidencia:{viaje:viaje.numero,lineas:detalle}})}});
  // El ERP debe acusar recibo de la entrega: sin acuse, el pedido no avanza en el ERP y no se factura.
  const acuse=await enviarAlERP(repo,{viaje,tipo:'ENTREGA_CONFIRMADA',clave:`ENTREGA:${viaje.id}`,hoy,resumen:`${recibidas} de ${viaje.cajas} cajas recibidas por ${quien}`});
  return {constancia,completa,acuse};
}

// ---------- Excepción: reprogramación de la entrega ----------
// Cambiar la fecha es cambiar una promesa: el agente valida y propone; solo Jefatura Comercial aprueba (S10, «cambio de promesa tras validar
// alternativa y autoridad») y, si la iniciativa fue de Gloria, el cliente debe aceptar. La promesa original se conserva para el indicador.
const fechaValida=(v,nombre)=>{
  if(typeof v!=='string'||!/^\d{4}-\d{2}-\d{2}$/.test(v)||Number.isNaN(Date.parse(v+'T12:00:00Z'))||new Date(v+'T12:00:00Z').toISOString().slice(0,10)!==v)falla(`${nombre} debe ser una fecha válida (AAAA-MM-DD).`);
  return v;
};
const ABIERTAS=['SOLICITADA','APROBADA_JEFATURA'];

export async function solicitarReprogramacion(repo,{id_orden,nueva_fecha,motivo,origen,fecha}={}){
  const viaje=await repo.viaje(id_orden);
  if(!viaje)falla('Viaje no encontrado.',404);
  const hoy=fecha||fechaLimaHoy();
  if(!['PENDIENTE_PLANIFICAR','PLANIFICADO'].includes(viaje.estado))
    falla(viaje.estado==='EN_RUTA'||viaje.estado==='EN_DESTINO'?'El viaje ya salió del almacén: no se reprograma. Si el cliente no puede recibir, es un rechazo o entrega fallida (excepción aparte).':`El viaje ${viaje.numero} ya está ${String(viaje.estado).replaceAll('_',' ').toLowerCase()}.`,409);
  if(guiaVigente(await repo.guias(viaje.id_pedido),viaje.id))falla('El almacén ya emitió la guía de remisión de este viaje: debe anularla antes de reprogramar.',409);
  if(!['CLIENTE','GLORIA'].includes(origen))falla('Indica quién pide el cambio: el cliente o Gloria.');
  const nueva=fechaValida(nueva_fecha,'La nueva fecha');
  if(nueva<hoy)falla('La nueva fecha no puede ser anterior a hoy.');
  const vigente=f10(viaje.fecha_vigente||viaje.fecha_prometida||hoy);
  if(nueva===vigente)falla('La nueva fecha es la misma que la actual.');
  const razon=String(motivo||'').trim();
  if(!razon)falla('Anota el motivo de la reprogramación.');
  if(razon.length>200)falla('El motivo es demasiado largo (máximo 200 caracteres).');
  if((await repo.reprogramaciones(viaje.id_pedido)).some(r=>r.id_orden===viaje.id&&ABIERTAS.includes(r.estado)))falla('Este viaje ya tiene una reprogramación en trámite.',409);
  // La mercadería debe seguir vigente en la nueva fecha (no se promete lo que vencerá antes).
  const inv=await repo.inventario();
  const vencen=viaje.lineas.flatMap(l=>l.lotes).map(t=>inv.lotes.find(x=>x.id_lote===t.id_lote)).filter(l=>l&&f10(l.fecha_vencimiento)<=nueva);
  if(vencen.length)falla(`El lote ${vencen[0].id_lote} vence el ${f10(vencen[0].fecha_vencimiento)}: no puede entregarse el ${nueva}. Gestión manual con Calidad y Comercial.`,409);
  const r=await repo.insertar('reprogramaciones',{id_pedido:viaje.id_pedido,id_orden:viaje.id,origen,fecha_anterior:vigente,nueva_fecha:nueva,motivo:razon,estado:'SOLICITADA'});
  await evento(repo,hoy,{id_pedido:viaje.id_pedido,id_orden:viaje.id,tipo:'SOLICITAR_REPROGRAMACION',origen:origen==='CLIENTE'?'CRM':'TMS',destino:'ERP',version:viaje.version,estado:'SOLICITADA',actor:origen==='CLIENTE'?ACTORES.cliente:ACTORES.jefeTransporte,clave:`REPROG:${r.id}:SOLICITUD`,
    resultado:`Viaje ${viaje.numero}: ${origen==='CLIENTE'?'el cliente pide':'Gloria propone'} entregar el ${nueva} en vez del ${vigente} (${razon})`,
    detalle:{fecha_anterior:vigente,nueva_fecha:nueva,motivo:razon,origen,prioridad:'MEDIA',plazo:hoy,responsable:RESPONSABLES_TMS.comercial,evidencia:{viaje:viaje.numero}}});
  return {reprogramacion:r};
}

async function aplicarReprogramacion(repo,viaje,rep,hoy){
  if(guiaVigente(await repo.guias(viaje.id_pedido),viaje.id))falla('El almacén emitió la guía de remisión mientras tanto: debe anularla antes de reprogramar.',409);
  // Nueva versión del viaje: se libera el vehículo y se vuelve a planificar. La promesa original (fecha_prometida) no se toca.
  const act=await repo.actualizar('ordenes_transporte',viaje.id,{version:viaje.version+1,fecha_vigente:rep.nueva_fecha,estado:'PENDIENTE_PLANIFICAR',id_vehiculo:null,conductor:null,ventana:null,hora_salida:null,hora_llegada_estimada:null});
  await repo.actualizar('reprogramaciones',rep.id,{estado:'APLICADA',aplicado_en:new Date().toISOString()});
  await evento(repo,hoy,{id_pedido:viaje.id_pedido,id_orden:viaje.id,tipo:'REPROGRAMAR_ENTREGA',origen:'TMS',destino:'ERP',version:act.version,estado:'REPROGRAMADO',actor:ACTORES.jefeTransporte,clave:`REPROG:${rep.id}:APLICADA`,
    resultado:`Viaje ${viaje.numero} v${act.version}: nueva fecha de entrega ${rep.nueva_fecha} (antes ${rep.fecha_anterior}); se libera el vehículo y se vuelve a planificar`,
    detalle:{fecha_anterior:rep.fecha_anterior,nueva_fecha:rep.nueva_fecha,fecha_prometida_original:viaje.fecha_prometida,vehiculo_liberado:viaje.id_vehiculo||null}});
  return act;
}

export async function decidirReprogramacion(repo,{id_reprogramacion,decision,comentario,fecha}={}){
  const rep=await repo.reprogramacion(id_reprogramacion);
  if(!rep)falla('Reprogramación no encontrada.',404);
  if(rep.estado!=='SOLICITADA')falla('Esta reprogramación ya fue decidida.',409);
  if(!['APROBAR','RECHAZAR'].includes(decision))falla('La decisión debe ser aprobar o rechazar.');
  const coment=String(comentario||'').trim().slice(0,200);
  if(decision==='RECHAZAR'&&!coment)falla('Explica por qué se rechaza la reprogramación.');
  const hoy=fecha||fechaLimaHoy();
  const viaje=await repo.viaje(rep.id_orden);
  if(!['PENDIENTE_PLANIFICAR','PLANIFICADO'].includes(viaje.estado))falla('El viaje cambió de estado y ya no puede reprogramarse.',409);
  if(decision==='RECHAZAR'){
    const r=await repo.actualizar('reprogramaciones',rep.id,{estado:'RECHAZADA_JEFATURA',comentario:coment,decidido_por:ACTORES.jefatura,decidido_en:new Date().toISOString()});
    await evento(repo,hoy,{id_pedido:rep.id_pedido,id_orden:rep.id_orden,tipo:'DECIDIR_REPROGRAMACION',origen:'ERP',destino:'TMS',version:viaje.version,estado:'RECHAZADA',actor:ACTORES.jefatura,clave:`REPROG:${rep.id}:DECISION`,
      resultado:`Jefatura Comercial rechazó mover la entrega del viaje ${viaje.numero} al ${rep.nueva_fecha}: ${coment}. Se mantiene el ${rep.fecha_anterior}.`,detalle:{comentario:coment}});
    return {reprogramacion:r,viaje};
  }
  // Si la iniciativa es de Gloria, falta que el cliente acepte; si la pidió el cliente, su pedido ya es la aceptación.
  const necesitaCliente=rep.origen==='GLORIA';
  const r=await repo.actualizar('reprogramaciones',rep.id,{estado:'APROBADA_JEFATURA',comentario:coment||null,decidido_por:ACTORES.jefatura,decidido_en:new Date().toISOString()});
  await evento(repo,hoy,{id_pedido:rep.id_pedido,id_orden:rep.id_orden,tipo:'DECIDIR_REPROGRAMACION',origen:'ERP',destino:'TMS',version:viaje.version,estado:'APROBADA',actor:ACTORES.jefatura,clave:`REPROG:${rep.id}:DECISION`,
    resultado:`Jefatura Comercial aprobó mover la entrega del viaje ${viaje.numero} al ${rep.nueva_fecha}${necesitaCliente?'; falta la aceptación del cliente':''}`,detalle:{comentario:coment||null}});
  if(necesitaCliente)return {reprogramacion:r,viaje};
  const act=await aplicarReprogramacion(repo,viaje,r,hoy);
  return {reprogramacion:{...r,estado:'APLICADA'},viaje:act};
}

export async function responderReprogramacion(repo,{id_reprogramacion,aceptar,fecha}={}){
  const rep=await repo.reprogramacion(id_reprogramacion);
  if(!rep)falla('Reprogramación no encontrada.',404);
  if(rep.estado!=='APROBADA_JEFATURA'||rep.origen!=='GLORIA')falla('Esta reprogramación no espera respuesta del cliente.',409);
  const hoy=fecha||fechaLimaHoy();
  const viaje=await repo.viaje(rep.id_orden);
  if(!['PENDIENTE_PLANIFICAR','PLANIFICADO'].includes(viaje.estado))falla('El viaje cambió de estado y ya no puede reprogramarse.',409);
  if(!aceptar){
    const r=await repo.actualizar('reprogramaciones',rep.id,{estado:'RECHAZADA_CLIENTE'});
    await evento(repo,hoy,{id_pedido:rep.id_pedido,id_orden:rep.id_orden,tipo:'RESPONDER_REPROGRAMACION',origen:'CRM',destino:'TMS',version:viaje.version,estado:'RECHAZADA',actor:ACTORES.cliente,clave:`REPROG:${rep.id}:CLIENTE`,
      resultado:`El cliente no aceptó entregar el ${rep.nueva_fecha}: el viaje ${viaje.numero} sigue para el ${rep.fecha_anterior}; gestión manual si no puede cumplirse`,detalle:{}});
    return {reprogramacion:r,viaje};
  }
  await evento(repo,hoy,{id_pedido:rep.id_pedido,id_orden:rep.id_orden,tipo:'RESPONDER_REPROGRAMACION',origen:'CRM',destino:'TMS',version:viaje.version,estado:'ACEPTADA',actor:ACTORES.cliente,clave:`REPROG:${rep.id}:CLIENTE`,
    resultado:`El cliente aceptó entregar el ${rep.nueva_fecha}`,detalle:{}});
  const act=await aplicarReprogramacion(repo,viaje,rep,hoy);
  return {reprogramacion:{...rep,estado:'APLICADA'},viaje:act};
}

// ---------- Excepción: accidente, bloqueo o avería en ruta ----------
// El conductor reporta (evidencia); el agente calcula el efecto sobre la llegada y la ventana y alerta; decide el jefe de transporte.
// El agente no promete fecha al cliente ni toca el producto: si hay cadena de frío avisa a Calidad (S11, alertas, agentes y límites; IoT).
const TIPOS_INCIDENTE=['ACCIDENTE','BLOQUEO','AVERIA'];

/** Una posición se identifica por una referencia (calle, distrito) y/o coordenadas; nunca se inventa. */
function validarUbicacion(referencia,lat,lng){
  const ref=String(referencia||'').trim();
  const hay=x=>x!==undefined&&x!==null&&x!=='';
  if(hay(lat)!==hay(lng))falla('Indica latitud y longitud juntas, o solo la referencia.');
  let la=null,lo=null;
  if(hay(lat)){la=Number(lat);lo=Number(lng);if(!Number.isFinite(la)||!Number.isFinite(lo)||la<-90||la>90||lo<-180||lo>180)falla('Las coordenadas no son válidas (latitud de -90 a 90, longitud de -180 a 180).');}
  if(!ref&&la===null)falla('Indica dónde está el vehículo: una referencia (calle, distrito) o las coordenadas.');
  if(ref.length>150)falla('La referencia de ubicación es demasiado larga (máximo 150 caracteres).');
  return {referencia:ref||null,lat:la,lng:lo};
}
const textoUbicacion=u=>[u.referencia,u.lat!==null&&u.lat!==undefined?`(${u.lat}, ${u.lng})`:null].filter(Boolean).join(' ');

async function anotarUbicacion(repo,viaje,u,{momento,hoy,fuente='CONDUCTOR',motivo=null}){
  return evento(repo,hoy,{id_pedido:viaje.id_pedido,id_orden:viaje.id,tipo:'LECTURA_UBICACION',origen:'TMS',destino:'ERP',version:viaje.version,estado:'REGISTRADA',actor:ACTORES.conductor,
    resultado:`Viaje ${viaje.numero}: ${textoUbicacion(u)} a las ${momento}${motivo?` (${motivo})`:''}`,
    detalle:{...u,momento,fuente,contexto:viaje.numero,vehiculo:viaje.id_vehiculo,motivo}});
}

/** El conductor reporta dónde está. Sin telemática conectada, el reporte hace de lectura de posición (mismo contrato: identificador, momento, contexto). */
// Supuestos G6 (no están en las PPT): frecuencia mínima entre posiciones, tolerancia de «mismo punto» y minutos sin señal.
export const GPS={min_intervalo_s:5,mismo_punto_m:20,mismo_punto_s:60,sin_senal_min:5,eta_cada_s:60};
const metros=(a,b,c,d)=>{const R=6371000,r=x=>x*Math.PI/180,dl=r(c-a),dn=r(d-b);const h=Math.sin(dl/2)**2+Math.cos(r(a))*Math.cos(r(c))*Math.sin(dn/2)**2;return 2*R*Math.asin(Math.sqrt(h));};
const horaLima=(ms)=>new Intl.DateTimeFormat('en-GB',{timeZone:'America/Lima',hour:'2-digit',minute:'2-digit',hourCycle:'h23'}).format(new Date(ms));
const diaLima=ms=>new Intl.DateTimeFormat('en-CA',{timeZone:'America/Lima'}).format(new Date(ms));
const esGps=e=>e.tipo==='LECTURA_UBICACION'&&String(e.detalle?.fuente||'').startsWith('GPS');

/** Posición que envía el celular del conductor (Geolocation). El servidor fija la hora; el navegador solo aporta coordenadas.
 *  Se descartan envíos demasiado seguidos o del mismo punto para no llenar la bitácora, que es inmutable. */
export async function registrarPosicionGps(repo,{id_orden,lat,lng,precision_m,simulado,fecha,ahora,ruta={ubicarDestino,rutaPorCalles}}={}){
  const viaje=await repo.viaje(id_orden);
  if(!viaje)falla('Viaje no encontrado.',404);
  if(viaje.estado!=='EN_RUTA')falla('El seguimiento GPS solo se registra mientras el viaje está en ruta.',409);
  const la=Number(lat),lo=Number(lng);
  if(lat===undefined||lat===null||lat===''||lng===undefined||lng===null||lng===''||!Number.isFinite(la)||!Number.isFinite(lo)||la<-90||la>90||lo<-180||lo>180)falla('Las coordenadas no son válidas.');
  const pr=precision_m===undefined||precision_m===null||precision_m===''?null:Math.round(Number(precision_m));
  if(pr!==null&&(!Number.isFinite(pr)||pr<0||pr>100000))falla('La precisión debe estar entre 0 y 100000 metros.');
  const t=Number.isFinite(ahora)?ahora:Date.now();
  const fuente=simulado===true?'GPS_SIMULADO':'GPS';
  const previas=(await repo.eventosTms(viaje.id_pedido)).filter(e=>esGps(e)&&e.id_orden===viaje.id);
  const ult=previas.at(-1);
  if(ult){
    const dt=(t-(ult.detalle?.recibido_ms||0))/1000;
    const d=metros(la,lo,ult.detalle.lat,ult.detalle.lng);
    if(dt<GPS.min_intervalo_s||(d<GPS.mismo_punto_m&&dt<GPS.mismo_punto_s))return {omitida:true,motivo:dt<GPS.min_intervalo_s?'demasiado seguido':'mismo punto'};
  }
  const momento=horaLima(t);
  const u={referencia:null,lat:la,lng:lo};
  const hoy=fecha||fechaLimaHoy();
  // Tiempo restante por calles hasta el cliente, como máximo una vez por minuto; si el servicio falla se conserva la última estimación.
  let eta=null;
  const ultEta=[...previas].reverse().find(x=>x.detalle?.eta);
  if(ultEta&&t-(ultEta.detalle.eta.calculada_ms||0)<GPS.eta_cada_s*1000)eta=ultEta.detalle.eta;
  else{
    let dest=(await repo.eventosTms(viaje.id_pedido)).find(x=>x.tipo==='DESTINO_UBICADO'&&x.id_orden===viaje.id)?.detalle;
    if(!dest){
      const d=await ruta.ubicarDestino({direccion:viaje.destino?.direccion,distrito:viaje.destino?.distrito}).catch(()=>null);
      if(d){await evento(repo,hoy,{id_pedido:viaje.id_pedido,id_orden:viaje.id,tipo:'DESTINO_UBICADO',origen:'TMS',destino:'ERP',version:viaje.version,estado:'REGISTRADA',actor:ACTORES.tms,clave:`DESTINO:${viaje.id}`,
        resultado:`Viaje ${viaje.numero}: destino ubicado${d.nivel==='DISTRITO'?' (aproximado, centro del distrito)':''}`,detalle:d});dest=d;}
    }
    if(dest){
      const r=await ruta.rutaPorCalles({lat:la,lng:lo},{lat:dest.lat,lng:dest.lng}).catch(()=>null);
      if(r)eta={minutos:r.minutos,km:r.km,hora_llegada:horaLima(t+r.minutos*60000),calculada_ms:t,destino_aproximado:dest.nivel==='DISTRITO'};
    }
    if(!eta&&ultEta)eta=ultEta.detalle.eta;
  }
  const e=await evento(repo,hoy,{id_pedido:viaje.id_pedido,id_orden:viaje.id,tipo:'LECTURA_UBICACION',origen:'TMS',destino:'ERP',version:viaje.version,estado:'REGISTRADA',actor:ACTORES.conductor,
    resultado:`Viaje ${viaje.numero}: ${fuente} (${la.toFixed(5)}, ${lo.toFixed(5)})${pr!==null?` ±${pr} m`:''} a las ${momento}`,
    detalle:{...u,momento,fuente,precision_m:pr,recibido_ms:t,contexto:viaje.numero,vehiculo:viaje.id_vehiculo,motivo:null,eta}});
  return {ubicacion:e,omitida:false,eta};
}

export async function registrarUbicacion(repo,{id_orden,referencia,lat,lng,hora:h,fecha}={}){
  const viaje=await repo.viaje(id_orden);
  if(!viaje)falla('Viaje no encontrado.',404);
  if(!['EN_RUTA','EN_DESTINO'].includes(viaje.estado))falla('La ubicación se reporta mientras el viaje está en ruta.',409);
  const u=validarUbicacion(referencia,lat,lng);
  const momento=hora(h,'La hora del reporte');
  const e=await anotarUbicacion(repo,viaje,u,{momento,hoy:fecha||fechaLimaHoy()});
  return {ubicacion:e};
}
const aHora=min=>`${String(Math.floor(min/60)).padStart(2,'0')}:${String(min%60).padStart(2,'0')}`;
const llegadaConDemora=(v,demora)=>{const t=minutos(v.hora_llegada_estimada)+demora;if(t>=1440)falla('La demora lleva la llegada al día siguiente: se gestiona como reprogramación o retorno.',409);return aHora(t);};

export async function registrarIncidente(repo,{id_orden,tipo,descripcion,demora_min,sin_estimacion,ubicacion,lat,lng,inoperable,hora:h,fecha}={}){
  const viaje=await repo.viaje(id_orden);
  if(!viaje)falla('Viaje no encontrado.',404);
  if(viaje.estado!=='EN_RUTA')falla('Solo se reporta un incidente en ruta mientras el viaje está en camino.',409);
  if(!TIPOS_INCIDENTE.includes(tipo))falla('Indica el tipo de incidente: accidente, bloqueo o avería.');
  const desc=String(descripcion||'').trim();
  if(!desc)falla('Describe lo ocurrido: es la evidencia del incidente.');
  if(desc.length>300)falla('La descripción es demasiado larga (máximo 300 caracteres).');
  // «No se puede estimar» es un dato válido: se declara en lugar de inventar una demora (S11: declarar qué no se sabe todavía).
  const sinEst=sin_estimacion===true||sin_estimacion==='true';
  const demora=sinEst?0:entero(demora_min,'La demora estimada (minutos)',0,480);
  const sinMarcha=inoperable===true||inoperable==='true';
  const donde=validarUbicacion(ubicacion,lat,lng);
  if(!sinEst&&sinMarcha&&demora===0)falla('Si el vehículo no puede continuar, estima la demora del reemplazo (minutos).');
  const momento=hora(h,'La hora del incidente');
  const hoy=fecha||fechaLimaHoy();
  if((await repo.incidentes(viaje.id_pedido)).some(i=>i.id_orden===viaje.id&&i.estado==='ABIERTO'))falla('Este viaje ya tiene un incidente por resolver.',409);
  const eta=sinEst?null:llegadaConDemora(viaje,demora);
  const inc=await repo.insertar('incidentes_ruta',{id_pedido:viaje.id_pedido,id_orden:viaje.id,tipo,descripcion:desc,demora_min:demora,inoperable:sinMarcha,hora:momento,eta_prevista:eta,sin_estimacion:sinEst,ubicacion:textoUbicacion(donde),estado:'ABIERTO'});
  const fuera=sinEst?null:minutos(eta)>minutos(viaje.ventana.split('-')[1]);
  await evento(repo,hoy,{id_pedido:viaje.id_pedido,id_orden:viaje.id,tipo:'INCIDENTE_EN_RUTA',origen:'TMS',destino:'ERP',version:viaje.version,estado:'ABIERTO',actor:ACTORES.conductor,clave:`INCIDENTE:${inc.id}`,
    resultado:`Viaje ${viaje.numero}: ${tipo.toLowerCase()} a las ${momento} en ${textoUbicacion(donde)} (${desc}); ${sinEst?'demora NO estimable: llegada sin hora prevista':`demora estimada ${demora} min, llegada prevista ${eta}${fuera?' (fuera de la ventana)':''}`}${sinMarcha?'; el vehículo no puede continuar':''}`,
    detalle:{tipo,descripcion:desc,ubicacion:donde,sin_estimacion:sinEst,demora_min:sinEst?null:demora,inoperable:sinMarcha,eta_prevista:eta,fuera_de_ventana:fuera,vehiculo:viaje.id_vehiculo,prioridad:'ALTA',plazo:hoy,responsable:RESPONSABLES_TMS.transporte}});
  // La posición del incidente también queda como lectura de ubicación: es la última conocida del viaje.
  await anotarUbicacion(repo,viaje,donde,{momento,hoy,motivo:`incidente: ${tipo.toLowerCase()}`});
  return {incidente:inc,eta_prevista:eta,fuera_de_ventana:fuera,sin_estimacion:sinEst};
}

/** Cuando por fin se puede estimar, el jefe de transporte o el conductor registra la demora y el agente recalcula la llegada prevista. */
export async function estimarIncidente(repo,{id_incidente,demora_min,fecha}={}){
  const inc=await repo.incidente(id_incidente);
  if(!inc)falla('Incidente no encontrado.',404);
  if(inc.estado!=='ABIERTO')falla('Este incidente ya fue resuelto.',409);
  const viaje=await repo.viaje(inc.id_orden);
  if(viaje.estado!=='EN_RUTA')falla('El viaje ya no está en ruta.',409);
  const demora=entero(demora_min,'La demora estimada (minutos)',0,480);
  if(inc.inoperable&&demora===0)falla('Si el vehículo no puede continuar, estima la demora del reemplazo (minutos).');
  const hoy=fecha||fechaLimaHoy();
  const eta=llegadaConDemora(viaje,demora);
  const fuera=minutos(eta)>minutos(viaje.ventana.split('-')[1]);
  const previas=(await repo.eventosTms(viaje.id_pedido)).filter(e=>e.tipo==='ACTUALIZAR_ESTIMACION'&&e.detalle?.id_incidente===inc.id).length;
  const act=await repo.actualizar('incidentes_ruta',inc.id,{demora_min:demora,eta_prevista:eta,sin_estimacion:false});
  await evento(repo,hoy,{id_pedido:viaje.id_pedido,id_orden:viaje.id,tipo:'ACTUALIZAR_ESTIMACION',origen:'TMS',destino:'ERP',version:viaje.version,estado:'ESTIMADO',actor:ACTORES.jefeTransporte,clave:`INCIDENTE:${inc.id}:EST:${previas+1}`,
    resultado:`Viaje ${viaje.numero}: demora estimada ${demora} min, llegada prevista ${eta}${fuera?' (fuera de la ventana: informar al cliente)':''}`,
    detalle:{id_incidente:inc.id,demora_min:demora,eta_prevista:eta,fuera_de_ventana:fuera}});
  return {incidente:act,eta_prevista:eta,fuera_de_ventana:fuera};
}

export async function resolverIncidente(repo,{id_incidente,opcion,id_vehiculo,comentario,fecha}={}){
  const inc=await repo.incidente(id_incidente);
  if(!inc)falla('Incidente no encontrado.',404);
  if(inc.estado!=='ABIERTO')falla('Este incidente ya fue resuelto.',409);
  if(!['CONTINUAR','REEMPLAZAR_VEHICULO'].includes(opcion))falla('Elige cómo se resuelve: continuar o reemplazar el vehículo.');
  if(inc.sin_estimacion)falla('Aún no hay una estimación de la demora: regístrala antes de resolver. El agente no inventa la hora de llegada.',409);
  const viaje=await repo.viaje(inc.id_orden);
  if(viaje.estado!=='EN_RUTA')falla('El viaje ya no está en ruta.',409);
  const coment=String(comentario||'').trim().slice(0,200);
  const hoy=fecha||fechaLimaHoy();
  let vehiculoNuevo=null;
  if(opcion==='CONTINUAR'){
    if(inc.inoperable)falla('El vehículo no puede continuar: hay que reemplazarlo.',409);
  }else{
    if(!inc.inoperable)falla('El vehículo puede continuar: el reemplazo se reserva para cuando no puede seguir.',409);
    const flota=await repo.flota(),activos=await repo.viajesActivos();
    vehiculoNuevo=flota.find(x=>x.id_vehiculo===id_vehiculo);
    if(!vehiculoNuevo)falla('Elige el vehículo de reemplazo.',404);
    if(vehiculoNuevo.tipo!==viaje.requisito)falla(`El reemplazo debe ser ${viaje.requisito.toLowerCase()} (la carga lo exige).`,409);
    if(vehiculoNuevo.estado!=='DISPONIBLE')falla(`El vehículo ${vehiculoNuevo.id_vehiculo} está en ${String(vehiculoNuevo.estado).toLowerCase()}.`,409);
    if(activos.some(a=>a.id_vehiculo===vehiculoNuevo.id_vehiculo))falla(`El vehículo ${vehiculoNuevo.id_vehiculo} ya está asignado a otro viaje.`,409);
    if(Number(vehiculoNuevo.capacidad_cajas)<Number(viaje.cajas))falla(`El vehículo ${vehiculoNuevo.id_vehiculo} carga ${vehiculoNuevo.capacidad_cajas} cajas y el viaje lleva ${viaje.cajas}.`,409);
  }
  const eta=llegadaConDemora(viaje,inc.demora_min);
  const cambios={hora_llegada_estimada:eta};
  if(vehiculoNuevo){
    await repo.marcarVehiculo(viaje.id_vehiculo,'AVERIADO');
    Object.assign(cambios,{id_vehiculo:vehiculoNuevo.id_vehiculo,conductor:vehiculoNuevo.conductor});
    // La guía debe reflejar el vehículo y el conductor que realmente transportan la carga.
    const g=guiaVigente(await repo.guias(viaje.id_pedido),viaje.id);
    if(g)await repo.actualizar('guias_remision',g.id,{vehiculo:{id_vehiculo:vehiculoNuevo.id_vehiculo,placa:vehiculoNuevo.placa,tipo:viaje.requisito},conductor:vehiculoNuevo.conductor});
  }
  const act=await repo.actualizar('ordenes_transporte',viaje.id,cambios);
  const r=await repo.actualizar('incidentes_ruta',inc.id,{estado:'RESUELTO',opcion,id_vehiculo_reemplazo:vehiculoNuevo?.id_vehiculo||null,eta_nueva:eta,comentario:coment||null,decidido_por:ACTORES.jefeTransporte,decidido_en:new Date().toISOString()});
  const fuera=minutos(eta)>minutos(viaje.ventana.split('-')[1]);
  await evento(repo,hoy,{id_pedido:viaje.id_pedido,id_orden:viaje.id,tipo:'RESOLVER_INCIDENTE',origen:'TMS',destino:'ERP',version:viaje.version,estado:'RESUELTO',actor:ACTORES.jefeTransporte,clave:`INCIDENTE:${inc.id}:RESUELTO`,
    resultado:`Viaje ${viaje.numero}: ${opcion==='CONTINUAR'?'continúa':`se transborda a ${vehiculoNuevo.id_vehiculo}`}; nueva llegada prevista ${eta}${fuera?' (fuera de la ventana: informar al cliente)':''}`,
    detalle:{opcion,vehiculo_anterior:viaje.id_vehiculo,vehiculo_reemplazo:vehiculoNuevo?.id_vehiculo||null,eta_nueva:eta,fuera_de_ventana:fuera,comentario:coment||null}});
  return {incidente:r,viaje:act,eta_nueva:eta,fuera_de_ventana:fuera};
}

// ---------- Excepción: la confirmación de entrega no llega al ERP (conciliación) ----------
// Toda confirmación crítica deja un acuse. Si el ERP no lo da, el pedido no avanza en el ERP, no se factura y se reintenta SIN duplicar
// (la clave de idempotencia es la misma). Si el reintento no basta, la persona concilia con evidencia: alternativa manual (S11/S14).
const MAX_INTENTOS_AUTOMATICOS=3;

async function erpDisponible(repo){return (await repo.simulacion('erp_disponible','SI'))==='SI';}

async function enviarAlERP(repo,{viaje,tipo,clave,hoy,resumen}){
  const previo=(await repo.acuses(viaje.id_pedido)).find(a=>a.clave===clave);
  if(previo)return previo; // el mismo evento no se procesa dos veces
  const ok=await erpDisponible(repo);
  const a=await repo.insertar('acuses_erp',{id_pedido:viaje.id_pedido,id_orden:viaje.id,tipo,clave,estado:ok?'RECIBIDO':'NO_RECIBIDO',intentos:1,detalle:{resumen,viaje:viaje.numero}});
  if(ok){
    await sincronizarEstadoPedido(repo,viaje.id_pedido,hoy);
    await evento(repo,hoy,{id_pedido:viaje.id_pedido,id_orden:viaje.id,tipo:'ACUSE_ERP',origen:'ERP',destino:'TMS',version:viaje.version,estado:'RECIBIDO',actor:ACTORES.erp,clave:`ACUSE:${a.id}:1`,
      resultado:`El ERP recibió ${tipo} del viaje ${viaje.numero} (${resumen})`,detalle:{evento:clave,intento:1}});
  }else{
    await evento(repo,hoy,{id_pedido:viaje.id_pedido,id_orden:viaje.id,tipo:'SIN_ACUSE_ERP',origen:'TMS',destino:'ERP',version:viaje.version,estado:'NO_RECIBIDO',actor:ACTORES.tms,clave:`ACUSE:${a.id}:1`,
      resultado:`El ERP no confirmó la recepción de ${tipo} del viaje ${viaje.numero} (intento 1): el pedido no avanza en el ERP y no se factura hasta conciliar`,
      detalle:{evento:clave,intento:1,prioridad:'ALTA',plazo:hoy,responsable:RESPONSABLES_TMS.transporte,evidencia:{viaje:viaje.numero,resumen}}});
  }
  return a;
}

export async function reintentarEnvioERP(repo,{id_acuse,fecha}={}){
  const a=await repo.acuse(id_acuse);
  if(!a)falla('Acuse no encontrado.',404);
  if(a.estado!=='NO_RECIBIDO')falla('Este envío ya fue recibido o conciliado: no se reenvía.',409);
  const hoy=fecha||fechaLimaHoy();
  const viaje=await repo.viaje(a.id_orden);
  const n=a.intentos+1,ok=await erpDisponible(repo);
  const act=await repo.actualizar('acuses_erp',a.id,ok?{estado:'RECIBIDO',intentos:n,ultimo_intento:new Date().toISOString(),resuelto_en:new Date().toISOString(),resuelto_por:ACTORES.tms}:{intentos:n,ultimo_intento:new Date().toISOString()});
  if(ok){
    await sincronizarEstadoPedido(repo,a.id_pedido,hoy);
    await evento(repo,hoy,{id_pedido:a.id_pedido,id_orden:a.id_orden,tipo:'ACUSE_ERP',origen:'ERP',destino:'TMS',version:viaje.version,estado:'RECIBIDO',actor:ACTORES.erp,clave:`ACUSE:${a.id}:${n}`,
      resultado:`Reintento ${n}: el ERP recibió ${a.tipo} del viaje ${viaje.numero}; sin duplicar la entrega (misma clave ${a.clave})`,detalle:{evento:a.clave,intento:n}});
  }else{
    await evento(repo,hoy,{id_pedido:a.id_pedido,id_orden:a.id_orden,tipo:'SIN_ACUSE_ERP',origen:'TMS',destino:'ERP',version:viaje.version,estado:'NO_RECIBIDO',actor:ACTORES.tms,clave:`ACUSE:${a.id}:${n}`,
      resultado:`Reintento ${n}: el ERP sigue sin confirmar ${a.tipo} del viaje ${viaje.numero}${n>=MAX_INTENTOS_AUTOMATICOS?'; se agotaron los reintentos: conciliar manualmente':''}`,
      detalle:{evento:a.clave,intento:n,prioridad:'ALTA',plazo:hoy,responsable:RESPONSABLES_TMS.transporte}});
  }
  return {acuse:act,recibido:ok,intentos:n};
}

export async function conciliarManual(repo,{id_acuse,evidencia,fecha}={}){
  const a=await repo.acuse(id_acuse);
  if(!a)falla('Acuse no encontrado.',404);
  if(a.estado!=='NO_RECIBIDO')falla('Este envío ya fue recibido o conciliado.',409);
  const ev=String(evidencia||'').trim();
  if(ev.length<10)falla('Anota la evidencia de la conciliación (por ejemplo, quién la registró en el ERP y con qué documento).');
  if(ev.length>300)falla('La evidencia es demasiado larga (máximo 300 caracteres).');
  const hoy=fecha||fechaLimaHoy();
  const viaje=await repo.viaje(a.id_orden);
  const act=await repo.actualizar('acuses_erp',a.id,{estado:'CONCILIADO',evidencia:ev,resuelto_por:ACTORES.jefeTransporte,resuelto_en:new Date().toISOString()});
  await sincronizarEstadoPedido(repo,a.id_pedido,hoy);
  await evento(repo,hoy,{id_pedido:a.id_pedido,id_orden:a.id_orden,tipo:'CONCILIACION_MANUAL',origen:'TMS',destino:'ERP',version:viaje.version,estado:'CONCILIADO',actor:ACTORES.jefeTransporte,clave:`ACUSE:${a.id}:CONCILIADO`,
    resultado:`Viaje ${viaje.numero}: ${a.tipo} conciliada manualmente con el ERP (${ev})`,detalle:{evento:a.clave,evidencia:ev,intentos:a.intentos}});
  return {acuse:act};
}

/** Interruptor para PROBAR la excepción: simula que el ERP no está disponible. No existe en producción. */
export async function simularERP(repo,{disponible}={}){
  await repo.setSimulacion('erp_disponible',disponible===false?'NO':'SI');
  return {disponible:disponible!==false};
}

// ---------- Excepción: entrega fallida o rechazo, con retorno de cajas al almacén ----------
// El conductor registra lo ocurrido en el destino (evidencia); luego las cajas vuelven al almacén, donde entran como lote EN INSPECCIÓN:
// Calidad decide si se liberan o se bloquean y recién entonces se ubican (no vuelven a ser stock por sí solas). El agente no decide el
// reenvío ni el cierre del saldo: lo decide Jefatura Comercial (autoridad sobre la promesa).
const pendienteDe=viaje=>viaje.lineas.map(l=>({id_producto:l.id_producto,pendiente:l.lotes.reduce((t,x)=>t+Number(x.cajas)-Number(x.entregadas||0)-Number(x.devueltas||0),0)}));

export async function registrarEntregaFallida(repo,{id_orden,motivo,observacion,hora:h,fecha}={}){
  const viaje=await repo.viaje(id_orden);
  if(!viaje)falla('Viaje no encontrado.',404);
  if(viaje.estado!=='EN_DESTINO')falla(viaje.estado==='EN_RUTA'?'Registra primero la llegada al cliente.':`El viaje ${viaje.numero} ya está ${String(viaje.estado).replaceAll('_',' ').toLowerCase()}.`,409);
  if(!Object.hasOwn(MOTIVOS_FALLA,motivo))falla('Elige el motivo de la entrega fallida.');
  const obs=String(observacion||'').trim().slice(0,300);
  if(!obs)falla('Describe lo ocurrido: es la evidencia de la entrega fallida.');
  const momento=hora(h,'La hora');
  const hoy=fecha||fechaLimaHoy();
  const act=await repo.actualizar('ordenes_transporte',viaje.id,{estado:'ENTREGA_FALLIDA'});
  const guia=guiaVigente(await repo.guias(viaje.id_pedido),viaje.id);
  if(guia)await repo.actualizar('guias_remision',guia.id,{estado:'NO_ENTREGADA'});
  await evento(repo,hoy,{id_pedido:viaje.id_pedido,id_orden:viaje.id,tipo:'ENTREGA_FALLIDA',origen:'TMS',destino:'ERP',version:viaje.version,estado:'FALLIDA',actor:ACTORES.conductor,clave:`FALLIDA:${viaje.id}`,
    resultado:`Viaje ${viaje.numero}: no se entregó a las ${momento} (${MOTIVOS_FALLA[motivo]}: ${obs}); ${viaje.cajas} cajas vuelven al almacén`,
    detalle:{motivo,observacion:obs,hora:momento,guia:guia?.numero||null,prioridad:'ALTA',plazo:hoy,responsable:RESPONSABLES_TMS.comercial,evidencia:{viaje:viaje.numero,motivo,observacion:obs}}});
  return {viaje:act};
}

export async function registrarRetorno(repo,{id_orden,lineas,condicion,observacion,hora:h,fecha}={}){
  const viaje=await repo.viaje(id_orden);
  if(!viaje)falla('Viaje no encontrado.',404);
  const pend=pendienteDe(viaje);
  if(!['ENTREGA_FALLIDA','ENTREGADO_CON_DIFERENCIA'].includes(viaje.estado)||!suma(pend,p=>p.pendiente))
    falla('El viaje no tiene cajas pendientes de retornar al almacén.',409);
  if(!Object.hasOwn(CONDICIONES_RETORNO,condicion))falla('Indica en qué condición vuelve la mercadería.');
  const obs=String(observacion||'').trim().slice(0,300);
  if(condicion!=='BUEN_ESTADO'&&!obs)falla('Describe el estado de la mercadería devuelta.');
  if(!Array.isArray(lineas)||!lineas.length)falla('Anota las cajas que vuelven de cada producto.');
  for(const x of lineas)if(!pend.some(p=>p.id_producto===x.id_producto))falla(`El producto ${x.id_producto} no viaja en ${viaje.numero}.`);
  const momento=hora(h,'La hora de llegada al almacén');
  const hoy=fecha||fechaLimaHoy();
  const dev=[];
  for(const p of pend){
    const dato=lineas.find(x=>x.id_producto===p.id_producto);
    const n=dato===undefined?0:entero(dato.cajas,`Cajas devueltas de ${p.id_producto}`,0,p.pendiente);
    if(n>0)dev.push({id_producto:p.id_producto,cajas:n});
  }
  if(!dev.length)falla('Anota al menos una caja devuelta.');
  const ctx=await cargarContextoAlmacen(repo,viaje.id_pedido,{fecha:hoy});
  const carga=ctx.datos.cargas.find(c=>c.id===viaje.id_carga);
  const lineasViaje=JSON.parse(JSON.stringify(viaje.lineas));
  const nuevos=[];
  for(const d of dev){
    let resto=d.cajas;
    for(const t of lineasViaje.find(l=>l.id_producto===d.id_producto).lotes){
      const libre=Number(t.cajas)-Number(t.entregadas||0)-Number(t.devueltas||0);
      const x=Math.min(resto,libre);
      if(x<=0)continue;
      const orig=ctx.inv.lotes.find(l=>l.id_lote===t.id_lote);
      const idNuevo=`RET-${t.id_lote}-${ctx.inv.lotes.filter(l=>l.id_lote.startsWith(`RET-${t.id_lote}-`)).length+1+nuevos.filter(n=>n.id_lote.startsWith(`RET-${t.id_lote}-`)).length}`;
      // Lote nuevo EN INSPECCIÓN: lo devuelto no se mezcla con el stock liberado hasta que Calidad decida.
      await repo.crearLote({id_lote:idNuevo,id_producto:d.id_producto,almacen:orig.almacen,cajas:x,calidad:'EN_INSPECCION',fecha_vencimiento:f10(orig.fecha_vencimiento)});
      nuevos.push({id_lote:idNuevo,id_lote_origen:t.id_lote,id_producto:d.id_producto,cajas:x});
      t.devueltas=Number(t.devueltas||0)+x;resto-=x;
      if(resto<=0)break;
    }
  }
  const cargaAct=await registrarRetornoCarga(repo,{carga,lotes:nuevos.map(n=>({id_lote:n.id_lote_origen,cajas:n.cajas}))});
  const quedan=suma(pendienteDe({lineas:lineasViaje}),p=>p.pendiente);
  const estadoNuevo=quedan===0&&viaje.estado==='ENTREGA_FALLIDA'?'RETORNADO':viaje.estado;
  const act=await repo.actualizar('ordenes_transporte',viaje.id,{estado:estadoNuevo,lineas:lineasViaje});
  const guia=guiaVigente(await repo.guias(viaje.id_pedido),viaje.id);
  if(guia&&estadoNuevo==='RETORNADO')await repo.actualizar('guias_remision',guia.id,{estado:'RETORNADA'});
  await sincronizarEstadoPedido(repo,viaje.id_pedido,hoy);
  const previos=(await repo.eventosTms(viaje.id_pedido)).filter(e=>e.tipo==='RETORNO_ALMACEN'&&e.id_orden===viaje.id).length;
  const total=suma(nuevos,n=>n.cajas);
  const frio=viaje.requisito==='REFRIGERADO';
  await evento(repo,hoy,{id_pedido:viaje.id_pedido,id_orden:viaje.id,tipo:'RETORNO_ALMACEN',origen:'TMS',destino:'WMS',version:viaje.version,estado:quedan===0?'RETORNO_COMPLETO':'RETORNO_PARCIAL',actor:ACTORES.operario,clave:`RETORNO:${viaje.id}:${previos+1}`,
    resultado:`Viaje ${viaje.numero}: vuelven ${total} cajas al almacén a las ${momento} (${CONDICIONES_RETORNO[condicion].toLowerCase()}); entran como lote(s) ${nuevos.map(n=>n.id_lote).join(', ')} en inspección`,
    detalle:{condicion,observacion:obs||null,lotes:nuevos,guia:guia?.numero||null,prioridad:'ALTA',plazo:hoy,responsable:RESPONSABLES_TMS.calidad,evidencia:{viaje:viaje.numero,condicion,frio}}});
  return {lotes:nuevos,viaje:act,carga:cargaAct,pendiente:quedan};
}

// ---------- Excepción: sin vehículo con capacidad → dividir el viaje ----------
// El agente propone cómo repartir la carga entre los vehículos libres del tipo requerido; el jefe de transporte confirma. Cada parte es un
// viaje con su guía y su constancia: una entrega partida son dos compromisos (el indicador los cuenta por separado).
const MAX_PARTES=4;
export function proponerDivision({viaje,flota,viajesActivos}){
  const ocupados=new Set(viajesActivos.filter(v=>v.id!==viaje.id&&v.id_vehiculo).map(v=>v.id_vehiculo));
  const libres=flota.filter(v=>v.tipo===viaje.requisito&&v.estado==='DISPONIBLE'&&!ocupados.has(v.id_vehiculo)).sort((a,b)=>b.capacidad_cajas-a.capacidad_cajas||a.id_vehiculo.localeCompare(b.id_vehiculo));
  const capacidad=suma(libres,v=>v.capacidad_cajas);
  const partes=[];let resto=Number(viaje.cajas);
  for(const v of libres){if(resto<=0)break;const x=Math.min(Number(v.capacidad_cajas),resto);partes.push({id_vehiculo:v.id_vehiculo,cajas:x});resto-=x;}
  if(resto>0)return {posible:false,partes:[],motivo:`Aun usando todos los vehículos ${viaje.requisito.toLowerCase()}s libres (${capacidad} cajas) faltan ${resto} cajas de capacidad. Opciones humanas: esperar un vehículo, reprogramar o dividir en días distintos.`};
  if(partes.length>MAX_PARTES)return {posible:false,partes:[],motivo:`Hacen falta ${partes.length} vehículos (máximo ${MAX_PARTES} partes por viaje).`};
  return {posible:true,partes,motivo:`${partes.length} viajes: ${partes.map(p=>`${p.id_vehiculo} (${p.cajas})`).join(' + ')}`};
}

export async function dividirViaje(repo,{id_orden,fecha}={}){
  const viaje=await repo.viaje(id_orden);
  if(!viaje)falla('Viaje no encontrado.',404);
  if(viaje.estado!=='PENDIENTE_PLANIFICAR')falla(`El viaje ${viaje.numero} ya está ${String(viaje.estado).replaceAll('_',' ').toLowerCase()}: solo se divide antes de planificarlo.`,409);
  const hoy=fecha||fechaLimaHoy();
  const flota=await repo.flota(),activos=await repo.viajesActivos();
  if(proponerPlan({viaje,flota,viajesActivos:activos}).vehiculo)falla('Hay un vehículo con capacidad para todo el viaje: planifícalo sin dividir.',409);
  const d=proponerDivision({viaje,flota,viajesActivos:activos});
  if(!d.posible)falla(d.motivo,409);
  // Reparto de lotes por parte, respetando el orden de la carga.
  const unidades=viaje.lineas.flatMap(l=>l.lotes.map(t=>({id_producto:l.id_producto,id_lote:t.id_lote,id_ubicacion:t.id_ubicacion,cajas:Number(t.cajas)})));
  const hijos=[];
  for(const [i,p] of d.partes.entries()){
    let resto=p.cajas;const lineas=new Map();
    for(const u of unidades){
      if(resto<=0)break;if(u.cajas<=0)continue;
      const x=Math.min(u.cajas,resto);u.cajas-=x;resto-=x;
      if(!lineas.has(u.id_producto))lineas.set(u.id_producto,{id_producto:u.id_producto,cajas:0,lotes:[]});
      const l=lineas.get(u.id_producto);l.cajas+=x;l.lotes.push({id_lote:u.id_lote,id_ubicacion:u.id_ubicacion,cajas:x});
    }
    const letra='ABCD'[i];
    const hijo=await repo.insertar('ordenes_transporte',{numero:`${viaje.numero}-${letra}`,id_pedido:viaje.id_pedido,id_carga:viaje.id_carga,requisito:viaje.requisito,clave:`${viaje.clave}:P${i+1}`,version:1,
      estado:'PENDIENTE_PLANIFICAR',lineas:[...lineas.values()],cajas:p.cajas,destino:viaje.destino,fecha_prometida:viaje.fecha_prometida,fecha_vigente:viaje.fecha_vigente,id_viaje_origen:viaje.id,fecha:hoy});
    hijos.push(hijo);
  }
  await repo.actualizar('ordenes_transporte',viaje.id,{estado:'DIVIDIDO'});
  await evento(repo,hoy,{id_pedido:viaje.id_pedido,id_orden:viaje.id,tipo:'DIVIDIR_VIAJE',origen:'TMS',destino:'ERP',version:viaje.version,estado:'DIVIDIDO',actor:ACTORES.jefeTransporte,clave:`DIVIDIR:${viaje.id}`,
    resultado:`Viaje ${viaje.numero} (${viaje.cajas} cajas) dividido en ${hijos.length}: ${hijos.map(h=>`${h.numero} (${h.cajas})`).join(', ')}; sin vehículo con capacidad para todo`,
    detalle:{partes:hijos.map(h=>({viaje:h.numero,cajas:h.cajas})),propuesta:d.partes}});
  return {viajes:hijos};
}

// ---------- Vista de seguimiento (Transporte, Jefatura y cliente) ----------
/** Un viaje «tiene GPS» cuando recibió alguna posición del celular; desde entonces se espera una señal cada pocos minutos. */
function estadoGps(ubic,ahora){
  const g=ubic.filter(u=>String(u.fuente||'').startsWith('GPS'));
  if(!g.length)return {activo:false};
  const ult=g.at(-1),min=Math.floor((ahora-(ult.recibido_ms||0))/60000);
  const conEta=g.filter(u=>u.eta).at(-1)?.eta||null;
  return {activo:true,eta:conEta,ultima_ms:ult.recibido_ms,minutos_sin_senal:Math.max(0,min),sin_senal:min>=GPS.sin_senal_min,simulado:ult.fuente==='GPS_SIMULADO'};
}

export async function seguimientoTransporte(repo,id_pedido,{fecha,ahora}={}){
  const t_ahora=Number.isFinite(ahora)?ahora:Date.now();
  const ctx=await cargarContextoAlmacen(repo,id_pedido,{fecha});const {pedido,datos,hoy}=ctx;
  const viajes=await repo.viajes(id_pedido),flota=await repo.flota(),activos=await repo.viajesActivos();
  const constancias=await repo.constancias(id_pedido),eventos=await repo.eventosTms(id_pedido),reprogramaciones=await repo.reprogramaciones(id_pedido),incidentes=await repo.incidentes(id_pedido),guias=await repo.guias(id_pedido),acuses=await repo.acuses(id_pedido),erpDisp=await erpDisponible(repo);
  const ocupados=new Set(activos.filter(v=>v.id_vehiculo).map(v=>v.id_vehiculo));
  const ubicaciones=id=>eventos.filter(e=>e.tipo==='LECTURA_UBICACION'&&e.id_orden===id).map(e=>({hora:e.detalle?.momento,referencia:e.detalle?.referencia,lat:e.detalle?.lat??null,lng:e.detalle?.lng??null,fuente:e.detalle?.fuente,precision_m:e.detalle?.precision_m??null,recibido_ms:e.detalle?.recibido_ms??null,eta:e.detalle?.eta||null,motivo:e.detalle?.motivo||null}));
  const lecturas=id=>eventos.filter(e=>e.tipo==='LECTURA_TEMPERATURA'&&e.id_orden===id).map(e=>({hora:e.detalle?.momento,valor:e.detalle?.valor,estado:e.estado}));
  const sinViaje=datos.cargas.filter(c=>c.estado==='LISTA_PARA_DESPACHO'&&!viajes.some(v=>v.id_carga===c.id));
  const viajesVista=viajes.map(v=>({...v,pendiente_retorno:['ENTREGA_FALLIDA','ENTREGADO_CON_DIFERENCIA'].includes(v.estado)?pendienteDe(v):[],division:v.estado==='PENDIENTE_PLANIFICAR'&&!proponerPlan({viaje:v,flota,viajesActivos:activos}).vehiculo?proponerDivision({viaje:v,flota,viajesActivos:activos}):null,motivo_falla:(eventos.find(e=>e.tipo==='ENTREGA_FALLIDA'&&e.id_orden===v.id)?.detalle)||null,reprogramable:['PENDIENTE_PLANIFICAR','PLANIFICADO'].includes(v.estado)&&!reprogramaciones.some(r=>r.id_orden===v.id&&ABIERTAS.includes(r.estado)),propuesta:v.estado==='PENDIENTE_PLANIFICAR'?proponerPlan({viaje:v,flota,viajesActivos:activos}):null,lecturas:lecturas(v.id),ubicaciones:ubicaciones(v.id).slice(-50),ultima_ubicacion:ubicaciones(v.id).at(-1)||null,gps:estadoGps(ubicaciones(v.id),t_ahora),incidentes:incidentes.filter(i=>i.id_orden===v.id),guia:guiaVigente(guias,v.id),guias_viaje:guias.filter(g=>g.id_orden===v.id),constancia:constancias.find(c=>c.id_orden===v.id)||null}));
  const alertas=[];
  for(const v of viajesVista.filter(x=>x.estado==='EN_RUTA'&&x.gps?.activo&&x.gps.sin_senal))
    alertas.push({tipo:'SIN_SENAL_GPS',prioridad:'MEDIA',plazo:hoy,responsable:RESPONSABLES_TMS.transporte,evidencia:{viaje:v.numero,ultima_ubicacion:v.ultima_ubicacion,minutos_sin_senal:v.gps.minutos_sin_senal,umbral_min:GPS.sin_senal_min},
      mensaje:`${v.numero} lleva ${v.gps.minutos_sin_senal} min sin recibir posición GPS (umbral ${GPS.sin_senal_min} min). Contactar al conductor; la última ubicación conocida es ${v.ultima_ubicacion?.referencia||`(${v.ultima_ubicacion?.lat}, ${v.ultima_ubicacion?.lng})`} a las ${v.ultima_ubicacion?.hora}. El agente no asume que el vehículo está detenido.`});
  // La estimación por calles usa el reloj real: solo se compara con la ventana si el viaje es de hoy.
  for(const v of viajesVista.filter(x=>x.estado==='EN_RUTA'&&x.gps?.eta&&x.ventana&&!x.gps.sin_senal&&(x.fecha_vigente||hoy)===diaLima(t_ahora)&&minutos(x.gps.eta.hora_llegada)>minutos(x.ventana.split('-')[1])))
    alertas.push({tipo:'LLEGADA_FUERA_DE_VENTANA',prioridad:'ALTA',plazo:hoy,responsable:RESPONSABLES_TMS.transporte,evidencia:{viaje:v.numero,eta:v.gps.eta,ventana:v.ventana},
      mensaje:`Por la ruta, ${v.numero} llegaría a las ${v.gps.eta.hora_llegada} (${v.gps.eta.minutos} min, ${v.gps.eta.km} km), fuera de la ventana ${v.ventana} del cliente${v.gps.eta.destino_aproximado?' (destino aproximado al distrito)':''}. Estimación sin tráfico. Decide el jefe de transporte; Comercial avisa al cliente, el agente no promete hora.`});
  for(const v of viajesVista){
    if(v.propuesta&&!v.propuesta.vehiculo)alertas.push({tipo:'SIN_VEHICULO',prioridad:'ALTA',plazo:v.fecha_vigente||hoy,responsable:RESPONSABLES_TMS.transporte,evidencia:{viaje:v.numero,requisito:v.requisito,cajas:v.cajas,descartados:v.propuesta.descartados,division:v.division},
      mensaje:`No hay vehículo ${v.requisito.toLowerCase()} disponible con capacidad para ${v.cajas} cajas (${v.propuesta.descartados.join('; ')||'sin vehículos de ese tipo'}). ${v.division?.posible?`Propuesta del agente: dividir en ${v.division.motivo}.`:`${v.division?.motivo||''}`} Decide el jefe de transporte; el agente no promete una fecha.`});
    const ultima=[...v.lecturas].reverse()[0];
    if(ultima&&ultima.estado==='FUERA_DE_RANGO')alertas.push({tipo:'TEMPERATURA_FUERA_DE_RANGO',prioridad:'ALTA',plazo:hoy,responsable:RESPONSABLES_TMS.calidad,evidencia:{viaje:v.numero,ultima_lectura:ultima,rango:RANGO_TEMPERATURA},
      mensaje:`La última lectura de ${v.numero} (${ultima.valor} ${RANGO_TEMPERATURA.unidad}) está fuera del rango autorizado. Una lectura no prueba por sí sola una no conformidad: Calidad decide.`});
  }
  for(const v of viajesVista.filter(x=>x.estado==='ENTREGA_FALLIDA')){
    const m=v.motivo_falla;
    alertas.push({tipo:'ENTREGA_FALLIDA',prioridad:'ALTA',plazo:hoy,responsable:RESPONSABLES_TMS.comercial,evidencia:{viaje:v.numero,motivo:m?.motivo,observacion:m?.observacion},
      mensaje:`${v.numero} no se entregó (${MOTIVOS_FALLA[m?.motivo]||'sin motivo'}: ${m?.observacion||''}). Las ${suma(v.pendiente_retorno,p=>p.pendiente)} cajas deben volver al almacén y entrar en inspección. Jefatura Comercial decide con el cliente si se reenvía el saldo o se cierra; el agente no promete nueva fecha.`});
  }
  for(const v of viajesVista.filter(x=>x.estado==='ENTREGADO_CON_DIFERENCIA'&&suma(x.pendiente_retorno,p=>p.pendiente)>0))
    alertas.push({tipo:'RETORNO_PENDIENTE',prioridad:'MEDIA',plazo:hoy,responsable:RESPONSABLES_TMS.transporte,evidencia:{viaje:v.numero,pendiente:v.pendiente_retorno},mensaje:`${v.numero} tuvo ${suma(v.pendiente_retorno,p=>p.pendiente)} cajas no recibidas: si el cliente las rechazó, deben volver al almacén para inspección.`});
  for(const a of acuses.filter(x=>x.estado==='NO_RECIBIDO')){
    const v=viajes.find(x=>x.id===a.id_orden);
    alertas.push({tipo:'ENTREGA_NO_RECIBIDA_ERP',prioridad:'ALTA',plazo:hoy,responsable:RESPONSABLES_TMS.transporte,evidencia:{viaje:v?.numero,evento:a.clave,intentos:a.intentos,estado_pedido_en_erp:pedido.estado},
      mensaje:`El ERP no confirmó la entrega de ${v?.numero} (${a.intentos} intento${a.intentos>1?'s':''}). En el ERP el pedido sigue "${String(pedido.estado).replaceAll('_',' ').toLowerCase()}" y no debe facturarse hasta conciliar.${a.intentos>=MAX_INTENTOS_AUTOMATICOS?' Se agotaron los reintentos: concilia manualmente con evidencia.':' Reintenta el envío (no duplica la entrega) o concilia manualmente.'}`});
  }
  for(const i of incidentes.filter(x=>x.estado==='ABIERTO')){
    const v=viajesVista.find(x=>x.id===i.id_orden);
    const fuera=v&&!i.sin_estimacion&&minutos(i.eta_prevista)>minutos(v.ventana.split('-')[1]);
    const donde=i.ubicacion?` en ${i.ubicacion}`:'';
    alertas.push({tipo:'INCIDENTE_EN_RUTA',prioridad:'ALTA',plazo:hoy,responsable:RESPONSABLES_TMS.transporte,evidencia:{viaje:v?.numero,tipo:i.tipo,descripcion:i.descripcion,hora:i.hora,ubicacion:i.ubicacion||null,sin_estimacion:!!i.sin_estimacion,demora_min:i.sin_estimacion?null:i.demora_min,eta_prevista:i.eta_prevista},
      mensaje:`${i.tipo==='ACCIDENTE'?'Accidente':i.tipo==='BLOQUEO'?'Bloqueo':'Avería'} en ${v?.numero}${donde} (${i.descripcion}). ${i.sin_estimacion?'La demora no se puede estimar todavía: no hay hora de llegada prevista y no se debe prometer una al cliente; Comercial le avisa que se le confirmará. Hay que registrar la estimación en cuanto se tenga':`Llegada prevista ${i.eta_prevista}${fuera?', fuera de la ventana '+v.ventana:''}`}${i.inoperable?'. El vehículo no puede continuar: hay que reemplazarlo':''}. Decide el jefe de transporte; el agente no promete fecha al cliente.`});
    if(v?.requisito==='REFRIGERADO')alertas.push({tipo:'CADENA_DE_FRIO_EN_RIESGO',prioridad:'ALTA',plazo:hoy,responsable:RESPONSABLES_TMS.calidad,evidencia:{viaje:v.numero,demora_min:i.sin_estimacion?null:i.demora_min,ultima_lectura:[...v.lecturas].reverse()[0]||null},
      mensaje:`${v.numero} lleva producto refrigerado y sufrirá una demora ${i.sin_estimacion?'sin estimar':`de ${i.demora_min} min`}. Calidad revisa la cadena de frío con las lecturas; el agente no libera ni bloquea el lote.`});
  }
  for(const v of viajesVista.filter(x=>x.estado==='EN_RUTA'&&x.ventana&&minutos(x.hora_llegada_estimada)>minutos(x.ventana.split('-')[1])&&!incidentes.some(i=>i.id_orden===x.id&&i.estado==='ABIERTO')))
    alertas.push({tipo:'RETRASO_PREVISTO',prioridad:'MEDIA',plazo:hoy,responsable:RESPONSABLES_TMS.comercial,evidencia:{viaje:v.numero,eta:v.hora_llegada_estimada,ventana:v.ventana},mensaje:`${v.numero} llegaría a las ${v.hora_llegada_estimada}, fuera de la ventana ${v.ventana}. Informar al cliente; la promesa no la cambia el agente.`});
  for(const r of reprogramaciones.filter(x=>ABIERTAS.includes(x.estado))){
    const v=viajes.find(x=>x.id===r.id_orden);
    alertas.push(r.estado==='SOLICITADA'
      ?{tipo:'REPROGRAMACION_PENDIENTE',prioridad:'MEDIA',plazo:hoy,responsable:RESPONSABLES_TMS.comercial,evidencia:{viaje:v?.numero,fecha_anterior:r.fecha_anterior,nueva_fecha:r.nueva_fecha,motivo:r.motivo},mensaje:`${r.origen==='CLIENTE'?'El cliente pide':'Gloria propone'} mover la entrega de ${v?.numero} del ${r.fecha_anterior} al ${r.nueva_fecha} (${r.motivo}). Cambiar la promesa lo decide Jefatura Comercial.`}
      :{tipo:'REPROGRAMACION_PENDIENTE',prioridad:'MEDIA',plazo:hoy,responsable:ACTORES.cliente,evidencia:{viaje:v?.numero,nueva_fecha:r.nueva_fecha},mensaje:`Jefatura aprobó mover ${v?.numero} al ${r.nueva_fecha}; falta que el cliente acepte.`});
  }
  for(const e of eventos){
    if(e.tipo==='HITO_VIAJE'&&e.estado==='LLEGADA_CON_RETRASO')alertas.push({tipo:'RETRASO_EN_ENTREGA',prioridad:'MEDIA',plazo:hoy,responsable:RESPONSABLES_TMS.comercial,evidencia:{evento:e.resultado,retraso_min:e.detalle?.retraso_min},mensaje:`${e.resultado}. Informar al cliente; el agente no cambia la promesa.`});
  }
  for(const c of constancias.filter(x=>!x.completa))alertas.push({tipo:'DIFERENCIA_EN_ENTREGA',prioridad:'ALTA',plazo:c.fecha,responsable:RESPONSABLES_TMS.comercial,evidencia:{lineas:c.lineas,observacion:c.observacion},
    mensaje:`El cliente recibió menos de lo despachado (${c.lineas.map(l=>`${l.id_producto}: ${l.recibidas} de ${l.despachadas}`).join('; ')}). Se investiga y se acuerda con el cliente.`});
  // Trazabilidad de punta a punta: un identificador por hito, todos correlacionados por el ID de pedido (S11, Teoría 11 y 12).
  const trazabilidad=viajesVista.map(v=>{
    const carga=datos.cargas.find(c=>c.id===v.id_carga),ord=datos.ordenes.find(o=>o.id===carga?.id_orden);
    return {id_pedido:pedido.id_pedido,orden_preparacion:ord?.numero||null,carga:carga?.numero||null,viaje:v.numero,estado_viaje:v.estado,version:v.version,guia:v.guia?.numero||null,
      salida:v.guia?`${f10(v.guia.fecha_traslado)} ${v.guia.hora_salida}`:null,entrega:v.constancia?`${f10(v.constancia.fecha)} ${v.constancia.hora} · recibió ${v.constancia.receptor}`:null,lotes:[...new Set(v.lineas.flatMap(l=>l.lotes.map(t=>t.id_lote)))]};
  });
  const orden={ALTA:0,MEDIA:1,BAJA:2};
  alertas.sort((a,b)=>orden[a.prioridad]-orden[b.prioridad]);
  // Nivel de servicio (S11, Teoría 13): cada viaje entregado es un compromiso; completo y a tiempo frente a la promesa vigente y frente al pedido original.
  const fallidos=viajesVista.filter(v=>['ENTREGA_FALLIDA','RETORNADO'].includes(v.estado)).length;
  const indicador={fallidos,compromisos:constancias.length+fallidos,cumplidos_promesa_vigente:constancias.filter(c=>c.cumple_promesa_vigente).length,cumplidos_pedido_original:constancias.filter(c=>c.cumple_pedido_original).length};
  let siguiente;
  const rp=reprogramaciones.find(x=>ABIERTAS.includes(x.estado));
  const pend=viajesVista.find(v=>v.estado==='PENDIENTE_PLANIFICAR'),plan=viajesVista.find(v=>v.estado==='PLANIFICADO'),ruta=viajesVista.find(v=>v.estado==='EN_RUTA'),destino=viajesVista.find(v=>v.estado==='EN_DESTINO');
  const inc=incidentes.find(x=>x.estado==='ABIERTO');
  const sinAcuse=acuses.find(x=>x.estado==='NO_RECIBIDO');
  const fallida=viajesVista.find(x=>x.estado==='ENTREGA_FALLIDA');
  if(sinAcuse)siguiente='El ERP no acusó recibo de la entrega: reintentar el envío o conciliar manualmente.';
  else if(fallida)siguiente='Entrega fallida: registrar el retorno de las cajas al almacén.';
  else if(inc)siguiente='Hay un incidente en ruta por resolver (jefe de transporte).';
  else if(rp)siguiente=rp.estado==='SOLICITADA'?'Hay una reprogramación por decidir (Jefatura Comercial).':'Falta la respuesta del cliente a la nueva fecha.';
  else if(destino)siguiente=`Entregar en ${destino.destino?.distrito||'destino'}: registrar receptor y cajas recibidas (constancia de entrega).`;
  else if(ruta)siguiente='El viaje está en ruta: registrar lecturas y la llegada al cliente.';
  else if(plan)siguiente=plan.guia?'Confirmar el despacho: sale la carga del almacén con su guía de remisión.':'Esperando que el almacén emita la guía de remisión: sin guía no sale la mercadería.';
  else if(pend)siguiente='Planificar: confirmar el vehículo y el horario propuestos.';
  else if(sinViaje.length)siguiente='Recibir la carga autorizada del almacén para planificar el traslado.';
  else if(pedido.estado==='ENTREGADO')siguiente='Pedido entregado completo.';
  else siguiente='Sin cargas por transportar: el almacén aún no autorizó cajas.';
  return {pedido:{id_pedido:pedido.id_pedido,estado:pedido.estado,cliente:pedido.cliente,total_cajas:totalCajasPedido(pedido)},fecha_sim:hoy,viajes:viajesVista,cargas_sin_viaje:sinViaje,
    cargas:datos.cargas,reprogramaciones,incidentes,guias,acuses,erp_disponible:erpDisp,trazabilidad,flota:flota.map(v=>({...v,ocupado:ocupados.has(v.id_vehiculo)})),constancias,alertas,indicador,eventos,siguiente_paso:siguiente,
    rango_temperatura:RANGO_TEMPERATURA,ventana:`${VENTANA_ENTREGA.desde}-${VENTANA_ENTREGA.hasta}`};
}
