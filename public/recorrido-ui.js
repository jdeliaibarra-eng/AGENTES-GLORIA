// Vistas del recorrido posterior al pedido (PC4). Son funciones puras: reciben el seguimiento que devuelve /api/recorrido
// y los ayudantes de app.js (esc, money, day...) y devuelven HTML. No llaman al servidor: los botones llevan data-rec="..."
// y app.js ejecuta la acción. Las reglas y los montos NUNCA se calculan aquí: todo viene ya validado por el backend.
const ESTADO_PASO={COMPLETADO:['Completado','success'],EN_PROCESO:['En proceso','warn'],PENDIENTE:['Pendiente','neutral'],NO_APLICA:['No aplica','neutral'],BLOQUEADO:['Bloqueado','error']};
const ESTADO_CONC={CONCILIADO:['Cuadra','success'],PARCIAL_AUTORIZADO:['Parcial autorizada','warn'],DISCREPANCIA:['Discrepancia','error'],SIN_FACTURAS:['Sin facturas','neutral']};
const MOTIVO={FALTANTE_SIN_AUTORIZACION:'Faltante sin autorización',FACTURADO_MAS_QUE_ENTREGADO:'Facturado más de lo entregado',FACTURA_NO_COINCIDE_CON_GUIA:'La factura no coincide con la guía',GUIA_MAYOR_AL_PEDIDO:'La guía supera el pedido',PRODUCTO_FUERA_DEL_PEDIDO:'Producto fuera del pedido',MONTO_NO_COINCIDE:'El monto no coincide'};
const RESULTADO={COINCIDE:['Coincide','success'],VARIACION_AUTORIZADA:['Variación autorizada','warn'],DISCREPANCIA:['Discrepancia','error']};

export const nombresProducto=productos=>Object.fromEntries((productos||[]).map(p=>[p.id_producto,p.nombre]));
const nom=(n,id)=>n[id]||id;
const total=l=>l.reduce((t,x)=>t+Number(x.cajas),0);

function otifCaja(titulo,o,h){
  const clase=o.estado==='CUMPLIDO'?'ok':o.estado==='INCUMPLIDO'?'mal':'pend';
  const motivo=o.partes?.find(p=>p.motivo)?.motivo;
  return `<div class="rc-otif ${clase}"><small>${h.esc(titulo)}</small><strong>${h.esc(o.estado)}</strong>${motivo?`<em>${motivo==='TARDE'?'entregado tarde':'entrega incompleta'}</em>`:''}</div>`;
}
const chip=(estado,h)=>{const [t,c]=ESTADO_PASO[estado]||[estado,'neutral'];return h.badge(t,c);};

export function sinPedido(h,mensaje){
  return `<div class="card empty rc-vacio">${h.esc(mensaje||'Todavía no hay un pedido confirmado para este cliente.')}<br/><small>Confirma un pedido en el chat o, en el modo «Caso PC4 · 360 cajas», usa el botón «Iniciar caso PC4».</small></div>`;
}

// Panel del chat: indicadores OTIF y línea de tiempo con responsable de cada paso.
export function panelSeguimiento(rec,h){
  return `<section class="card rc-panel" aria-label="Seguimiento del pedido"><h2>🚚 Seguimiento del pedido</h2>
  <div class="rc-otifs">${otifCaja('OTIF original',rec.otif.original,h)}${otifCaja('OTIF renegociado',rec.otif.renegociada,h)}</div>
  <ol class="rc-timeline">${rec.pasos.map(p=>`<li class="rc-paso ${p.estado.toLowerCase()}"><div class="rc-paso-top"><strong>${h.esc(p.titulo)}</strong>${chip(p.estado,h)}</div>
    <small>Responsable: ${h.esc(p.responsable)}</small>${p.alerta?`<span class="rc-alerta">⚠ ${h.esc(p.alerta)}</span>`:''}${p.detalle&&!p.alerta?`<small class="rc-detalle">${h.esc(p.detalle)}</small>`:''}</li>`).join('')}</ol>
  <div class="rc-reglas"><strong>Reglas de control</strong><ul><li>No despachar sin pedido aprobado.</li><li>No facturar más de lo entregado.</li><li>Pedido, guía y factura deben coincidir.</li><li>Todo cambio de entrega requiere aceptación del cliente y aprobación humana.</li><li>Todo queda en bitácora.</li></ul></div></section>`;
}

// Mensaje del agente en el chat cuando propone un cambio de entrega. El texto lo arman las reglas, no la IA.
export function mensajeCambioEntrega(rec,h,n){
  const s=rec.solicitud;
  if(!s||!['PENDIENTE_JEFATURA','APROBADA_JEFATURA'].includes(s.estado))return '';
  const lineas=s.propuesta.lineas;
  const falta=rec.lineas.filter(l=>l.pedido>l.preparado);
  const fechas=[...new Set(lineas.map(l=>l.fecha))].sort();
  const porFecha=fechas.map(f=>`${total(lineas.filter(l=>l.fecha===f))} cajas el ${h.fechaLarga(f)}`).join(' y ');
  const detalleFalta=falta.map(l=>`${l.pedido-l.preparado} cajas de ${nom(n,l.id_producto)}`).join(' y ');
  const faltaTxt=falta.length?`En el almacén solo hay ${rec.cifras.preparado} de las ${rec.cifras.pedido} cajas liberadas. Las ${detalleFalta} llegarán después, por la producción programada. `:'';
  let estado='';
  if(s.aceptada_cliente&&s.estado==='PENDIENTE_JEFATURA')estado='Usted ya aceptó. Falta la aprobación de Jefatura Comercial.';
  else if(s.estado==='APROBADA_JEFATURA')estado='Jefatura Comercial ya aprobó el cambio. Falta su aceptación.';
  else estado='Este cambio requiere su aceptación y la aprobación de Jefatura Comercial.';
  const botones=!s.aceptada_cliente?`<div class="chat-actions rc-acc">${h.button('✓ Aceptar',`data-rec="cliente_acepta" data-sol="${h.esc(s.id)}"`,'primary')}${h.button('✕ Rechazar',`data-rec="cliente_rechaza" data-sol="${h.esc(s.id)}"`,'outline')}</div>`:'';
  return `<div class="chat-row agente rc-msg"><div class="avatar">🤖</div><div class="bubble"><strong>Agente Comercial</strong><br/>${h.esc(faltaTxt)}Le propongo una <b>entrega parcial</b>: ${h.esc(porFecha)}. ${h.esc(estado)}${s.estado==='PENDIENTE_JEFATURA'&&!s.aceptada_cliente?' ¿Acepta?':''}<div class="msg-meta">Mensaje generado por reglas ERP/CRM · decisión humana pendiente</div></div></div>${botones}`;
}

