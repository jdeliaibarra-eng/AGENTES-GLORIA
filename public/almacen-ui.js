// Pantallas del Agente de Almacén (WMS). Solo dibuja HTML a partir del seguimiento que entrega /api/almacen.
// Las reglas viven en el servidor (lib/almacen.js); aquí no se decide nada. «h» trae los ayudantes de app.js (esc, badge, button, head, day).
const MOTIVOS={DANADA:'Cajas dañadas',NO_ENCONTRADA:'Cajas no encontradas en la ubicación',DIFERENCIA_CONTEO:'Diferencia de conteo',LOTE_RETENIDO:'Lote retenido en el almacén',OTRO:'Otro (detallar)'};
const ESTADOS={PENDIENTE_PREPARAR:['Por preparar','warn'],PREPARADA:['Preparada completa','success'],PREPARADA_CON_FALTANTE:['Con faltante','error'],
  PREPARADA_PARCIAL_AUTORIZADA:['Parcial autorizada','success'],REPROGRAMADA:['Reprogramada','neutral'],ABIERTO:['Esperando a Jefatura','warn'],
  APROBADO_JEFATURA:['Aprobado; falta el cliente','warn'],RESUELTO:['Resuelto','success'],RECHAZADO_JEFATURA:['Rechazado por Jefatura','error'],RECHAZADO_CLIENTE:['Rechazado por el cliente','error'],
  LISTA_PARA_DESPACHO:['Lista para despacho','success'],DESPACHADA:['Despachada','success'],ENTREGADA:['Entregada','success'],CERRADA_CON_RETORNO:['Cerrada con retorno','warn'],EN_INSPECCION:['En inspección','warn'],LIBERADO:['Liberado','success'],BLOQUEADO:['Bloqueado','error']};
const est=(h,k)=>{const [t,s]=ESTADOS[k]||[String(k).replaceAll('_',' '),'neutral'];return h.badge(t,s);};
const nom=(n,id)=>n[id]||id;
const tabla=(cab,filas)=>`<div class="table-wrap"><table class="data-table"><thead><tr>${cab.map(c=>`<th>${c}</th>`).join('')}</tr></thead><tbody>${filas.join('')}</tbody></table></div>`;
const hora=iso=>{try{return new Date(iso).toLocaleTimeString('es-PE',{hour:'2-digit',minute:'2-digit',second:'2-digit',timeZone:'America/Lima'});}catch{return '';}};

export const sinPedidoAlmacen=h=>`<div class="card empty">Aún no hay un pedido confirmado. El almacén trabaja sobre el pedido que confirma el Agente Comercial.</div>`;

const PRIORIDAD={ALTA:'error',MEDIA:'warn',BAJA:'neutral'};
const TITULO_ALERTA={LOTE_POR_VENCER:'Lote por vencer',RIESGO_FALTANTE:'Riesgo de faltante',CALIDAD_PENDIENTE:'Calidad pendiente',SIN_CAPACIDAD:'Sin capacidad de ubicación'};
function alertas(s,h){
  const a=s.alertas||[];
  if(!a.length)return '';
  return `<section class="card alm-bloque"><h2>Alertas del agente <small>evento · evidencia · prioridad · plazo · responsable</small></h2>${a.map(x=>`<article class="alm-faltante"><div class="alm-cab">${h.badge('Prioridad '+x.prioridad,PRIORIDAD[x.prioridad]||'neutral')} <b>${h.esc(TITULO_ALERTA[x.tipo]||x.tipo)}</b> <small>Plazo ${h.day(x.plazo)} · Responsable: ${h.esc(x.responsable)}</small></div>
    <p>${h.esc(x.mensaje)}</p></article>`).join('')}<small class="alm-nota">El agente avisa antes de que ocurra el problema. No corrige nada por su cuenta: la decisión es de la persona responsable.</small></section>`;
}

function saldoPendiente(s,h,n){
  const sal=(s.saldo||[]).filter(x=>s.pedido.estado==='PREPARADO_PARCIAL'&&x.cajas>0);
  if(!sal.length)return '';
  return `<div class="notice" style="margin-top:10px"><b>Saldo pendiente.</b> El pedido no se reduce: lo ya preparado sigue su camino y el resto se conserva por cumplir. ${sal.map(x=>`${h.esc(nom(n,x.id_producto))}: ${x.cajas} cajas${x.en_produccion?` (${x.en_produccion} en producción)`:''}`).join('; ')}.</div>`;
}

