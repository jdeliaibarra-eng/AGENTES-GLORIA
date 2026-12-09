// Pantallas de Finanzas operativas: cuentas por cobrar, cuentas por pagar y conciliación bancaria.
// Solo dibuja HTML a partir del seguimiento que entrega /api/finanzas; las reglas viven en el servidor (lib/finanzas.js).
const ESTADO={EMITIDA:['Emitida','neutral'],COBRADA_PARCIAL:['Cobro parcial','warn'],COBRADA:['Cobrada','success'],EN_REVISION:['En revisión','error'],APROBADA:['Aprobada para pago','success'],
  RECHAZADA:['Rechazada','error'],PAGADA:['Pagada','success'],PENDIENTE:['Pendiente de aplicar','warn'],APLICADO:['Aplicado','success'],EMITIDA_OC:['Emitida','neutral'],RECIBIDA_PARCIAL:['Recibida parcial','warn'],RECIBIDA:['Recibida','success']};
const PRIORIDAD={ALTA:'error',MEDIA:'warn',BAJA:'neutral'};
const TRAMOS={POR_VENCER:'Por vencer','1_30':'1–30 días','31_60':'31–60 días',MAS_60:'Más de 60 días'};
const tabla=(cab,filas)=>filas.length?`<div class="table-wrap"><table class="data-table"><thead><tr>${cab.map(c=>`<th>${c}</th>`).join('')}</tr></thead><tbody>${filas.join('')}</tbody></table></div>`:'';
const est=(h,k,pref)=>{const [t,s]=ESTADO[k]||[String(k).replaceAll('_',' '),'neutral'];return h.badge(t,s);};

export const sinDatosFinanzas=()=>`<div class="card empty">Cargando Finanzas…</div>`;

function barra(s,h,ui){
  return `<div class="toolbar" style="margin-top:13px"><label class="field" style="min-width:210px"><span>Fecha de trabajo (simulada)</span><input type="date" data-fin-fecha value="${h.esc(ui.fecha||'')}" placeholder="${h.esc(s.fecha_corte)}"/></label>
    ${h.button('Aplicar fecha',`data-fin="refrescar"`,'secondary')}<small class="alm-nota">Corte actual: <b>${h.day(s.fecha_corte)}</b>. La cartera y los vencimientos se miden a esta fecha; si la dejas vacía se usa la de hoy.</small></div>
`;
}

function alertas(s,h,filtro){
  const a=s.alertas.filter(filtro);
  if(!a.length)return '';
  return `<section class="card alm-bloque"><h2>Alertas del agente <small>evento · evidencia · prioridad · plazo · responsable</small></h2>${a.map(x=>`<article class="alm-faltante"><div class="alm-fila">${h.badge(x.prioridad,PRIORIDAD[x.prioridad]||'neutral')} <b>${h.esc(x.tipo.replaceAll('_',' ').toLowerCase().replace('revision','revisión').replace('facturacion','facturación').replace('conciliacion','conciliación'))}</b> <small>· responsable: ${h.esc(x.responsable)} · plazo ${h.day(x.plazo)}</small></div><p>${h.esc(x.mensaje)}</p></article>`).join('')}
    <small class="alm-nota">El agente informa y propone. No emite documentos por su cuenta, no aprueba pagos ni cambia maestros: decide la persona responsable.</small></section>`;
}