// ---------- Agente de Almacén ----------
export function vistaAlmacen(rec,h,n){
  const falta=rec.cifras.pedido-rec.cifras.preparado,prepararYa=rec.cifras.preparado>0;
  const lista=rec.carga_pendiente,s=rec.solicitud;
  const aviso=!s?(prepararYa&&falta>0?`<div class="notice warn">Faltan ${falta} cajas. Registra la preparación y el agente propondrá una entrega parcial.</div>`:'')
    :['PENDIENTE_JEFATURA','APROBADA_JEFATURA'].includes(s.estado)?`<div class="notice warn">⚠ <strong>Solicitud de cambio de entrega enviada a Jefatura Comercial.</strong> Estado: ${s.estado==='APROBADA_JEFATURA'?'aprobada, falta la aceptación del cliente':s.aceptada_cliente?'el cliente aceptó, falta Jefatura':'pendiente de aprobación'}. <small>El agente propone; la aprobación del cambio es de una persona.</small></div>`
    :s.estado==='APLICADA'?`<div class="notice">✓ Cambio de entrega aprobado y aceptado: rige la promesa renegociada (v${rec.promesa_vigente.version}).</div>`
    :`<div class="notice error">La solicitud de cambio fue rechazada (${h.esc(s.estado.replaceAll('_',' ').toLowerCase())}). Rige la promesa original.</div>`;
  const listo=lista?`<div class="notice">✓ <strong>${lista.cajas} cajas listas para despacho</strong> (${Number(lista.peso_kg).toLocaleString('es-PE')} kg · ${lista.volumen_m3} m³ estimados). El almacén termina aquí: <b>Transporte</b> acepta la carga y emite la guía de remisión. ${h.button('Ir a Transporte','data-view="ag_transporte"','secondary')}</div>`:'';
  const picking=(rec.lotes||[]).length?`<div class="table-wrap"><table class="data-table"><thead><tr><th>Lote</th><th>Producto</th><th>Almacén</th><th>Cajas</th><th>Calidad</th><th>Vence</th></tr></thead><tbody>${rec.lotes.map(l=>`<tr><td>${h.esc(l.id_lote)}</td><td>${h.esc(nom(n,l.id_producto))}</td><td>${h.esc(l.almacen)}</td><td>${l.cajas}</td><td>${h.badge(l.calidad==='LIBERADO'?'Liberado':l.calidad,l.calidad==='LIBERADO'?'success':'warn')}</td><td>${h.day(l.fecha_vencimiento)}</td></tr>`).join('')}</tbody></table></div>`:'<div class="card empty">No quedan lotes de stock reservados para este pedido.</div>';
  return `${h.head('📦','Agente de Almacén','Revisa lotes liberados, prepara y embala. Termina cuando el pedido queda listo para despacho.')}
  <div class="card rc-strip"><span><b>Pedido:</b> ${rec.cifras.pedido} cajas</span><span><b>Preparado y embalado:</b> ${rec.cifras.preparado}</span><span><b>Listo para despacho:</b> ${lista?lista.cajas:0}</span><span><b>Estado:</b> ${h.badge(rec.pedido.estado.replaceAll('_',' '),'neutral')}</span><span>${h.button('Ver pedido',`data-doc="pedido" data-id="${h.esc(rec.pedido.id_pedido)}"`,'outline')}</span></div>
  <div class="rc-grid2"><section class="card rc-bloque"><h2>Preparación y embalaje</h2><div class="table-wrap"><table class="data-table"><thead><tr><th>Producto</th><th>Pedido</th><th>Preparado</th><th>Faltante</th><th>Indicar preparado</th></tr></thead><tbody>
  ${rec.lineas.map(l=>`<tr class="${prepararYa&&l.pedido>l.preparado?'rc-fila-alerta':''}"><td>${h.esc(nom(n,l.id_producto))}</td><td>${l.pedido}</td><td>${l.preparado}</td><td>${prepararYa||rec.lineas.some(x=>x.preparado>0)?l.pedido-l.preparado:'—'}</td><td><input class="rc-num" type="number" min="${l.despachado}" max="${l.pedido}" step="1" data-prep="${h.esc(l.id_producto)}" value="${l.preparado||''}" placeholder="${l.pedido}" aria-label="Cajas preparadas de ${h.esc(nom(n,l.id_producto))}"/></td></tr>`).join('')}</tbody></table></div>
  <div class="rc-acciones">${h.button('Preparar y embalar con el stock reservado','data-rec="preparar"','primary')}${h.button('Registrar cantidades indicadas','data-rec="preparar_manual"','secondary')}</div>
  <small class="rc-nota">«Registrar cantidades indicadas» sirve para dictar lo que se prepara (por ejemplo, 70 de 100). No puede superar el pedido ni lo que realmente hay: stock liberado por Calidad y producción ya liberada. Si hay diferencia, el agente la reporta y propone una entrega parcial.</small></section>
  <section class="card rc-bloque"><h2>Picking: de dónde sale cada caja</h2>${picking}
  <small class="rc-nota">Solo cuentan los lotes que siguen liberados por Calidad y vigentes. La ubicación se muestra a nivel de almacén y lote (pasillo y posición no se modelan en esta demo).</small></section></div>${listo}${produccionCalidad(rec,h,n)}${aviso}`;
}