function resumenProductos(s,h,n){
  return `<section class="card alm-bloque"><h2>Pedido por producto</h2>${tabla(['Producto','Solicitadas','Por preparar','En producción','Preparadas','Autorizadas','Faltan'],
    s.resumen.map(r=>`<tr><td>${h.esc(nom(n,r.id_producto))}</td><td>${r.solicitadas}</td><td>${r.por_preparar}${r.sin_ubicar?` <small class="alm-aviso">(+${r.sin_ubicar} sin ubicar)</small>`:''}</td><td>${r.en_produccion}</td><td>${r.preparadas}</td><td>${r.autorizadas}</td><td>${r.faltan?`<b>${r.faltan}</b>`:'0'}</td></tr>`))}
    <small class="alm-nota">Autorizadas = cajas que ya pueden pasar a Transporte. Faltan = solicitadas − autorizadas.</small>${saldoPendiente(s,h,n)}</section>`;
}

function ordenActiva(s,h,n){
  const o=s.ordenes.find(x=>x.estado==='PENDIENTE_PREPARAR');
  if(!o){
    const puede=s.tareas_pendientes.length>0&&!s.faltantes.some(f=>['ABIERTO','APROBADO_JEFATURA'].includes(f.estado))&&s.pedido.estado!=='PREPARADO';
    return `<section class="card alm-bloque"><h2>Orden de preparación <small>ERP → WMS</small></h2>
      <p class="alm-texto">${puede?`Hay ${s.tareas_pendientes.reduce((t,x)=>t+x.cajas,0)} cajas listas para preparar (lotes liberados, vigentes y ubicados).`:h.esc(s.siguiente_paso)}</p>
      ${puede?`<div class="alm-acciones">${h.button('Enviar orden de preparación al WMS',`data-alm="generar_orden"`,'primary')}</div><small class="alm-nota">Actor: ERP. La orden queda registrada una sola vez (clave de idempotencia).</small>`:''}</section>`;
  }
  // Lista de picking para el operario: recorre el almacén por ubicación (A-01, A-02, F-01…) y confirma cada tarea.
  const tareas=[...o.tareas].sort((x,y)=>String(x.id_ubicacion).localeCompare(String(y.id_ubicacion),'es',{numeric:true})||String(x.id_lote).localeCompare(String(y.id_lote)));
  const filas=tareas.map(t=>`<tr><td><span class="alm-ubic">${h.esc(t.id_ubicacion)}</span></td><td>${h.esc(nom(n,t.id_producto))}</td><td>${h.esc(t.id_lote)}</td><td>${h.day(t.fecha_vencimiento)}</td><td><b>${t.cajas}</b></td>
    <td><input type="number" min="0" max="${t.cajas}" step="1" value="${t.cajas}" data-alm-tarea data-prod="${h.esc(t.id_producto)}" data-lote="${h.esc(t.id_lote)}" data-ubic="${h.esc(t.id_ubicacion)}" aria-label="Cajas preparadas de ${h.esc(t.id_lote)} en ${h.esc(t.id_ubicacion)}"/></td></tr>`);
  const productos=o.lineas.map(l=>`<div class="alm-fila-conf"><label class="field"><span>${h.esc(nom(n,l.id_producto))} · indicadas ${l.a_preparar}</span>
      <input type="hidden" data-alm-prep="${h.esc(l.id_producto)}" value="${l.a_preparar}"/></label>
      <label class="field"><span>Motivo si faltan cajas</span><select data-alm-motivo="${h.esc(l.id_producto)}"><option value="">—</option>${Object.entries(MOTIVOS).map(([k,v])=>`<option value="${k}">${v}</option>`).join('')}</select></label>
      <label class="field"><span>Detalle (solo «Otro»)</span><input type="text" maxlength="200" data-alm-detalle="${h.esc(l.id_producto)}"/></label></div>`).join('');
  return `<section class="card alm-bloque"><h2>Tareas de picking <small>${h.esc(o.numero)} · versión ${o.version}</small></h2>
    <p class="alm-texto">Qué recoger y de dónde, ordenado por ubicación. Dentro de un producto sale primero el lote que vence antes.</p>
    ${tabla(['Ubicación','Producto','Lote','Vence','Cajas a recoger','Cajas preparadas'],filas)}
    <h3>Confirmación del operario</h3><p class="alm-nota">Anota en cada tarea las cajas que realmente recogiste. Si son menos que las indicadas, elige el motivo: el agente no decide qué hacer, escala el faltante.</p>
    <div class="alm-conf">${productos}</div>
    <div class="alm-acciones">${h.button('Confirmar preparación',`data-alm="confirmar_preparacion" data-orden="${h.esc(o.id)}"`,'primary')}</div></section>`;
}

