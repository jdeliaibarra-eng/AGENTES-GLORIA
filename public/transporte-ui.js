// Pantallas del Agente de Transporte (TMS). Solo dibuja HTML a partir del seguimiento que entrega /api/transporte.
// Las reglas viven en el servidor (lib/transporte.js); aquí no se decide nada. «h» trae los ayudantes de app.js.
const ESTADOS={PENDIENTE_PLANIFICAR:['Por planificar','warn'],PLANIFICADO:['Planificado','neutral'],EN_RUTA:['En ruta','warn'],EN_DESTINO:['En destino','warn'],
  ENTREGADO:['Entregado','success'],ENTREGADO_CON_DIFERENCIA:['Entregado con diferencia','error']};
const est=(h,k)=>{const [t,s]=ESTADOS[k]||[String(k).replaceAll('_',' '),'neutral'];return h.badge(t,s);};
const nom=(n,id)=>n[id]||id;
const tabla=(cab,filas)=>`<div class="table-wrap"><table class="data-table"><thead><tr>${cab.map(c=>`<th>${c}</th>`).join('')}</tr></thead><tbody>${filas.join('')}</tbody></table></div>`;
const hora=iso=>{try{return new Date(iso).toLocaleTimeString('es-PE',{hour:'2-digit',minute:'2-digit',second:'2-digit',timeZone:'America/Lima'});}catch{return '';}};
const PRIORIDAD={ALTA:'error',MEDIA:'warn',BAJA:'neutral'};
const TITULO={SIN_VEHICULO:'Sin vehículo disponible',TEMPERATURA_FUERA_DE_RANGO:'Temperatura fuera de rango',REPROGRAMACION_PENDIENTE:'Reprogramación en trámite',INCIDENTE_EN_RUTA:'Incidente en ruta',CADENA_DE_FRIO_EN_RIESGO:'Cadena de frío en riesgo',RETRASO_PREVISTO:'Retraso previsto',RETRASO_EN_ENTREGA:'Llegada fuera de la ventana',DIFERENCIA_EN_ENTREGA:'Diferencia en la entrega'};
const REQ={SECO:'Seco',REFRIGERADO:'Refrigerado (cadena de frío)'};

export const sinPedidoTransporte=()=>`<div class="card empty">Aún no hay un pedido confirmado. Transporte recibe la carga que autoriza el almacén.</div>`;

function alertas(s,h){
  if(!s.alertas.length)return '';
  return `<section class="card alm-bloque"><h2>Alertas del agente <small>evento · evidencia · prioridad · plazo · responsable</small></h2>${s.alertas.map(x=>`<article class="alm-faltante"><div class="alm-cab">${h.badge('Prioridad '+x.prioridad,PRIORIDAD[x.prioridad])} <b>${h.esc(TITULO[x.tipo]||x.tipo)}</b> <small>Plazo ${h.day(x.plazo)} · Responsable: ${h.esc(x.responsable)}</small></div>
    <p>${h.esc(x.mensaje)}</p></article>`).join('')}<small class="alm-nota">El agente informa y propone. No promete fechas, no libera ni bloquea producto: decide la persona responsable.</small></section>`;
}

function porRecibir(s,h){
  if(!s.cargas_sin_viaje.length)return '';
  return `<section class="card alm-bloque"><h2>Carga autorizada por el almacén <small>WMS → TMS</small></h2>
    ${tabla(['Carga','Cajas','Fecha'],s.cargas_sin_viaje.map(c=>`<tr><td>${h.esc(c.numero)}</td><td>${c.lineas.reduce((t,l)=>t+l.cajas,0)}</td><td>${h.day(c.fecha)}</td></tr>`))}
    <div class="alm-acciones">${h.button('Planificar traslado de la carga',`data-tms="recibir_carga"`,'primary')}</div>
    <small class="alm-nota">Transporte solo mueve lo que el almacén autorizó. Al planificar se separa lo refrigerado de lo seco.</small></section>`;
}