// Producción asignada al pedido: solo cuenta para preparar y despachar cuando Calidad (QM) la libera, y nunca antes de su fecha.
function produccionCalidad(rec,h,n){
  if(!rec.produccion?.length)return '';
  const pendientes=rec.produccion.filter(p=>p.estado!=='LIBERADA');
  const fechas=pendientes.map(p=>p.fecha_disponibilidad).sort(),desde=fechas[0],hasta=fechas.at(-1);
  return `<section class="card rc-bloque"><h2>Producción asignada · liberación de Calidad</h2><div class="table-wrap"><table class="data-table"><thead><tr><th>Producto</th><th>Cajas</th><th>Disponible desde</th><th>Estado</th></tr></thead><tbody>
  ${rec.produccion.map(p=>`<tr><td>${h.esc(nom(n,p.id_producto))}</td><td>${p.cajas}</td><td>${h.day(p.fecha_disponibilidad)}</td><td>${p.estado==='LIBERADA'?h.badge('Liberada por Calidad','success'):h.badge('Pendiente de Calidad','warn')}</td></tr>`).join('')}</tbody></table></div>
  ${pendientes.length?`<div class="rc-acciones"><label class="field">Fecha de liberación <input class="rc-num" style="width:150px" type="date" data-calidad-fecha value="${h.esc(hasta<rec.hoy?rec.hoy:hasta)}" min="${h.esc(desde<rec.hoy?rec.hoy:desde)}" aria-label="Fecha de liberación de Calidad"/></label>${h.button('Registrar liberación de Calidad','data-rec="liberar_calidad"','secondary')}</div>`:''}
  <small class="rc-nota">Calidad (QM) es quien libera la producción. Sin liberación esas cajas no cuentan para preparar ni se pueden despachar, y no salen antes de su fecha de disponibilidad.</small></section>`;
}

// ---------- Agente de Transporte ----------
export function vistaTransporte(rec,h,n){
  const c=rec.carga_pendiente,hoy=rec.hoy;
  const recepcionDe=gid=>(rec.recepciones||[]).filter(r=>r.id_guia===gid);
  const carga=c?`<section class="card rc-bloque"><h2>Carga lista para despacho</h2>
  <p style="margin:0 0 10px">El almacén dejó <b>${c.cajas} cajas</b> preparadas y embaladas: <b>${Number(c.peso_kg).toLocaleString('es-PE')} kg</b> · <b>${c.volumen_m3} m³</b> (estimados).</p>
  <div class="table-wrap"><table class="data-table"><thead><tr><th>Producto</th><th>Cajas</th></tr></thead><tbody>${c.lineas.map(l=>`<tr><td>${h.esc(nom(n,l.id_producto))}</td><td>${l.cajas}</td></tr>`).join('')}</tbody></table></div>
  <div class="rc-form"><label class="field">Vehículo <select data-veh>${rec.flota.map(v=>`<option value="${h.esc(v.id)}" ${v.id===c.vehiculo_sugerido?'selected':''}>${h.esc(v.tipo)} · ${v.capacidad_kg.toLocaleString('es-PE')} kg / ${v.capacidad_m3} m³${v.id===c.vehiculo_sugerido?' (sugerido)':''}</option>`).join('')}</select></label>
  <label class="field">Ventana horaria <select data-ventana>${rec.ventanas.map(v=>`<option>${h.esc(v)}</option>`).join('')}</select></label>
  <label class="field">Fecha de despacho (opcional) <input class="rc-num" style="width:150px" type="date" data-despacho-fecha min="${h.esc(hoy)}" aria-label="Fecha de despacho"/></label></div>
  <p class="rc-nota" style="margin:10px 0 0">Ruta: Almacén Gloria → dirección del cliente (≈ 18 km · 55 min, simulados). Hoy en la simulación: ${h.day(hoy)}.</p>
  <div class="rc-acciones">${h.button('Aceptar carga y despachar','data-rec="despachar"','primary')}</div>
  <small class="rc-nota">Control del TMS: la carga no puede exceder la capacidad del vehículo. Al despachar se emite la guía de remisión y baja el stock físico. No se despacha más de lo que el almacén dejó listo.</small></section>`
    :`<section class="card rc-bloque"><h2>Carga lista para despacho</h2><div class="card empty">No hay carga lista. El almacén debe preparar y embalar el pedido primero.</div></section>`;
  const entregas=rec.guias.length?`<div class="table-wrap"><table class="data-table"><thead><tr><th>Guía</th><th>Cajas</th><th>Fecha</th><th>Vehículo y ventana</th><th>Estado</th><th>Documento</th><th>Constancia de entrega (POD)</th></tr></thead><tbody>${rec.guias.map(g=>{
    const t=g.transporte||{},r=recepcionDe(g.id).at(-1),k=r?.constancia;
    const pod=g.estado==='ENTREGADA'?`${h.esc(k?`Recibió ${k.recibido_por} a las ${k.hora}`:'Recibida')}`
      :`<div class="rc-pod"><input class="rc-num" style="width:150px" data-pod-nombre="${h.esc(g.id)}" placeholder="¿Quién recibe?" maxlength="80" aria-label="Nombre de quien recibe"/><input class="rc-num" style="width:90px" type="time" data-pod-hora="${h.esc(g.id)}" value="10:00" aria-label="Hora de entrega"/>${h.button('Registrar entrega',`data-rec="recepcion" data-guia="${h.esc(g.id)}"`,'primary')}</div>`;
    return `<tr><td>${h.esc(g.numero)}</td><td>${total(g.lineas)}</td><td>${h.day(g.fecha)}</td><td>${h.esc(t.vehiculo_tipo||'—')}${t.conductor?` · ${h.esc(t.conductor)}`:''}<br/><small>${h.esc(t.ventana||'')}</small></td><td>${h.badge(g.estado==='ENTREGADA'?'Entregada':'En ruta',g.estado==='ENTREGADA'?'success':'warn')}</td><td>${h.button('Ver guía',`data-doc="guia" data-id="${h.esc(g.id)}"`,'outline')}</td><td>${pod}</td></tr>`;}).join('')}</tbody></table></div>`
    :'<div class="card empty">Todavía no hay guías despachadas.</div>';
  return `${h.head('🚚','Agente de Transporte','Acepta la carga, planifica vehículo y ruta, despacha con guía de remisión y cierra con la constancia de entrega.')}
  <div class="card rc-strip"><span><b>Despachado:</b> ${rec.cifras.despachado} cajas</span><span><b>Recibido por el cliente:</b> ${rec.cifras.entregado}</span><span><b>Promesa vigente:</b> v${rec.promesa_vigente.version} (${rec.promesa_vigente.partes.map(p=>`${p.cajas} el ${h.day(p.fecha)}`).join(' · ')})</span></div>
  ${carga}
  <section class="card rc-bloque"><h2>Despachos y entregas</h2>${entregas}
  <small class="rc-nota">La entrega se acredita con la constancia (POD): nombre de quien recibe y hora real; una hora estimada no acredita la entrega. No se puede recibir más de lo que salió con guía y el OTIF se recalcula con cada recepción.</small></section>
  <div class="notice">Transporte, rutas, peso y volumen son simulados (supuestos sintéticos): no hay seguimiento GPS ni transportista real.</div>`;
}