function porFacturar(s,h){
  const p=s.cxc.por_facturar;
  if(!p.length)return `<section class="card alm-bloque"><h2>Entregas por facturar <small>prueba de entrega → factura</small></h2><p class="alm-nota">No hay entregas con constancia pendientes de facturar.</p></section>`;
  return `<section class="card alm-bloque"><h2>Entregas por facturar <small>prueba de entrega → factura</small></h2>${p.map(x=>{
    const id=h.esc(x.id_pedido);
    const acc=x.bloqueo?`<div class="notice ${x.autorizada?'':'warn'}"><b>No se puede facturar todavía.</b> ${h.esc(x.bloqueo)}</div>${/parcial/.test(x.bloqueo)&&!x.autorizada?`<div class="alm-conf"><label class="field"><span>Motivo de la autorización (Jefatura Comercial)</span><input type="text" maxlength="200" data-fin-coment="${id}" placeholder="Ej. el cliente acepta recibir el resto después"/></label></div><div class="alm-acciones">${h.button('Registrar autorización de Jefatura',`data-fin="autorizar_facturacion_parcial" data-pedido="${id}"`,'secondary')}</div>`:''}`
      :`<div class="alm-acciones">${h.button(`Emitir factura por ${h.money(x.total)}`,`data-fin="facturar" data-pedido="${id}"`,'primary')}</div>`;
    return `<article class="alm-faltante"><div class="alm-fila"><b>${h.esc(x.cliente||'Cliente')}</b> · ${x.cajas} cajas · total ${h.money(x.total)} (IGV incl.) ${x.completa?h.badge('Entrega completa','success'):h.badge('Entrega parcial','warn')}</div>${acc}</article>`;}).join('')}
    <small class="alm-nota">Regla: la factura se respalda en la constancia de entrega y solo con entrega completa; cualquier otra condición la autoriza Jefatura Comercial (supuesto G6, PC2).</small></section>`;
}

function cartera(s,h){
  const c=s.cxc.cartera;
  const fila=f=>`<tr><td>${h.esc(f.numero)}</td><td>${h.esc(f.razon_social)}</td><td>${h.day(f.fecha_emision)}</td><td>${h.day(f.fecha_vencimiento)}</td><td>${h.money(f.total)}</td><td><b>${h.money(f.saldo)}</b></td><td>${est(h,f.estado)}${f.vencida?' '+h.badge(`Vencida ${f.dias_vencida} d`,'error'):''}</td></tr>`;
  return `<section class="card alm-bloque"><h2>Cartera de clientes <small>antigüedad al ${h.day(s.fecha_corte)}</small></h2>
    <div class="alm-resumen"><div><small>Saldo por cobrar</small><b>${h.money(c.saldo)}</b></div><div><small>Vencido</small><b>${h.money(c.vencido)}</b></div><div><small>Por vencer</small><b>${h.money(c.por_vencer)}</b></div><div><small>% vencido</small><b>${c.pct_vencido} %</b></div></div>
    ${tabla(['Tramo','Saldo'],Object.entries(c.tramos).map(([k,v])=>`<tr><td>${TRAMOS[k]||k}</td><td>${h.money(v)}</td></tr>`))}
    ${tabla(['Factura','Cliente','Emisión','Vence','Total','Saldo','Estado'],s.cxc.facturas.map(fila))||'<p class="alm-nota">Todavía no hay facturas emitidas.</p>'}</section>`;
}

function formAbono(h){
  return `<details class="alm-reprog"><summary>Simular un abono en el extracto bancario</summary><div class="alm-conf">
    <label class="field"><span>Importe (S/)</span><input type="number" min="0.01" step="0.01" data-fin-ab-importe/></label>
    <label class="field"><span>Titular que paga</span><input type="text" maxlength="80" data-fin-ab-titular placeholder="Ej. La Alameda"/></label>
    <label class="field"><span>RUC del titular (vacío = abono sin identificar)</span><input type="text" maxlength="11" data-fin-ab-ruc/></label>
    <label class="field"><span>Glosa</span><input type="text" maxlength="120" data-fin-ab-glosa placeholder="Ej. Pago F001-00000001"/></label></div>
    <div class="alm-acciones">${h.button('Registrar abono',`data-fin="registrar_abono"`,'secondary')}</div>
    <small class="alm-nota">El extracto es sintético (supuesto G6): aquí se simula lo que el banco informaría.</small></details>`;
}

function vistaPorCobrar(s,h){
  return `${alertas(s,h,a=>/ENTREGA|FACTURACION|FACTURA_VENCIDA/.test(a.tipo))}${porFacturar(s,h)}${cartera(s,h)}${formAbono(h)}`;
}