function accionesViaje(v,h,n){
  const id=h.esc(v.id);
  if(v.estado==='PENDIENTE_PLANIFICAR'){
    const p=v.propuesta;
    if(!p.vehiculo)return `<div class="notice error"><b>No hay vehículo ${v.requisito.toLowerCase()} con capacidad.</b> ${h.esc(p.descartados.join('; '))}.</div>`;
    const opciones=[p.vehiculo,...p.alternativas].map(x=>`<option value="${h.esc(x.id_vehiculo)}">${h.esc(x.id_vehiculo)} · ${h.esc(x.placa)} · ${x.capacidad_cajas} cajas · ${h.esc(x.conductor)}</option>`).join('');
    return `<div class="alm-conf"><label class="field"><span>Vehículo (propuesto: ${h.esc(p.vehiculo.id_vehiculo)}, ${h.esc(p.motivo)})</span><select data-tms-veh="${id}">${opciones}</select></label>
      <label class="field"><span>Horario propuesto</span><input type="text" disabled value="Sale ${h.esc(p.hora_salida)} · llega ~${h.esc(p.hora_llegada_estimada)} · ventana ${h.esc(p.ventana)}"/></label></div>
      <div class="alm-acciones">${h.button('Confirmar plan',`data-tms="confirmar_plan" data-viaje="${id}"`,'primary')}</div>`;
  }
  if(v.estado==='PLANIFICADO')return `<p class="alm-nota">${h.esc(v.id_vehiculo)} · ${h.esc(v.conductor)} · sale ${h.esc(v.hora_salida)} · ventana ${h.esc(v.ventana)}</p>
    <div class="alm-acciones">${h.button('Confirmar despacho (sale del almacén)',`data-tms="confirmar_despacho" data-viaje="${id}"`,'primary')}</div>`;
  if(v.estado==='EN_RUTA'){
    const frio=v.requisito==='REFRIGERADO'?`<div class="alm-conf"><label class="field"><span>Lectura de temperatura (°C) · rango ${s0(v)}</span><input type="number" step="0.1" data-tms-temp="${id}"/></label>
      <label class="field"><span>Hora de la lectura</span><input type="time" data-tms-horalec="${id}" value="${h.esc(v.hora_salida)}"/></label></div>
      <div class="alm-acciones">${h.button('Registrar lectura',`data-tms="registrar_lectura" data-viaje="${id}"`,'secondary')}</div>`:'';
    const inc=(v.incidentes||[]).find(i=>i.estado==='ABIERTO');
    if(inc)return `${frio}<div class="notice error"><b>Incidente por resolver.</b> ${h.esc(inc.tipo.toLowerCase())}: ${h.esc(inc.descripcion)} · demora ${inc.demora_min} min · llegada prevista ${h.esc(inc.eta_prevista)}${inc.inoperable?' · el vehículo no puede continuar':''}.</div>`;
    return `${frio}<div class="alm-conf"><label class="field"><span>Hora de llegada al cliente</span><input type="time" data-tms-hora="${id}" value="${h.esc(v.hora_llegada_estimada)}"/></label></div>
      <div class="alm-acciones">${h.button('Registrar llegada',`data-tms="registrar_llegada" data-viaje="${id}"`,'primary')}</div>
      <details class="alm-reprog"><summary>Reportar accidente, bloqueo o avería</summary><div class="alm-conf">
        <label class="field"><span>Tipo</span><select data-tms-tipo="${id}"><option value="BLOQUEO">Bloqueo de la vía</option><option value="ACCIDENTE">Accidente</option><option value="AVERIA">Avería</option></select></label>
        <label class="field"><span>Qué ocurrió (evidencia)</span><input type="text" maxlength="300" data-tms-desc="${id}"/></label>
        <label class="field"><span>Demora estimada (min)</span><input type="number" min="0" max="480" data-tms-demora="${id}"/></label>
        <label class="field"><span>Hora</span><input type="time" data-tms-horainc="${id}" value="${h.esc(v.hora_salida)}"/></label>
        <label class="field"><span><input type="checkbox" data-tms-inop="${id}"/> El vehículo no puede continuar</span></label></div>
      <div class="alm-acciones">${h.button('Reportar incidente',`data-tms="registrar_incidente" data-viaje="${id}"`,'secondary')}</div></details>`;
  }
  if(v.estado==='EN_DESTINO')return `<div class="alm-conf"><label class="field"><span>Quién recibe</span><input type="text" maxlength="80" data-tms-receptor="${id}"/></label>
      <label class="field"><span>Hora de entrega</span><input type="time" data-tms-horaent="${id}" value="${h.esc(v.hora_llegada_estimada)}"/></label>
      ${v.lineas.map(l=>`<label class="field"><span>${h.esc(nom(n,l.id_producto))}: cajas recibidas (de ${l.cajas})</span><input type="number" min="0" max="${l.cajas}" value="${l.cajas}" data-tms-rec="${id}" data-prod="${h.esc(l.id_producto)}"/></label>`).join('')}
      <label class="field"><span>Observación (obligatoria si hay diferencia)</span><input type="text" maxlength="300" data-tms-obs="${id}"/></label></div>
    <div class="alm-acciones">${h.button('Confirmar entrega (constancia)',`data-tms="confirmar_entrega" data-viaje="${id}"`,'primary')}</div>`;
  return '';
}
const s0=v=>'0 a 6 °C';