// ---------- Agente de Mantenimiento ----------
export function vistaMantenimiento(datos,rec,h,n){
  const e=datos?.escenario_pc3,m=e?.mantenimiento?.[0];
  if(!e)return `${h.head('🛠','Agente de Mantenimiento','Impacto de paradas en la producción.')}<div class="notice">Este agente trabaja con el caso de la parada de la cerradora. Abre el modo «Caso PC4 · 360 cajas» (o el caso PC3) para ver su impacto.</div>`;
  const max=Math.max(e.capacidad_nominal,e.capacidad_ajustada,e.demanda_linea);
  const barra=(t,v,c)=>`<div class="rc-barra"><span>${h.esc(t)}</span><div><i class="${c}" style="width:${Math.round(v/max*100)}%"></i></div><b>${Number(v).toLocaleString('es-PE')} cajas</b></div>`;
  const prod=rec?.produccion?.[0];
  return `${h.head('🛠','Agente de Mantenimiento','Impacto de paradas en la producción.')}
  <div class="card rc-strip"><span><b>Equipo:</b> Cerradora de línea (${h.esc(m?.id_evento||'VEN-CIE-001')})</span><span><b>Parada:</b> ${h.esc(m?.duracion_horas||2)} horas el ${h.day(e.fecha_corte)}</span><span><b>Estado:</b> ${h.badge('Programada','warn')}</span></div>
  <div class="rc-grid2"><section class="card rc-bloque"><h2>Impacto en la capacidad</h2>${barra('Capacidad normal',e.capacidad_nominal,'azul')}${barra('Capacidad con parada',e.capacidad_ajustada,'celeste')}${barra('Carga prevista',e.demanda_linea,'ambar')}
  <div class="notice warn">Brecha de toda la línea: <strong>${e.brecha_linea} cajas</strong> (escala distinta de las 20 cajas faltantes del pedido).</div></section>
  <section class="card rc-bloque"><h2>Efecto en el pedido</h2><p>${prod?`Las <strong>${prod.cajas} cajas</strong> de ${h.esc(nom(n,prod.id_producto))} quedan disponibles el <strong>${h.day(prod.fecha_disponibilidad)}</strong> por la orden <strong>${h.esc(e.referencia_produccion)}</strong>.`:`La orden <strong>${h.esc(e.referencia_produccion)}</strong> ya no tiene cajas pendientes para este pedido.`}</p>
  <div class="rc-regla"><b>Decide solo:</b> informar el impacto de una parada. <b>Escala a:</b> Jefatura de Planta para reprogramar o priorizar.</div>
  <small class="rc-nota">El agente informa, no reprograma. Todo cambio queda en bitácora.</small></section></div>`;
}