function movimientos(s,h,tipo){
  const m=s.banco.movimientos.filter(x=>x.tipo===tipo);
  if(!m.length)return `<p class="alm-nota">Sin movimientos de este tipo.</p>`;
  return tabla(['Referencia','Fecha','Titular','RUC','Glosa','Importe','Estado / acción'],m.map(x=>{
    let acc=est(h,x.estado);
    if(x.estado==='PENDIENTE'&&tipo==='ABONO'){
      const p=x.propuesta||{};
      acc+=p.identificado&&!p.excede?`<br/><small>${h.esc(p.motivo)}</small><br/>${h.button(`Aplicar a ${p.numero}`,`data-fin="aplicar_cobro" data-mov="${h.esc(x.id)}" data-fac="${h.esc(p.id_factura)}"`,'primary')}`
        :`<br/><small>${h.esc(p.motivo||'')}${p.excede?` Excede el saldo en ${h.money(p.excede)}.`:''} <b>No se aplica sin identificar.</b></small>`;
    }
    return `<tr><td>${h.esc(x.referencia)}</td><td>${h.day(x.fecha)}</td><td>${h.esc(x.contraparte)}</td><td>${h.esc(x.ruc||'—')}</td><td>${h.esc(x.glosa||'')}</td><td>${h.money(x.importe)}</td><td>${acc}</td></tr>`;}));
}

function vistaBanco(s,h){
  const c=s.banco.conciliacion,f=(r)=>`<tr><td>${r[0]}</td><td>${h.money(r[1].extracto)}</td><td>${h.money(r[1].erp)}</td><td>${r[1].diferencia===0?h.badge('Sin diferencia','success'):h.badge(h.money(r[1].diferencia),'error')}</td></tr>`;
  return `${alertas(s,h,a=>/ABONO|COBRO_MAYOR|CARGO|CONCILIACION/.test(a.tipo))}
    <section class="card alm-bloque"><h2>Conciliación <small>extracto bancario ↔ ERP</small> ${c.conciliado?h.badge('Conciliado','success'):h.badge('Con diferencias','error')}</h2>
      ${tabla(['Concepto','Extracto','ERP','Diferencia'],[f(['Abonos (cobros)',c.abonos]),f(['Cargos (pagos a proveedores)',c.cargos])])}
      ${c.puente.length?`<h3>Puente de diferencias</h3>${tabla(['Referencia','Tipo','Importe','Motivo'],c.puente.map(p=>`<tr><td>${h.esc(p.referencia)}</td><td>${h.esc(p.tipo)}</td><td>${h.money(p.importe)}</td><td>${h.esc(p.motivo)}</td></tr>`))}`:''}</section>
    <section class="card alm-bloque"><h2>Abonos <small>entradas del banco</small></h2>${movimientos(s,h,'ABONO')}</section>
    <section class="card alm-bloque"><h2>Cargos <small>salidas del banco</small></h2>${movimientos(s,h,'CARGO')}</section>
    <section class="card alm-bloque"><h2>Cobros aplicados</h2>${tabla(['Cobro','Factura','Importe','Fecha','Aplicó'],s.banco.cobros.map(c=>{const fa=s.cxc.facturas.find(x=>x.id===c.id_factura);return `<tr><td>${h.esc(c.numero)}</td><td>${h.esc(fa?.numero||'')}</td><td>${h.money(c.importe)}</td><td>${h.day(c.fecha)}</td><td>${h.esc(c.aplicado_por)}</td></tr>`;}))||'<p class="alm-nota">Aún no hay cobros aplicados.</p>'}</section>`;
}

function cotejoHtml(f,h){
  const c=f.cotejo;if(!c?.filas)return '';
  return tabla(['Concepto','Ordenada (OC)','Recibida (RC)','Facturada (FP)','Precio OC','Precio FP','Resultado'],c.filas.map(r=>`<tr><td>${h.esc(r.concepto)}</td><td>${r.ordenada}</td><td>${r.recibida}</td><td>${r.facturada}</td><td>${r.precio_oc==null?'—':h.money(r.precio_oc)}</td><td>${r.precio_factura==null?'—':h.money(r.precio_factura)}</td><td>${r.tipos.length?h.badge(r.tipos.join(' / ').replaceAll('_',' '),'error')+(r.dif_importe?` <small>${r.dif_cantidad} u. = ${h.money(r.dif_importe)}</small>`:''):h.badge('Coincide','success')}</td></tr>`));
}