function reprogramar(v,h){
  if(!v.reprogramable)return '';
  const id=h.esc(v.id);
  return `<details class="alm-reprog"><summary>Reprogramar la entrega</summary><div class="alm-conf">
    <label class="field"><span>Quién lo pide</span><select data-tms-origen="${id}"><option value="CLIENTE">El cliente</option><option value="GLORIA">Gloria (requiere aceptación del cliente)</option></select></label>
    <label class="field"><span>Nueva fecha</span><input type="date" data-tms-nueva="${id}"/></label>
    <label class="field"><span>Motivo</span><input type="text" maxlength="200" data-tms-motivo="${id}"/></label></div>
    <div class="alm-acciones">${h.button('Solicitar reprogramación',`data-tms="solicitar_reprogramacion" data-viaje="${id}"`,'secondary')}</div></details>`;
}

function incidentes(s,h){
  const lista=s.incidentes||[];
  if(!lista.length)return '';
  const num=id=>s.viajes.find(v=>v.id===id)?.numero||'';
  const viaje=id=>s.viajes.find(v=>v.id===id);
  const aptos=v=>s.flota.filter(x=>x.tipo===v.requisito&&x.estado==='DISPONIBLE'&&!x.ocupado&&x.capacidad_cajas>=v.cajas);
  return `<section class="card alm-bloque"><h2>Incidentes en ruta <small>evidencia · efecto · decisión del jefe de transporte</small></h2>${lista.map(i=>{
    const iid=h.esc(i.id),v=viaje(i.id_orden);
    const acc=i.estado!=='ABIERTO'?`<p class="alm-nota">${i.opcion==='CONTINUAR'?'Continuó':`Transbordo a ${h.esc(i.id_vehiculo_reemplazo)}`}; nueva llegada prevista ${h.esc(i.eta_nueva)}.${i.comentario?` ${h.esc(i.comentario)}`:''}</p>`
      :`<div class="alm-conf"><label class="field"><span>Comentario</span><input type="text" maxlength="200" data-tms-comentinc="${iid}"/></label>
        ${i.inoperable?`<label class="field"><span>Vehículo de reemplazo</span><select data-tms-reemp="${iid}">${aptos(v).map(x=>`<option value="${h.esc(x.id_vehiculo)}">${h.esc(x.id_vehiculo)} · ${x.capacidad_cajas} cajas</option>`).join('')||'<option value="">Sin vehículo disponible</option>'}</select></label>`:''}</div>
        <div class="alm-acciones">${i.inoperable?h.button('Reemplazar vehículo (transbordo)',`data-tms="incidente_reemplazar" data-inc="${iid}"`,'primary'):h.button('Continuar con nueva llegada prevista',`data-tms="incidente_continuar" data-inc="${iid}"`,'primary')}</div>`;
    return `<article class="alm-faltante"><div class="alm-cab">${h.badge(i.estado==='ABIERTO'?'Por resolver':'Resuelto',i.estado==='ABIERTO'?'error':'success')} <b>${h.esc(num(i.id_orden))}</b> <small>${h.esc(i.tipo.toLowerCase())} · ${h.esc(i.hora)}</small></div>
      <p>${h.esc(i.descripcion)} · demora estimada ${i.demora_min} min · llegada prevista ${h.esc(i.eta_prevista)}</p>${acc}</article>`;}).join('')}
    <small class="alm-nota">El agente calcula el efecto y avisa; no promete fechas al cliente. Si hay producto refrigerado, además se avisa a Calidad.</small></section>`;
}