// ---------- Agente de Finanzas ----------
export function vistaFinanzas(rec,h,n){
  const pendiente=rec.lineas.map(l=>({...l,por_facturar:l.entregado-l.facturado})).filter(l=>l.por_facturar>0);
  const monto=pendiente.reduce((t,l)=>t+l.por_facturar*l.precio_unitario*(1-l.descuento_pct/100),0);
  const c=rec.conciliacion;
  const [ct,cc]=ESTADO_CONC[c?.estado]||['Sin conciliar','neutral'];
  return `${h.head('🏦','Agente de Finanzas','Facturación, cuentas por cobrar y conciliación.')}
  <div class="card rc-strip"><span><b>Total del pedido:</b> ${h.money(rec.pedido.total)} (con IGV)</span><span><b>Pago:</b> ${h.esc(rec.pedido.forma_pago)}</span><span><b>Saldo por cobrar:</b> ${h.money(rec.cifras.saldo_por_cobrar)}</span><span><b>Conciliación:</b> ${h.badge(ct,cc)}</span></div>
  <div class="rc-grid2"><section class="card rc-bloque"><h2>Facturas</h2>${rec.facturas.length?`<div class="table-wrap"><table class="data-table"><thead><tr><th>Factura</th><th>Fecha</th><th>Cajas</th><th>Total con IGV</th><th>Documento</th></tr></thead><tbody>${rec.facturas.map(f=>`<tr><td>${h.esc(f.numero)}</td><td>${h.day(f.fecha)}</td><td>${total(f.lineas)}</td><td>${h.money(f.total)}</td><td>${h.button('Ver documento',`data-doc="factura" data-id="${h.esc(f.id)}"`,'outline')}</td></tr>`).join('')}</tbody><tfoot><tr><td colspan="3"><b>Total facturado</b></td><td><b>${h.money(rec.facturas.reduce((t,f)=>t+f.total,0))}</b></td><td></td></tr></tfoot></table></div>`:'<div class="card empty">Aún no hay facturas.</div>'}
  <p class="rc-nota">${pendiente.length?`Entregado sin facturar: ${total(pendiente.map(l=>({cajas:l.por_facturar})))} cajas (≈ ${h.money(monto*1.18)} con IGV).`:'No hay cajas entregadas pendientes de facturar.'}</p>
  <div class="rc-acciones">${h.button('Facturar lo entregado',`data-rec="facturar" ${pendiente.length?'':'disabled'}`,'primary')}${h.button('Conciliar','data-rec="conciliar"','secondary')}</div></section>
  <section class="card rc-bloque"><h2>Cuentas por cobrar</h2>${rec.cuentas_por_cobrar.length?`<div class="table-wrap"><table class="data-table"><thead><tr><th>Monto</th><th>Vence</th><th>Saldo</th><th>Estado</th><th>Cobro</th></tr></thead><tbody>${rec.cuentas_por_cobrar.map(x=>`<tr><td>${h.money(x.monto)}</td><td>${h.day(x.vencimiento)}</td><td>${h.money(x.saldo)}</td><td>${h.badge(x.estado==='COBRADA'?'Cobrada':x.estado==='PARCIAL'?'Parcial':'Pendiente',x.estado==='COBRADA'?'success':'warn')}</td><td>${x.saldo>0?`<input class="rc-num" type="number" min="0.01" max="${x.saldo}" step="0.01" data-cobro="${h.esc(x.id)}" value="${x.saldo}" aria-label="Monto a cobrar"/> ${h.button('Cobrar',`data-rec="cobrar" data-cxc="${h.esc(x.id)}"`,'primary')}`:'—'}</td></tr>`).join('')}</tbody></table></div>`:'<div class="card empty">Las cuentas por cobrar nacen al emitir cada factura.</div>'}
  <small class="rc-nota">Cobros simulados: no se mueve dinero real. En un pedido a crédito, lo cobrado libera la deuda vigente del cliente.</small></section></div>
  ${c?conciliacionTabla(c,h,n):''}
  <div class="rc-regla"><b>Decide solo:</b> facturar lo entregado si todo concilia. <b>Escala a:</b> Finanzas ante discrepancias entre pedido, guía y factura.</div>`;
}

function conciliacionTabla(c,h,n){
  const [t,cl]=ESTADO_CONC[c.estado]||[c.estado,'neutral'];
  return `<section class="card rc-bloque"><h2>Conciliación pedido – guía – factura ${h.badge(t,cl)}</h2>${c.lineas?.length?`<div class="table-wrap"><table class="data-table"><thead><tr><th>Producto</th><th>Pedido</th><th>Guía</th><th>Factura</th><th>Resultado</th></tr></thead><tbody>${c.lineas.map(l=>{const [rt,rc]=RESULTADO[l.resultado]||[l.resultado,'neutral'];return `<tr><td>${h.esc(nom(n,l.id_producto))}</td><td>${l.pedido}</td><td>${l.guia}</td><td>${l.facturado}</td><td>${h.badge(rt,rc)}${l.motivo?` <small>${h.esc(MOTIVO[l.motivo]||l.motivo)}</small>`:''}${l.resultado==='VARIACION_AUTORIZADA'?` <small>${l.pendiente_autorizado} cajas pendientes autorizadas</small>`:''}</td></tr>`;}).join('')}</tbody></table></div>`:''}
  ${(c.discrepancias||[]).filter(d=>!d.id_producto).map(d=>`<div class="notice error">${h.esc(MOTIVO[d.motivo]||d.motivo)}${d.diferencia!==undefined?`: diferencia ${h.money(d.diferencia)}`:''}</div>`).join('')}
  ${c.requiere_persona?'<div class="notice error">Requiere la decisión de una persona de Finanzas. El agente no corrige ni oculta la diferencia.</div>':''}</section>`;
}