function produccionPendiente(s,h,n){
  const filas=s.produccion.filter(p=>p.estado==='CONDICIONAL');
  const recibidas=s.produccion.filter(p=>p.estado==='RECIBIDA');
  if(!filas.length&&!recibidas.length)return '';
  const f=filas.map(p=>{const lista=String(p.fecha_disponibilidad).slice(0,10)<=s.fecha_sim;
    return `<tr><td>${h.esc(nom(n,p.id_producto))}</td><td>${h.esc(p.id_plan)}</td><td>${p.cajas}</td><td>${h.day(p.fecha_disponibilidad)}</td>
      <td>${lista?`<input type="date" data-alm-vence="${p.id_asignacion}" aria-label="Fecha de vencimiento del lote"/> <input type="number" min="1" step="1" value="${p.cajas}" data-alm-recib="${p.id_asignacion}" aria-label="Cajas realmente recibidas"/> ${h.button('Recibir producción',`data-alm="recibir_produccion" data-asg="${p.id_asignacion}"`,'secondary')}`:`<small class="alm-nota">Aún no está disponible (${h.day(p.fecha_disponibilidad)}).</small>`}</td></tr>`;});
  const r=recibidas.map(p=>`<tr><td>${h.esc(nom(n,p.id_producto))}</td><td>${h.esc(p.id_plan)}</td><td>${p.cajas}</td><td>${h.day(p.fecha_disponibilidad)}</td><td>${est(h,'EN_INSPECCION')} <small class="alm-nota">Espera la decisión de Calidad (más abajo).</small></td></tr>`);
  return `<section class="card alm-bloque"><h2>Recibir producción <small>Producción → Almacén</small></h2>${tabla(['Producto','Plan','Cajas','Disponible','Acción'],[...f,...r])}
    <small class="alm-nota">Ningún lote entra sin fecha de vencimiento ni estado. Anota las cajas realmente contadas: si difieren del plan, el agente escala la diferencia a Control de existencias. El lote queda en inspección hasta que Calidad decida.</small></section>`;
}