function reprogramaciones(s,h){
  const lista=s.reprogramaciones||[];
  if(!lista.length)return '';
  const num=id=>s.viajes.find(v=>v.id===id)?.numero||'';
  const E={SOLICITADA:['Esperando a Jefatura','warn'],APROBADA_JEFATURA:['Aprobada; falta el cliente','warn'],APLICADA:['Aplicada','success'],RECHAZADA_JEFATURA:['Rechazada por Jefatura','error'],RECHAZADA_CLIENTE:['Rechazada por el cliente','error']};
  return `<section class="card alm-bloque"><h2>Reprogramaciones <small>cambiar una fecha es cambiar una promesa</small></h2>${lista.map(r=>{
    const e=E[r.estado]||[r.estado,'neutral'],rid=h.esc(r.id);
    const acc=r.estado==='SOLICITADA'?`<div class="alm-conf"><label class="field"><span>Comentario (obligatorio si rechazas)</span><input type="text" maxlength="200" data-tms-coment="${rid}"/></label></div>
      <div class="alm-acciones">${h.button('Aprobar (Jefatura Comercial)',`data-tms="decidir_aprobar" data-rep="${rid}"`,'primary')} ${h.button('Rechazar',`data-tms="decidir_rechazar" data-rep="${rid}"`,'secondary')}</div>`
      :r.estado==='APROBADA_JEFATURA'?`<div class="alm-acciones">${h.button('El cliente acepta',`data-tms="cliente_acepta" data-rep="${rid}"`,'primary')} ${h.button('El cliente no acepta',`data-tms="cliente_rechaza" data-rep="${rid}"`,'secondary')}</div>`:'';
    return `<article class="alm-faltante"><div class="alm-cab">${h.badge(e[0],e[1])} <b>${h.esc(num(r.id_orden))}</b> <small>${r.origen==='CLIENTE'?'Pide el cliente':'Propone Gloria'}</small></div>
      <p>Del ${h.day(r.fecha_anterior)} al <b>${h.day(r.nueva_fecha)}</b>. Motivo: ${h.esc(r.motivo)}${r.comentario?` · Jefatura: ${h.esc(r.comentario)}`:''}</p>${acc}</article>`;}).join('')}
    <small class="alm-nota">La promesa original se conserva: el indicador de servicio mide contra la fecha vigente y contra la original.</small></section>`;
}