// ---------- Evidencia ----------
export function vistaEvidencia(rec,h,n){
  const c=rec.conciliacion,[ct,cc]=ESTADO_CONC[c?.estado]||['Sin conciliar','neutral'];
  const fill=rec.otif.original.fill_rate_primera_pct;
  const hora=x=>x?new Date(x).toLocaleTimeString('es-PE',{hour:'2-digit',minute:'2-digit',second:'2-digit',timeZone:'America/Lima'}):'';
  return `${h.head('🗂','Evidencia y control del pedido','Qué pasó, quién lo aprobó y cómo cuadran los documentos.')}
  <div class="rc-kpis"><div class="card rc-kpi"><small>Cumplimiento de la primera entrega</small><strong>${fill}%</strong></div>${[['OTIF original',rec.otif.original],['OTIF renegociado',rec.otif.renegociada]].map(([t,o])=>`<div class="card rc-kpi">${otifCaja(t,o,h)}</div>`).join('')}<div class="card rc-kpi"><small>Conciliación</small>${h.badge(ct,cc)}</div></div>
  <div class="rc-grid2"><section class="card rc-bloque"><h2>Promesas de entrega</h2><div class="table-wrap"><table class="data-table"><thead><tr><th>Versión</th><th>Tipo</th><th>Entregas prometidas</th><th>Estado</th></tr></thead><tbody>
  <tr><td>v${rec.promesa_original.version}</td><td>Original</td><td>${rec.promesa_original.partes.map(p=>`${p.cajas} el ${h.day(p.fecha)}`).join(' · ')}</td><td>${h.badge(rec.promesa_vigente.version===1?'Vigente':'Congelada',rec.promesa_vigente.version===1?'success':'neutral')}</td></tr>
  ${rec.promesa_vigente.version>1?`<tr><td>v${rec.promesa_vigente.version}</td><td>Renegociada</td><td>${rec.promesa_vigente.partes.map(p=>`${p.cajas} el ${h.day(p.fecha)}`).join(' · ')}</td><td>${h.badge('Vigente','success')}</td></tr>`:''}</tbody></table></div><small class="rc-nota">La promesa original no se edita: un cambio crea una versión nueva y el OTIF se mide contra las dos.</small>
  <h2 style="margin-top:16px">Facturación</h2>${rec.facturas.length?`<div class="table-wrap"><table class="data-table"><tbody>${rec.facturas.map(f=>`<tr><td>${h.esc(f.numero)} (${total(f.lineas)} cajas)</td><td>${h.money(f.total)}</td></tr>`).join('')}<tr><td><b>Total (con IGV)</b></td><td><b>${h.money(rec.facturas.reduce((t,f)=>t+f.total,0))}</b></td></tr></tbody></table></div>`:'<div class="card empty">Sin facturas todavía.</div>'}</section>
  <section class="card rc-bloque"><h2>Bitácora de decisiones</h2>${rec.bitacora.length?`<ol class="rc-bitacora">${rec.bitacora.map(b=>`<li><time>${h.esc(hora(b.creado_en))}</time><div><strong>${h.esc(b.agente)}</strong>${b.actor&&b.actor!==b.agente?` · <small>${h.esc(b.actor)}</small>`:''}<br/>${h.esc(b.accion)}</div></li>`).join('')}</ol>`:'<div class="card empty">Todavía no hay eventos. Cada paso del recorrido queda registrado aquí y no se puede editar.</div>'}</section></div>
  ${c?conciliacionTabla(c,h,n):''}`;
}

// ---------- Jefatura Comercial: aprobación del cambio de entrega ----------
export function cambioEntregaJefatura(rec,h,n){
  const s=rec?.solicitud;
  if(!s)return '';
  const lineas=s.propuesta.lineas.map(l=>`${l.cajas} ${nom(n,l.id_producto)} el ${h.day(l.fecha)}`).join(' · ');
  const pendiente=s.estado==='PENDIENTE_JEFATURA';
  return `<h2 class="section-title">Cambios de entrega</h2><article class="card staff-card" data-cambio-entrega="${h.esc(s.id)}"><div class="staff-meta"><strong>Entrega parcial del pedido</strong>${h.badge(s.estado.replaceAll('_',' '),pendiente?'warn':s.estado==='APLICADA'?'success':'neutral')}</div>
  <p>${h.esc(s.motivo)}. Nuevo reparto propuesto por el agente: <strong>${h.esc(lineas)}</strong>.<br/><small>Cliente: ${s.aceptada_cliente?'ya aceptó':'aún no responde'}. El cambio solo se aplica con la aceptación del cliente y tu aprobación.</small></p>
  ${pendiente?`<div class="staff-actions"><label class="field comment">Observación<input data-cambio-comentario maxlength="300" placeholder="Motivo / evidencia"/></label>${h.button('Aprobar',`data-rec="jefatura_aprueba" data-sol="${h.esc(s.id)}"`,'primary')}${h.button('Rechazar',`data-rec="jefatura_rechaza" data-sol="${h.esc(s.id)}"`,'danger')}</div>`:`<p><strong>Decisión:</strong> ${h.esc(s.estado.replaceAll('_',' '))}${s.comentario?' · '+h.esc(s.comentario):''}</p>`}</article>`;
}