function formOc(s,h){
  const prov=s.cxp.proveedores.map(p=>`<option value="${h.esc(p.id_proveedor)}">${h.esc(p.id_proveedor)} · ${h.esc(p.razon_social)}</option>`).join('');
  return `<details class="alm-reprog"><summary>Nueva orden de compra (una línea)</summary><div class="alm-conf">
    <label class="field"><span>Proveedor</span><select data-fin-oc-prov>${prov}</select></label>
    <label class="field"><span>Concepto</span><input type="text" maxlength="80" data-fin-oc-concepto value="Envases Tetra Brik 1 L"/></label>
    <label class="field"><span>Cantidad</span><input type="number" min="1" step="1" data-fin-oc-cant value="100"/></label>
    <label class="field"><span>Precio unitario (S/, sin IGV)</span><input type="number" min="0.01" step="0.01" data-fin-oc-precio value="28"/></label></div>
    <div class="alm-acciones">${h.button('Emitir orden de compra',`data-fin="crear_oc"`,'secondary')}</div></details>`;
}

function ordenes(s,h){
  if(!s.cxp.ordenes.length)return '<p class="alm-nota">No hay órdenes de compra. Usa «Cargar el caso guiado de la sesión 13» o crea una.</p>';
  return s.cxp.ordenes.map(o=>{
    const id=h.esc(o.id),f=s.cxp.facturas.filter(x=>x.id_oc===o.id);
    return `<article class="alm-faltante"><div class="alm-fila"><b>${h.esc(o.numero)}</b> · ${h.esc(o.proveedor)} · ${h.money(o.total)} ${est(h,o.estado==='EMITIDA'?'EMITIDA_OC':o.estado)}</div>
      ${tabla(['Concepto','Ordenada','Recibida','Precio'],o.lineas.map(l=>`<tr><td>${h.esc(l.concepto)}</td><td>${l.cantidad}</td><td>${l.recibida}</td><td>${h.money(l.precio_unitario)}</td></tr>`))}
      <details class="alm-reprog"><summary>Registrar recepción de mercadería (Almacén)</summary><div class="alm-conf">${o.lineas.map((l,i)=>`<label class="field"><span>${h.esc(l.concepto)} · cantidad recibida ahora</span><input type="number" min="0" step="1" data-fin-rc="${id}" data-i="${i}" data-concepto="${h.esc(l.concepto)}"/></label>`).join('')}</div>
        <div class="alm-acciones">${h.button('Registrar recepción',`data-fin="registrar_recepcion" data-oc="${id}"`,'secondary')}</div></details>
      <details class="alm-reprog"><summary>Registrar factura del proveedor</summary><div class="alm-conf"><label class="field"><span>N.º de factura del proveedor</span><input type="text" maxlength="30" data-fin-fp-num="${id}" placeholder="Ej. FP-014"/></label>
        ${o.lineas.map((l,i)=>`<label class="field"><span>${h.esc(l.concepto)} · cantidad facturada</span><input type="number" min="0" step="1" data-fin-fp="${id}" data-concepto="${h.esc(l.concepto)}" data-precio="${l.precio_unitario}" value="${l.cantidad}"/></label>`).join('')}</div>
        <div class="alm-acciones">${h.button('Registrar y cotejar',`data-fin="registrar_factura_proveedor" data-oc="${id}"`,'secondary')}</div></details>
      ${f.length?'':''}</article>`;}).join('');
}