function guiaDetalle(g,h,n){
  if(!g)return '';
  return `<details class="alm-reprog"><summary>Guía de remisión <b>${h.esc(g.numero)}</b> ${h.badge(String(g.estado).replaceAll('_',' ').toLowerCase(),g.estado==='ENTREGADA'?'success':g.estado==='EMITIDA'?'neutral':'warn')}</summary>
    <p class="alm-nota">Remitente: ${h.esc(g.remitente)} · Destinatario: ${h.esc(g.destinatario?.razon_social||'')}${g.destinatario?.ruc?` (RUC ${h.esc(g.destinatario.ruc)})`:''}, ${h.esc(g.destinatario?.direccion||'')}${g.destinatario?.distrito?`, ${h.esc(g.destinatario.distrito)}`:''}<br/>
    Punto de partida: ${h.esc(g.punto_partida||'')} · Vehículo ${h.esc(g.vehiculo?.id_vehiculo||'')} ${h.esc(g.vehiculo?.placa||'')} · Conductor ${h.esc(g.conductor)} · Traslado ${h.day(g.fecha_traslado)} ${h.esc(g.hora_salida)}<br/>
    Viaje ${h.esc(g.numero_viaje)} · Carga ${h.esc(g.numero_carga||'')} · Orden de preparación ${h.esc(g.numero_orden_preparacion||'')}</p>
    ${tabla(['Producto','Lote','Vence','Almacén','Ubicación','Cajas'],g.lineas.map(l=>`<tr><td>${h.esc(nom(n,l.id_producto))}</td><td>${h.esc(l.id_lote)}</td><td>${l.fecha_vencimiento?h.day(l.fecha_vencimiento):''}</td><td>${h.esc(l.almacen||'')}</td><td>${h.esc(l.id_ubicacion||'')}</td><td>${l.cajas}</td></tr>`))}</details>`;
}

function trazabilidad(s,h){
  if(!s.trazabilidad.length)return '';
  return `<section class="card alm-bloque"><h2>Trazabilidad <small>del pedido a la entrega · correlación = ID de pedido</small></h2>
    ${tabla(['Pedido','Orden de preparación','Carga','Viaje','Guía de remisión','Lotes','Salida','Entrega'],s.trazabilidad.map(t=>`<tr><td>${h.esc(t.id_pedido.slice(0,8).toUpperCase())}</td><td>${h.esc(t.orden_preparacion||'—')}</td><td>${h.esc(t.carga||'—')}</td><td>${h.esc(t.viaje)}${t.version>1?` v${t.version}`:''}</td><td>${h.esc(t.guia||'—')}</td><td>${h.esc(t.lotes.join(', '))}</td><td>${h.esc(t.salida||'—')}</td><td>${h.esc(t.entrega||'—')}</td></tr>`))}
    <small class="alm-nota">Cada hito deja un identificador consultable. La guía de remisión se emite al confirmar el despacho y viaja con la carga; la constancia de entrega la referencia.</small></section>`;
}

function viajes(s,h,n){
  if(!s.viajes.length)return '';
  return `<section class="card alm-bloque"><h2>Viajes <small>un viaje por carga y por requisito de transporte</small></h2>${s.viajes.map(v=>`<article class="alm-faltante">
    <div class="alm-cab"><b>${h.esc(v.numero)}</b> ${est(h,v.estado)} <small>${h.esc(REQ[v.requisito])} · ${v.cajas} cajas · promesa ${v.fecha_prometida?h.day(v.fecha_prometida):'—'}</small></div>
    <p>${v.lineas.map(l=>`${h.esc(nom(n,l.id_producto))}: ${l.cajas} cajas (${l.lotes.map(t=>`${h.esc(t.id_lote)} · ${h.esc(t.id_ubicacion||'')}`).join(', ')})`).join('<br/>')}</p>
    <p class="alm-nota">Destino: ${h.esc(v.destino?.cliente||'')} · ${h.esc(v.destino?.direccion||'')}${v.destino?.distrito?`, ${h.esc(v.destino.distrito)}`:''}</p>
    ${v.lecturas.length?`<p class="alm-nota">Temperatura: ${v.lecturas.map(l=>`${h.esc(l.hora)} ${l.valor} °C ${l.estado==='FUERA_DE_RANGO'?'⚠':'✓'}`).join(' · ')}</p>`:''}
    ${guiaDetalle(v.guia,h,n)}${v.fecha_vigente&&v.fecha_prometida&&v.fecha_vigente!==v.fecha_prometida?`<p class="alm-nota">Versión ${v.version} · fecha vigente ${h.day(v.fecha_vigente)} (promesa original ${h.day(v.fecha_prometida)})</p>`:''}${v.constancia?`<div class="notice ${v.constancia.completa?'success':'warn'}"><b>Constancia de entrega.</b> ${v.constancia.numero_guia?`Guía ${h.esc(v.constancia.numero_guia)}. `:''}Recibió ${h.esc(v.constancia.receptor)} a las ${h.esc(v.constancia.hora)}: ${v.constancia.lineas.map(l=>`${h.esc(nom(n,l.id_producto))} ${l.recibidas}/${l.despachadas}`).join(', ')}.${v.constancia.observacion?` Observación: ${h.esc(v.constancia.observacion)}.`:''}</div>`:accionesViaje(v,h,n)}${v.constancia?'':reprogramar(v,h)}</article>`).join('')}</section>`;
}