// ---------- Documentos: guía de remisión, factura y nota de pedido (vista imprimible) ----------
// Son documentos SINTÉTICOS de demostración con el formato de los reales; no tienen validez tributaria (no son comprobantes electrónicos).
const dmy=x=>String(x).slice(0,10).split('-').reverse().join('/');
function cabeceraDoc(titulo,numero,fecha,h){
  return `<header class="rc-doc-cab"><div><strong class="rc-doc-emisor">LECHE GLORIA S.A.</strong><br/><small>Documento sintético de demostración · Lima, Perú</small></div>
  <div class="rc-doc-num"><b>${h.esc(titulo)}</b><span>${h.esc(numero)}</span>${fecha?`<small>Fecha de emisión: ${h.esc(dmy(fecha))}</small>`:''}</div></header>`;
}
function bloqueCliente(rec,h,rotulo){
  const c=rec.cliente;
  return `<section class="rc-doc-bloque"><h3>${h.esc(rotulo)}</h3><p><b>${h.esc(c?.razon_social||'Cliente del pedido')}</b><br/>RUC: ${h.esc(c?.ruc||'—')}<br/>${h.esc([c?.direccion,c?.distrito].filter(Boolean).join(', ')||'Dirección registrada en el pedido')}</p></section>`;
}
const pie=(h,texto)=>`<footer class="rc-doc-pie">${h.esc(texto)}</footer>`;
// tipo: 'guia' | 'factura' | 'pedido'. Devuelve {titulo,html} o null si no existe.
export function documento(tipo,id,rec,productos,h){
  const prod=Object.fromEntries((productos||[]).map(p=>[p.id_producto,p]));
  const nombre=i=>prod[i]?.nombre||i;
  const ref='PED-'+String(rec.pedido.id_pedido).slice(0,8).toUpperCase();
  if(tipo==='guia'){
    const g=rec.guias.find(x=>x.id===id);if(!g)return null;
    const recep=(rec.recepciones||[]).filter(r=>r.id_guia===g.id).at(-1),conformidad=recep?.constancia;
    const filas=g.lineas.map(l=>`<tr><td>${h.esc(nombre(l.id_producto))}</td><td>${h.esc(prod[l.id_producto]?.sku||'—')}</td><td class="n">${l.cajas}</td><td class="n">${prod[l.id_producto]?.unidades_caja?l.cajas*prod[l.id_producto].unidades_caja:'—'}</td></tr>`).join('');
    return {titulo:`Guía de remisión ${g.numero}`,html:`<article class="rc-doc">${cabeceraDoc('GUÍA DE REMISIÓN',g.numero,g.fecha,h)}
    <div class="rc-doc-grid">${bloqueCliente(rec,h,'Destinatario')}<section class="rc-doc-bloque"><h3>Traslado</h3><p>Motivo: Venta<br/>Pedido: ${h.esc(ref)}<br/>Punto de partida: Almacén Gloria (simulado)<br/>${g.transporte?`Vehículo: ${h.esc(g.transporte.vehiculo_tipo)} · ${h.esc(g.transporte.conductor)}<br/>Ruta: ${h.esc(g.transporte.ruta.origen)} → ${h.esc(g.transporte.ruta.destino)} (≈ ${g.transporte.ruta.distancia_km} km)<br/>Ventana: ${h.esc(g.transporte.ventana)}<br/>Peso y volumen estimados: ${Number(g.transporte.peso_kg).toLocaleString('es-PE')} kg · ${g.transporte.volumen_m3} m³<br/>`:'Transporte: simulado<br/>'}Estado: <b>${g.estado==='ENTREGADA'?'Entregada y recibida por el cliente':'Despachada, pendiente de recepción'}</b></p></section></div>
    <table class="rc-doc-tabla"><thead><tr><th>Producto</th><th>SKU</th><th>Cajas</th><th>Unidades</th></tr></thead><tbody>${filas}</tbody><tfoot><tr><td colspan="2"><b>Total</b></td><td class="n"><b>${total(g.lineas)}</b></td><td></td></tr></tfoot></table>
    ${conformidad?`<section class="rc-doc-bloque"><h3>Conformidad del cliente (constancia de entrega)</h3><p>Recibió: <b>${h.esc(conformidad.recibido_por)}</b> · Hora: <b>${h.esc(conformidad.hora)}</b> · Fecha: <b>${h.esc(dmy(recep.fecha))}</b></p></section>`:'<section class="rc-doc-bloque"><h3>Conformidad del cliente</h3><p>Pendiente de constancia de entrega.</p></section>'}
    ${pie(h,'La guía de remisión es el documento que respalda la salida del almacén. La factura solo puede emitirse por lo recibido con esta guía.')}</article>`};
  }
  if(tipo==='factura'){
    const f=rec.facturas.find(x=>x.id===id);if(!f)return null;
    const cxc=rec.cuentas_por_cobrar.find(c=>c.id_factura===f.id);
    const filas=f.lineas.map(l=>`<tr><td>${h.esc(nombre(l.id_producto))}</td><td class="n">${l.cajas}</td><td class="n">${h.money(l.precio_unitario)}</td><td class="n">${l.descuento_pct?l.descuento_pct+' %':'—'}</td><td class="n">${h.money(l.subtotal)}</td></tr>`).join('');
    return {titulo:`Factura ${f.numero}`,html:`<article class="rc-doc">${cabeceraDoc('FACTURA',f.numero,f.fecha,h)}
    <div class="rc-doc-grid">${bloqueCliente(rec,h,'Cliente')}<section class="rc-doc-bloque"><h3>Condiciones</h3><p>Pedido: ${h.esc(ref)}<br/>Pago: ${h.esc(rec.pedido.forma_pago)}${cxc?`<br/>Vence: ${h.esc(dmy(cxc.vencimiento))}`:''}<br/>Guías que respaldan la entrega: ${h.esc(rec.guias.map(g=>g.numero).join(', ')||'—')}</p></section></div>
    <table class="rc-doc-tabla"><thead><tr><th>Producto</th><th>Cajas</th><th>Precio por caja</th><th>Desc.</th><th>Importe</th></tr></thead><tbody>${filas}</tbody></table>
    <table class="rc-doc-totales"><tbody><tr><td>Subtotal (sin IGV)</td><td class="n">${h.money(f.subtotal)}</td></tr><tr><td>IGV (18 %)</td><td class="n">${h.money(f.igv)}</td></tr><tr class="t"><td>Total a pagar</td><td class="n">${h.money(f.total)}</td></tr></tbody></table>
    ${pie(h,'Se factura únicamente lo entregado y recibido. Documento sintético: no es un comprobante electrónico con validez tributaria.')}</article>`};
  }
  if(tipo==='pedido'){
    const filas=rec.lineas.map(l=>`<tr><td>${h.esc(nombre(l.id_producto))}</td><td class="n">${l.pedido}</td><td class="n">${h.money(l.precio_unitario)}</td><td class="n">${l.descuento_pct?l.descuento_pct+' %':'—'}</td></tr>`).join('');
    return {titulo:`Pedido ${ref}`,html:`<article class="rc-doc">${cabeceraDoc('NOTA DE PEDIDO',ref,null,h)}
    <div class="rc-doc-grid">${bloqueCliente(rec,h,'Cliente')}<section class="rc-doc-bloque"><h3>Condiciones</h3><p>Pago: ${h.esc(rec.pedido.forma_pago)}<br/>Total con IGV: <b>${h.money(rec.pedido.total)}</b><br/>Promesa original: ${h.esc(rec.promesa_original.partes.map(p=>`${p.cajas} cajas el ${dmy(p.fecha)}`).join(' · '))}${rec.promesa_vigente.version>1?`<br/>Promesa vigente (v${rec.promesa_vigente.version}): ${h.esc(rec.promesa_vigente.partes.map(p=>`${p.cajas} el ${dmy(p.fecha)}`).join(' · '))}`:''}</p></section></div>
    <table class="rc-doc-tabla"><thead><tr><th>Producto</th><th>Cajas</th><th>Precio por caja</th><th>Desc.</th></tr></thead><tbody>${filas}</tbody><tfoot><tr><td><b>Total</b></td><td class="n"><b>${rec.cifras.pedido}</b></td><td colspan="2"></td></tr></tfoot></table>
    ${pie(h,'Pedido aprobado y confirmado. La promesa original no se edita: un cambio de entrega crea una versión nueva.')}</article>`};
  }
  return null;
}