function inventario(inv,h,n){
  const lotes=inv.lotes.map(l=>{
    const elegida=l.id_ubicacion||l.propuesta?.id_ubicacion;
    const opciones=inv.ubicaciones.filter(u=>u.almacen===l.almacen).map(u=>`<option value="${h.esc(u.id_ubicacion)}" ${u.id_ubicacion===elegida?'selected':''}>${h.esc(u.id_ubicacion)} (${u.ocupadas}/${u.capacidad_cajas})</option>`).join('');
    const ubic=l.calidad==='BLOQUEADO'?'—':`<select data-alm-ubic="${h.esc(l.id_lote)}" aria-label="Ubicación del lote ${h.esc(l.id_lote)}">${l.id_ubicacion||l.propuesta?'':'<option value="">Sin ubicar</option>'}${opciones}</select> ${h.button(l.id_ubicacion?'Reubicar':'Ubicar',`data-alm="ubicar" data-lote="${h.esc(l.id_lote)}"`,'secondary')}${!l.id_ubicacion&&l.propuesta?`<br/><small class="alm-nota">Sugerencia del agente: <b>${h.esc(l.propuesta.id_ubicacion)}</b> (${h.esc(l.propuesta.motivo)}). Tú confirmas.</small>`:''}`;
    const cal=l.calidad==='EN_INSPECCION'?`<div class="alm-acciones">${h.button('Liberar',`data-alm="calidad_liberar" data-lote="${h.esc(l.id_lote)}"`,'secondary')} ${h.button('Bloquear',`data-alm="calidad_bloquear" data-lote="${h.esc(l.id_lote)}"`,'secondary')}</div><small class="alm-nota">Decide Calidad (humano), no el agente.</small>`:'';
    return `<tr><td>${h.esc(l.id_lote)}</td><td>${h.esc(nom(n,l.id_producto))}</td><td>${h.esc(l.almacen)}</td><td>${l.cajas}</td><td>${h.day(l.fecha_vencimiento)}</td><td>${est(h,l.calidad)}</td><td>${ubic}</td><td>${cal}</td></tr>`;});
  return `<section class="card alm-bloque"><h2>Inventario y ubicaciones <small>Ubicar · decisión de Calidad</small></h2>
    <label class="field alm-motivo-calidad"><span>Motivo del bloqueo (solo si Calidad bloquea un lote)</span><input type="text" maxlength="200" data-alm-motivo-calidad/></label>${tabla(['Lote','Producto','Almacén','Cajas','Vence','Calidad','Ubicación','Calidad (QM)'],lotes)}
    <small class="alm-nota">Cada lote queda asociado a una ubicación. Solo se prepara lo que está liberado, vigente y ubicado.</small></section>`;
}

function faltantes(s,h,n,rol){
  if(!s.faltantes.length)return '';
  return `<section class="card alm-bloque"><h2>Faltantes escalados <small>WMS → Jefatura Comercial → cliente</small></h2>${s.faltantes.map(f=>{
    const lin=f.lineas.map(l=>`${h.esc(nom(n,l.id_producto))}: indicadas ${l.indicadas}, preparadas ${l.preparadas}, faltan <b>${l.faltante}</b> (${h.esc(MOTIVOS[l.motivo]||l.motivo)})`).join('<br/>');
    return `<article class="alm-faltante"><div class="alm-cab">${est(h,f.estado)} ${h.badge('Prioridad '+f.prioridad,f.prioridad==='ALTA'?'error':'warn')} <small>Plazo ${h.day(f.plazo)} · Responsable: ${h.esc(f.responsable)}</small></div>
      <p>${lin}</p><p class="alm-nota">Recomendación del agente: <b>${f.recomendacion==='DESPACHO_PARCIAL'?'despacho parcial de lo preparado':'informar una nueva fecha'}</b>. La decisión no es del agente: la toma Jefatura Comercial y la acepta el cliente.</p>
      ${f.opcion?`<p class="alm-nota">Opción aprobada: <b>${f.opcion==='PARCIAL'?'despacho parcial':'nueva fecha '+h.day(f.nueva_fecha)}</b>${f.comentario?` · ${h.esc(f.comentario)}`:''}</p>`:''}</article>`;}).join('')}</section>`;
}

function cargas(s,h,n){
  if(!s.cargas.length)return `<section class="card alm-bloque"><h2>Carga autorizada <small>WMS → Transporte</small></h2><p class="alm-texto">Aún no hay cargas autorizadas. Se autoriza cuando una preparación queda completa o cuando se aprueba un despacho parcial.</p></section>`;
  return `<section class="card alm-bloque"><h2>Carga autorizada <small>WMS → Transporte</small></h2>${s.cargas.map(c=>`<article class="alm-carga"><div class="alm-cab"><b>${h.esc(c.numero)}</b> ${est(h,c.estado)} <small>${h.day(c.fecha)}</small></div>
    ${tabla(['Producto','Cajas','Lotes y ubicaciones'],c.lineas.map(l=>`<tr><td>${h.esc(nom(n,l.id_producto))}</td><td>${l.cajas}</td><td>${l.lotes.map(t=>`${h.esc(t.id_lote)} (${h.esc(t.id_ubicacion)}): ${t.cajas}`).join('<br/>')}</td></tr>`))}</article>`).join('')}
    <small class="alm-nota">Esto es lo único que Transporte puede mover: cajas preparadas y autorizadas, con su lote y ubicación.</small></section>`;
}