function flota(s,h){
  return `<section class="card alm-bloque"><h2>Flota</h2>${tabla(['Vehículo','Placa','Tipo','Capacidad','Conductor','Estado'],s.flota.map(v=>`<tr><td>${h.esc(v.id_vehiculo)}</td><td>${h.esc(v.placa)}</td><td>${h.esc(v.tipo)}</td><td>${v.capacidad_cajas}</td><td>${h.esc(v.conductor)}</td><td>${v.estado!=='DISPONIBLE'?h.badge(String(v.estado).toLowerCase(),'error'):v.ocupado?h.badge('en viaje','warn'):h.badge('disponible','success')}</td></tr>`))}
    <small class="alm-nota">Flota, capacidades y horarios son supuestos propios del grupo (las PPT definen la capacidad del vehículo como regla del TMS, no sus valores).</small></section>`;
}

function indicador(s,h){
  const i=s.indicador;
  if(!i.compromisos)return '';
  return `<section class="card alm-bloque"><h2>Nivel de servicio <small>entrega completa y a tiempo</small></h2>
    <p>Contra la <b>promesa vigente</b>: ${i.cumplidos_promesa_vigente} de ${i.compromisos} · contra el <b>pedido original</b>: ${i.cumplidos_pedido_original} de ${i.compromisos}</p>
    <small class="alm-nota">Cada viaje entregado es un compromiso. Se muestran ambas bases porque la teoría pide definir si se mide contra el pedido original o contra la promesa modificada.</small></section>`;
}

function bitacora(s,h){
  return `<section class="card alm-bloque"><h2>Datos que viajan entre sistemas <small>bitácora inmutable · correlación = ID de pedido</small></h2>
    ${s.eventos.length?tabla(['Hora','Evento','Origen → destino','Estado','Resultado'],s.eventos.map(e=>`<tr><td>${hora(e.creado_en)}</td><td><b>${h.esc(e.tipo)}</b></td><td>${h.esc(e.origen)} → ${h.esc(e.destino)}</td><td>${h.esc(String(e.estado).replaceAll('_',' '))}</td><td>${h.esc(e.resultado)}</td></tr>`)):'<p class="empty">Todavía no hay eventos de transporte.</p>'}</section>`;
}

export function vistaTransporte(s,h,n){
  return `${h.head('🚚','Agente de Transporte','Planificar vehículo y horario, despachar, seguir el viaje y registrar la constancia de entrega.')}
  <section class="card alm-estado"><div><b>Pedido ${h.esc(s.pedido.id_pedido.slice(0,8).toUpperCase())}</b> ${h.esc(s.pedido.cliente?.razon_social||'')} ${h.badge(String(s.pedido.estado).replaceAll('_',' '),s.pedido.estado==='ENTREGADO'?'success':'warn')}</div>
    <div class="alm-siguiente"><span>Siguiente paso</span><strong>${h.esc(s.siguiente_paso)}</strong></div></section>
  ${alertas(s,h)}${porRecibir(s,h)}${viajes(s,h,n)}${reprogramaciones(s,h)}${incidentes(s,h)}${trazabilidad(s,h)}${indicador(s,h)}${flota(s,h)}${bitacora(s,h)}`;
}