// ---------- Vista del CLIENTE: estado simple de su pedido (sin indicadores internos, reglas ni bitácora) ----------
export function trackerCliente(rec,h){
  const c=rec.cifras,t=c.pedido;
  const fase=(hecho,total)=>hecho<=0?'pendiente':hecho>=total?'listo':'curso';
  const pasos=[
    {t:'Pedido confirmado',e:'listo',d:`${t} cajas`},
    {t:'Preparando tu pedido',e:fase(c.preparado,t),d:c.preparado>0?`${c.preparado} de ${t} cajas preparadas`:'Aún no empieza'},
    {t:'En camino',e:fase(c.despachado,t),d:c.despachado>0?`${c.despachado} de ${t} cajas en camino`:'Aún no sale'},
    {t:'Entregado',e:fase(c.entregado,t),d:c.entregado>0?`${c.entregado} de ${t} cajas recibidas`:'Pendiente de entrega'},
    {t:'Facturado',e:fase(c.facturado,t),d:c.facturado>0?`${c.facturado} de ${t} cajas facturadas`:'Se factura lo entregado'}
  ];
  const prev=rec.promesa_vigente.partes.map(p=>`${p.cajas} cajas el ${h.day(p.fecha)}`).join(' · ');
  return `<section class="card rc-estado" aria-label="Estado de tu pedido"><h2>Estado de tu pedido</h2>
  <p class="rc-prev"><b>Entregas previstas:</b> ${h.esc(prev)}</p>
  <ol class="rc-pasos-cli">${pasos.map(p=>`<li class="${p.e}"><span class="rc-punto"></span><div><strong>${h.esc(p.t)}</strong><small>${h.esc(p.d)}</small></div></li>`).join('')}</ol></section>`;
}

// ---------- Vista del PERSONAL: seguimiento interno (indicadores, responsables y reglas) ----------
export function vistaSeguimientoPersonal(rec,h,n){
  const c=rec.cliente;
  return `${h.head('📋','Agente Comercial · seguimiento','Vista interna: estado del pedido, indicadores y reglas de control.')}
  <div class="card rc-strip"><span><b>Cliente:</b> ${h.esc(c?.razon_social||'—')}</span><span><b>Pedido:</b> ${rec.cifras.pedido} cajas · ${h.money(rec.pedido.total)}</span><span><b>Pago:</b> ${h.esc(rec.pedido.forma_pago)}</span><span><b>Estado:</b> ${h.badge(rec.pedido.estado.replaceAll('_',' '),'neutral')}</span><span>${h.button('Ver pedido','data-doc="pedido" data-id="'+h.esc(rec.pedido.id_pedido)+'"','outline')}</span></div>
  <div class="rc-grid2">${panelSeguimiento(rec,h)}
  <section class="card rc-bloque"><h2>Promesas de entrega</h2><div class="table-wrap"><table class="data-table"><thead><tr><th>Versión</th><th>Entregas prometidas</th><th>Estado</th></tr></thead><tbody>
  <tr><td>v${rec.promesa_original.version} · original</td><td>${rec.promesa_original.partes.map(p=>`${p.cajas} el ${h.day(p.fecha)}`).join(' · ')}</td><td>${h.badge(rec.promesa_vigente.version===1?'Vigente':'Congelada',rec.promesa_vigente.version===1?'success':'neutral')}</td></tr>
  ${rec.promesa_vigente.version>1?`<tr><td>v${rec.promesa_vigente.version} · renegociada</td><td>${rec.promesa_vigente.partes.map(p=>`${p.cajas} el ${h.day(p.fecha)}`).join(' · ')}</td><td>${h.badge('Vigente','success')}</td></tr>`:''}</tbody></table></div>
  <small class="rc-nota">La promesa original no se edita. El cambio de entrega lo propone el agente y lo aprueban el cliente y Jefatura Comercial.</small>
  ${rec.solicitud?`<div class="notice ${rec.solicitud.estado==='APLICADA'?'':'warn'}" style="margin-top:12px">Cambio de entrega: <strong>${h.esc(rec.solicitud.estado.replaceAll('_',' '))}</strong>. Cliente: ${rec.solicitud.aceptada_cliente?'aceptó':'pendiente'}.</div>`:''}</section></div>`;
}