function guiasRemision(s,h,n){
  if(!s.tms)return '';
  const emitidas=s.guias||[];
  if(!s.guias_pendientes.length&&!emitidas.length)return '';
  const E={EMITIDA:['Emitida','success'],ENTREGADA:['Entregada','success'],ENTREGADA_CON_DIFERENCIA:['Entregada con diferencia','warn'],NO_ENTREGADA:['No entregada','error'],RETORNADA:['Retornada','warn'],ANULADA:['Anulada','neutral']};
  return `<section class="card alm-bloque"><h2>Guía de remisión <small>la emite el almacén antes de que salga la mercadería</small></h2>
    ${s.guias_pendientes.map(g=>`<article class="alm-faltante"><div class="alm-cab">${h.badge('Falta la guía','warn')} <b>${h.esc(g.numero)}</b> <small>${g.cajas} cajas · ${h.esc(g.requisito.toLowerCase())} · ${h.esc(g.id_vehiculo)} · ${h.esc(g.conductor)} · sale ${h.esc(g.hora_salida)}</small></div>
      <p class="alm-nota">Transporte ya planificó el vehículo y el conductor. Sin guía de remisión, Transporte no puede despachar.</p>
      <div class="alm-acciones">${h.button('Emitir guía de remisión',`data-alm="emitir_guia" data-viaje="${h.esc(g.id_orden)}"`,'primary')}</div></article>`).join('')}
    ${emitidas.length?tabla(['Guía','Tipo','Viaje','Carga','Vehículo','Conductor','Cajas','Estado',''],emitidas.map(g=>{const e=E[g.estado]||[g.estado,'neutral'];
      const anular=g.estado==='EMITIDA'&&(s.viajes_con_guia||[]).includes(g.numero_viaje)?`<input type="text" maxlength="200" placeholder="Motivo de la anulación" data-alm-motivo-guia="${h.esc(g.id)}"/> ${h.button('Anular',`data-alm="anular_guia" data-guia="${h.esc(g.id)}"`,'secondary')}`:'';
      return `<tr><td><b>${h.esc(g.numero)}</b></td><td>GRE remitente · ${h.esc(String(g.modalidad||'').replaceAll('_',' ').toLowerCase())}</td><td>${h.esc(g.numero_viaje)}</td><td>${h.esc(g.numero_carga||'')}</td><td>${h.esc(g.vehiculo?.id_vehiculo||'')} ${h.esc(g.vehiculo?.placa||'')}</td><td>${h.esc(g.conductor)}</td><td>${g.cajas}</td><td>${h.badge(e[0],e[1])}${g.motivo_anulacion?` <small>${h.esc(g.motivo_anulacion)}</small>`:''}</td><td>${anular}</td></tr>`;})):''}
    <small class="alm-nota">Gloria es dueña de los bienes: emite la guía de remisión remitente con productos, cantidades, punto de partida y llegada y motivo (venta). La flota es propia (transporte privado, supuesto G6), así que no hay guía de transportista. Norma: SUNAT, no son las PPT.</small></section>`;
}

function bitacora(s,h){
  return `<section class="card alm-bloque"><h2>Datos que viajan entre sistemas <small>bitácora inmutable · correlación = ID de pedido</small></h2>
    ${s.eventos.length?tabla(['Hora','Evento','Origen → destino','Versión','Estado','Resultado'],s.eventos.map(e=>`<tr><td>${hora(e.creado_en)}</td><td><b>${h.esc(e.tipo)}</b></td><td>${h.esc(e.origen)} → ${h.esc(e.destino)}</td><td>${e.version}</td><td>${h.esc(String(e.estado).replaceAll('_',' '))}</td><td>${h.esc(e.resultado)}</td></tr>`)):'<p class="alm-texto">Sin eventos todavía.</p>'}
    <small class="alm-nota">Cada evento guarda identificador, origen, destino, tipo, versión, estado, resultado y fecha. Los duplicados se ignoran por su clave.</small></section>`;
}