function facturasProveedor(s,h){
  if(!s.cxp.facturas.length)return '';
  return `<section class="card alm-bloque"><h2>Facturas de proveedores <small>cotejo de tres vías: OC · recepción · factura</small></h2>${s.cxp.facturas.map(f=>{
    const id=h.esc(f.id);let acc='';
    if(f.estado==='EN_REVISION')acc=`<div class="notice error"><b>Fuera de la propuesta de pagos.</b> Importe en discusión: ${h.money(f.cotejo?.importe_en_discusion||0)}. Almacén confirma lo recibido, o Compras pide al proveedor una factura corregida.</div>
      <div class="alm-acciones">${h.button('Volver a cotejar (tras nueva recepción)',`data-fin="recotejar" data-fac="${id}"`,'secondary')}</div>
      <div class="alm-conf"><label class="field"><span>Motivo para pedir corrección al proveedor</span><input type="text" maxlength="200" data-fin-corr="${id}" placeholder="Ej. se facturaron 10 cajas no recibidas"/></label></div>
      <div class="alm-acciones">${h.button('Solicitar factura corregida (rechaza esta)',`data-fin="solicitar_correccion" data-fac="${id}"`,'secondary')}</div>`;
    else if(f.estado==='APROBADA')acc=`<div class="alm-acciones">${h.button(`Autorizar pago de ${h.money(f.saldo)} (Tesorería)`,`data-fin="autorizar_pago" data-fac="${id}"`,'primary')}</div>`;
    return `<article class="alm-faltante"><div class="alm-fila"><b>${h.esc(f.numero)}</b> · ${h.esc(f.proveedor)} · OC ${h.esc(f.oc||'')} · ${h.money(f.total)} · vence ${h.day(f.fecha_vencimiento)} ${est(h,f.estado)}${f.vencida?' '+h.badge(`Vencida ${f.dias_vencida} d`,'error'):''}</div>${f.motivo?`<p class="alm-nota">${h.esc(f.motivo)}</p>`:''}${cotejoHtml(f,h)}${acc}</article>`;}).join('')}</section>`;
}

function vistaPorPagar(s,h){
  const x=s.cxp;
  return `${alertas(s,h,a=>/PROVEEDOR|PAGO_VENCIDO/.test(a.tipo))}
    <section class="card alm-bloque"><h2>Órdenes de compra y recepciones <small>Compras → Almacén</small></h2>
      <div class="alm-acciones">${h.button('Cargar el caso guiado de la sesión 13 (100 pedidas · 90 recibidas · 100 facturadas)',`data-fin="caso_cxp"`,'secondary')}</div>
      ${ordenes(s,h)}${formOc(s,h)}</section>
    ${facturasProveedor(s,h)}
    <section class="card alm-bloque"><h2>Propuesta de pagos <small>solo facturas aprobadas</small></h2>
      <div class="alm-resumen"><div><small>Total por pagar</small><b>${h.money(x.total_por_pagar)}</b></div><div><small>Propuesta de pago</small><b>${h.money(x.total_propuesta)}</b></div><div><small>En revisión (no se paga)</small><b>${x.en_revision.length}</b></div></div>
      ${tabla(['Factura','Proveedor','Vence','Saldo'],x.propuesta_pagos.map(f=>`<tr><td>${h.esc(f.numero)}</td><td>${h.esc(f.proveedor)}</td><td>${h.day(f.fecha_vencimiento)}</td><td>${h.money(f.saldo)}</td></tr>`))||'<p class="alm-nota">Ninguna factura está aprobada para pago.</p>'}
      <small class="alm-nota">Quien registra o coteja la factura no autoriza el pago: lo autoriza Tesorería, con cargo en el banco y evidencia.</small></section>`;
}

function vistaBitacora(s,h){
  return `<section class="card alm-bloque"><h2>Bitácora de Finanzas <small>solo altas: no se edita ni se borra</small></h2>${tabla(['Fecha sim.','Evento','Referencia','Origen → destino','Resultado','Actor'],s.eventos.map(e=>`<tr><td>${h.day(e.fecha_sim)}</td><td>${h.esc(e.tipo)}</td><td>${h.esc(e.referencia||'')}</td><td>${h.esc(e.origen)} → ${h.esc(e.destino)}</td><td>${h.esc(e.resultado||'')}${e.detalle?.asiento_conceptual?`<br/><small>Asiento conceptual: debe ${h.esc(e.detalle.asiento_conceptual.debe)} / haber ${h.esc(e.detalle.asiento_conceptual.haber)}</small>`:''}</td><td>${h.esc(e.actor)}</td></tr>`))||'<p class="alm-nota">Sin eventos todavía.</p>'}</section>`;
}

export function vistaFinanzas(s,h,ui={}){
  const tab=ui.tab||'cxc';
  const cuerpo=tab==='cxp'?vistaPorPagar(s,h):tab==='banco'?vistaBanco(s,h):tab==='bitacora'?vistaBitacora(s,h):vistaPorCobrar(s,h);
  return barra(s,h,{...ui,tab})+cuerpo;
}