export function vistaAlmacen(s,inv,h,n){
  return `${h.head('📦','Agente de Almacén','Recibir, ubicar, preparar y confirmar. El agente valida y escala; las decisiones son de personas.')}
  <section class="card alm-estado"><div><b>Pedido ${h.esc(s.pedido.id_pedido.slice(0,8).toUpperCase())}</b> ${h.esc(s.pedido.cliente?.razon_social||'')} ${h.badge(String(s.pedido.estado).replaceAll('_',' '),s.pedido.estado==='PREPARADO'?'success':'warn')}</div>
    <div class="alm-siguiente"><span>Siguiente paso</span><strong>${h.esc(s.siguiente_paso)}</strong></div></section>
  ${alertas(s,h)}${ordenActiva(s,h,n)}${resumenProductos(s,h,n)}${produccionPendiente(s,h,n)}${faltantes(s,h,n)}${inventario(inv,h,n)}${cargas(s,h,n)}${guiasRemision(s,h,n)}${bitacora(s,h)}`;
}

/** Decisión de Jefatura Comercial sobre un faltante (se muestra en su bandeja). */
export function faltanteJefatura(s,h,n){
  const abiertos=(s?.faltantes||[]).filter(f=>f.estado==='ABIERTO');
  if(!abiertos.length)return '';
  return `<section class="card alm-bloque"><h2>Faltantes del almacén por decidir</h2>${abiertos.map(f=>`<article class="alm-faltante"><div class="alm-cab">${h.badge('Prioridad '+f.prioridad,f.prioridad==='ALTA'?'error':'warn')} <small>Plazo ${h.day(f.plazo)}</small></div>
    <p>${f.lineas.map(l=>`${h.esc(nom(n,l.id_producto))}: faltan <b>${l.faltante}</b> de ${l.indicadas} (${h.esc(MOTIVOS[l.motivo]||l.motivo)})`).join('<br/>')}</p>
    <p class="alm-nota">Recomendación del agente: ${f.recomendacion==='DESPACHO_PARCIAL'?'despacho parcial':'nueva fecha'}.</p>
    <div class="alm-conf"><label class="field"><span>Opción</span><select data-alm-opcion="${h.esc(f.id)}"><option value="PARCIAL" ${f.recomendacion==='DESPACHO_PARCIAL'?'selected':''}>Despacho parcial</option><option value="NUEVA_FECHA" ${f.recomendacion==='NUEVA_FECHA'?'selected':''}>Nueva fecha</option></select></label>
    <label class="field"><span>Nueva fecha</span><input type="date" data-alm-fecha="${h.esc(f.id)}"/></label>
    <label class="field"><span>Comentario (obligatorio si rechazas)</span><input type="text" maxlength="200" data-alm-coment="${h.esc(f.id)}"/></label></div>
    <div class="alm-acciones">${h.button('Aprobar opción',`data-alm="decidir_aprobar" data-falt="${h.esc(f.id)}"`,'primary')} ${h.button('Rechazar',`data-alm="decidir_rechazar" data-falt="${h.esc(f.id)}"`,'secondary')}</div></article>`).join('')}</section>`;
}

/** Respuesta del cliente a la alternativa aprobada por Jefatura (se muestra en Pedidos). */
export function faltanteCliente(s,h,n){
  const pend=(s?.faltantes||[]).filter(f=>f.estado==='APROBADO_JEFATURA');
  if(!pend.length)return '';
  return `<section class="card alm-bloque"><h2>Tu pedido tiene una alternativa por aceptar</h2>${pend.map(f=>`<article class="alm-faltante">
    <p>${f.lineas.map(l=>`De ${h.esc(nom(n,l.id_producto))} no pudimos preparar ${l.faltante} cajas.`).join(' ')}</p>
    <p><b>${f.opcion==='PARCIAL'?'Te proponemos despachar ahora lo que está preparado y programar el resto después.':`Te proponemos entregar el resto el ${h.day(f.nueva_fecha)}.`}</b></p>
    <div class="alm-acciones">${h.button('Acepto',`data-alm="cliente_acepta" data-falt="${h.esc(f.id)}"`,'primary')} ${h.button('No acepto',`data-alm="cliente_rechaza" data-falt="${h.esc(f.id)}"`,'secondary')}</div></article>`).join('')}</section>`;
}
