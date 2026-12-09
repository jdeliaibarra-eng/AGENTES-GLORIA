const $ = (sel,root=document) => root.querySelector(sel);
const $$ = (sel,root=document) => [...root.querySelectorAll(sel)];
import {sinPedidoAlmacen,vistaAlmacen,faltanteJefatura,faltanteCliente} from './almacen-ui.js?v=almacen';
import {sinPedidoTransporte,vistaTransporte,ubicacionViaje} from './transporte-ui.js?v=gps2';
import {vistaFinanzas,sinDatosFinanzas} from './finanzas-ui.js?v=fin1';
const ESCENARIO=new URLSearchParams(location.search).get('escenario');

const ES_CASO_PC3=ESCENARIO==='pc3';
const PENDIENTE_MENSAJE_PC3='gloria_demo_pc3_mensaje_pendiente';
function solicitaCasoPC3(texto=''){
  const m=String(texto).toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g,'');
  return /\b(?:caso\s+pc\s*3|escenario\s+pc\s*3|caso\s+del\s+informe)\b/.test(m)
    && /\b(?:quiero|prepara|preparar|iniciar|inicia|simular|mostrar|probar|trabajar|activar)\b/.test(m);
}
const DEMO_SESION_KEY=ES_CASO_PC3?'gloria_demo_session_pc3_informe':'gloria_demo_session_v1';
function nuevaSesionId(){
  const id=crypto.randomUUID();
  sessionStorage.setItem(DEMO_SESION_KEY,id);
  return id;
}
const sesionActual=sessionStorage.getItem(DEMO_SESION_KEY)||nuevaSesionId();
// Vista del CLIENTE (solo el chat y lo suyo) o del PERSONAL de Gloria (jefatura, finanzas). Es un simulador: no hay inicio de sesión.
const ROL_KEY='gloria_rol_v1';
const rolInicial=(()=>{try{const r=new URLSearchParams(location.search).get('vista')||sessionStorage.getItem(ROL_KEY);return r==='personal'?'personal':'cliente';}catch{return 'cliente';}})();
const app={finTab:'creditos',finFecha:'',fin:null,sesionId:sesionActual,view:rolInicial==='personal'?'clientes':'chat',rol:rolInicial,clienteId:'CLI-LA-001',cotizacionId:null,conversacionId:null,mensajes:[],datos:null,staff:{finanzas:[],jefatura:[]},ultimoMotor:null,ultimoProveedor:null,diagnosticoGroq:null,busy:false,almacen:null,almacenError:null};
const esc=x=>String(x??'').replace(/[&<>"']/g,m=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[m]));
const money=x=>new Intl.NumberFormat('es-PE',{style:'currency',currency:'PEN'}).format(Number(x||0));
const day=x=>!x?'—':new Date(String(x).slice(0,10)+'T12:00:00Z').toLocaleDateString('es-PE',{day:'2-digit',month:'2-digit',year:'numeric',timeZone:'UTC'});
const badge=(v,style='neutral')=>`<span class="badge ${style}">${esc(v)}</span>`;
const head=(icon,title,subtitle)=>`<div class="page-heading"><div class="heading-icon">${icon}</div><div><h1>${esc(title)}</h1><p>${esc(subtitle)}</p></div></div>`;
const button=(txt,attr='',variant='secondary')=>`<button type="button" class="btn ${variant}" ${attr}>${esc(txt)}</button>`;
const nombreCliente=()=>app.datos?.cliente?.cliente?.razon_social||'Seleccionar cliente';
const quote=()=>app.datos?.cotizacion;
// El resumen SOLO aparece al cerrar la negociación; una cotización borrador permanece en el chat.
function mostrarResumenFinal(q){
  if(!q)return false;
  if(q.estado==='CONFIRMADA')return true;
  const pendiente=(q.aprobaciones||[]).some(x=>['PENDIENTE_JEFATURA','OFERTADO'].includes(x.estado));
  const creditoOk=q.forma_pago!=='CREDITO'||(Number(q.linea_credito)-Number(q.deuda_vigente)>=Number(q.total));
  return !!q.direccion_confirmada && q.ventana_confirmada!==false && !!q.entrega_aceptada && !!q.entregas?.length &&
    !!q.forma_pago && q.forma_pago!=='SIN_DEFINIR' && !pendiente && creditoOk;
}
const dato=(str)=>esc(str);
let toastTimer;
// Los mensajes del servidor pueden citar códigos internos (PRD-002): se muestran con el nombre de la leche.
const sinCodigos=m=>String(m??'').replace(/PRD-\d{3}/g,id=>app.datos?.productos?.find(p=>p.id_producto===id)?.nombre||id);
function toast(mensaje,esError=false){const t=$('#toast');t.textContent=sinCodigos(mensaje);t.className='toast'+(esError?' error':'');t.hidden=false;clearTimeout(toastTimer);toastTimer=setTimeout(()=>{t.hidden=true},6000);}
// Las lecturas (GET) se reintentan una vez ante un corte transitorio; las escrituras (POST) NO,
// para no duplicar mensajes, cotizaciones ni pedidos. Todas tienen un tiempo máximo de espera.
const pausaMs=ms=>new Promise(r=>setTimeout(r,ms));
async function api(url,{method='GET',body}={}){
  const headers={'Content-Type':'application/json','X-Demo-Session':app.sesionId,'X-Demo-Scenario':ES_CASO_PC3?'pc3':'normal'};
  const intentos=method==='GET'?2:1;
  for(let i=1;i<=intentos;i++){
    const ctl=new AbortController();const reloj=setTimeout(()=>ctl.abort(),25000);
    let error=null,reintentable=false;
    try{
      const r=await fetch(url,{method,headers,body:body?JSON.stringify(body):undefined,cache:'no-store',signal:ctl.signal});
      let data=null;try{data=await r.json()}catch{}
      if(data&&r.ok&&data.ok)return data;
      reintentable=!data?[502,503,504].includes(r.status):data.reintentable===true;
      error=new Error(data?(data.error||`Error HTTP ${r.status}`):`El servidor no respondió bien (HTTP ${r.status}). Vuelve a intentarlo en unos segundos.`);
    }catch(err){
      reintentable=true;
      error=new Error(err?.name==='AbortError'?'El servidor tardó demasiado en responder. Vuelve a intentarlo.':'No hay conexión con el servidor. Revisa tu internet y vuelve a intentarlo.');
    }finally{clearTimeout(reloj);}
    if(i<intentos&&reintentable){await pausaMs(1200);continue;}
    throw error;
  }
}
// ---- Agente de Almacén (WMS): trabaja sobre el pedido que confirma el Agente Comercial ----
const pedidoActual=()=>app.datos?.cliente?.pedidos?.[0]||null;
const nombresProducto=ps=>Object.fromEntries((ps||[]).map(p=>[p.id_producto,p.nombre]));
const conductorUrl=v=>{const p=pedidoActual();return p?`${location.origin}/conductor.html?s=${encodeURIComponent(app.sesionId)}&p=${encodeURIComponent(p.id_pedido)}&v=${encodeURIComponent(v.id)}${ES_CASO_PC3?'&sc=pc3':''}`:null;};
const hUI={esc,money,day,badge,button,head,conductorUrl};
// Se consulta solo donde se usa (Almacén, bandeja de Jefatura y Pedidos del cliente).
const necesitaAlmacen=()=>!!pedidoActual()&&['almacen','jefatura','pedidos'].includes(app.view);
async function cargarAlmacen(){
  const p=pedidoActual();
  if(!p||!necesitaAlmacen()){app.almacen=null;app.almacenError=null;return;}
  try{app.almacen=await api('/api/almacen?id_pedido='+encodeURIComponent(p.id_pedido));app.almacenError=null;}
  catch(err){app.almacen=null;app.almacenError=err.message;}
}
function almacenView(){
  const t=['📦','Agente de Almacén','Recibir, ubicar, preparar y confirmar.'];
  if(!pedidoActual())return head(...t)+sinPedidoAlmacen(hUI);
  if(app.almacenError)return head(...t)+`<div class="notice error"><strong>No se pudo cargar el almacén.</strong> ${esc(app.almacenError)}<br/><small>Si es la primera vez, comprueba que ejecutaste <code>sql/06_almacen_wms.sql</code> en Supabase.</small></div>`;
  if(!app.almacen?.seguimiento)return head(...t)+'<div class="loader"><div class="spin"></div><p>Cargando el almacén...</p></div>';
  return vistaAlmacen(app.almacen.seguimiento,app.almacen.inventario,hUI,nombresProducto(app.datos.productos));
}
const necesitaTransporte=()=>!!pedidoActual()&&app.view==='transporte';
async function cargarTransporte(){
  const p=pedidoActual();
  if(!p||!necesitaTransporte()){app.transporte=null;app.transporteError=null;return;}
  try{app.transporte=await api('/api/transporte?id_pedido='+encodeURIComponent(p.id_pedido));app.transporteError=null;}
  catch(err){app.transporte=null;app.transporteError=err.message;}
}
// Mientras un viaje en ruta transmite GPS, solo se refresca la caja de ubicación (no se redibuja el formulario que alguien esté llenando).
setInterval(async()=>{
  if(document.hidden||!necesitaTransporte())return;
  const cajas=[...document.querySelectorAll('[data-gps-box]')];if(!cajas.length)return;
  try{
    const r=await api('/api/transporte?id_pedido='+encodeURIComponent(pedidoActual().id_pedido));
    app.transporte=r;
    for(const c of cajas){const v=r.seguimiento?.viajes?.find(x=>x.id===c.dataset.gpsBox);if(v&&v.estado==='EN_RUTA')c.innerHTML=ubicacionViaje(v,hUI);}
  }catch{/* se reintenta en el próximo ciclo */}
},15000);
function transporteView(){
  const t=['🚚','Agente de Transporte','Planificar, despachar, seguir el viaje y entregar.'];
  if(!pedidoActual())return head(...t)+sinPedidoTransporte();
  if(app.transporteError)return head(...t)+`<div class="notice error"><strong>No se pudo cargar transporte.</strong> ${esc(app.transporteError)}<br/><small>Si es la primera vez, comprueba que ejecutaste <code>sql/07_transporte_tms.sql</code> en Supabase.</small></div>`;
  if(!app.transporte?.seguimiento)return head(...t)+'<div class="loader"><div class="spin"></div><p>Cargando transporte...</p></div>';
  return vistaTransporte(app.transporte.seguimiento,hUI,nombresProducto(app.datos.productos));
}
const MENSAJES_TMS={
  recibir_carga:r=>r.ya_existia?'La carga ya estaba recibida.':`${r.viajes.length} viaje(s) por planificar.`,
  confirmar_plan:r=>`Viaje ${r.viaje.numero} planificado en ${r.viaje.id_vehiculo}.`,
  confirmar_despacho:r=>`Viaje ${r.viaje.numero} salió del almacén: stock actualizado.`,
  registrar_llegada:r=>r.retraso?'Llegada registrada fuera de la ventana: se emitió una alerta.':'Llegada registrada dentro de la ventana.',
  registrar_lectura:r=>r.fuera_de_rango?'Temperatura fuera de rango: se alertó a Calidad.':'Lectura de temperatura dentro del rango.',
  solicitar_reprogramacion:()=>'Solicitud registrada: Jefatura Comercial debe decidir.',
  decidir_reprogramacion:r=>r.reprogramacion.estado==='APLICADA'?'Reprogramación aplicada: el viaje se vuelve a planificar.':r.reprogramacion.estado==='APROBADA_JEFATURA'?'Aprobada; falta la aceptación del cliente.':'Reprogramación rechazada: se mantiene la fecha.',
  responder_reprogramacion:r=>r.reprogramacion.estado==='APLICADA'?'El cliente aceptó: el viaje se vuelve a planificar.':'El cliente no aceptó: se mantiene la fecha.',
  registrar_incidente:r=>r.sin_estimacion?'Incidente registrado: la demora no se puede estimar, no hay hora de llegada prevista. El jefe de transporte debe decidir y registrar la estimación cuando se tenga.':`Incidente registrado: llegada prevista ${r.eta_prevista}${r.fuera_de_ventana?' (fuera de la ventana)':''}. El jefe de transporte debe decidir.`,
  estimar_incidente:r=>`Estimación registrada: llegada prevista ${r.eta_prevista}${r.fuera_de_ventana?' (fuera de la ventana: informar al cliente)':''}.`,
  registrar_ubicacion:()=>'Ubicación reportada.',
  resolver_incidente:r=>`Incidente resuelto: nueva llegada prevista ${r.eta_nueva}${r.fuera_de_ventana?'. Fuera de la ventana: informar al cliente.':'.'}`,
  registrar_entrega_fallida:()=>'Entrega fallida registrada: las cajas deben volver al almacén y Jefatura Comercial decide con el cliente.',
  registrar_retorno:r=>`Retorno registrado: ${r.lotes.length} lote(s) nuevo(s) entran a inspección de Calidad.${r.pendiente?` Faltan ${r.pendiente} cajas por retornar.`:''}`,
  dividir_viaje:r=>`Viaje dividido en ${r.viajes.length}: planifica cada parte con su vehículo.`,
  reintentar_envio_erp:r=>r.recibido?'El ERP recibió la entrega: el pedido avanzó y no se duplicó nada.':`El ERP sigue sin confirmar (intento ${r.intentos}).`,
  conciliar_manual:()=>'Conciliación manual registrada con su evidencia.',
  simular_erp:r=>r.disponible?'Simulación: el ERP vuelve a estar disponible.':'Simulación: el ERP NO está disponible.',
  confirmar_entrega:r=>r.completa?'Entrega completa: constancia registrada.':'Entrega con diferencia: constancia registrada y alerta a Comercial.'
};
async function accionTransporte(el){
  const p=pedidoActual();if(!p)return toast('Primero confirma un pedido.',true);
  const clave=el.dataset.tms,v=el.dataset.viaje,$v=s=>$(s)?.value||'';
  const mapa={
    recibir_carga:{},
    confirmar_plan:{id_orden:v,id_vehiculo:$v(`[data-tms-veh="${v}"]`)},
    confirmar_despacho:{id_orden:v},
    registrar_llegada:{id_orden:v,hora:$v(`[data-tms-hora="${v}"]`)},
    registrar_lectura:{id_orden:v,temperatura:$v(`[data-tms-temp="${v}"]`),hora:$v(`[data-tms-horalec="${v}"]`)},
    solicitar_reprogramacion:{id_orden:v,nueva_fecha:$v(`[data-tms-nueva="${v}"]`),motivo:$v(`[data-tms-motivo="${v}"]`),origen:$v(`[data-tms-origen="${v}"]`)},
    decidir_aprobar:{id_reprogramacion:el.dataset.rep,decision:'APROBAR',comentario:$v(`[data-tms-coment="${el.dataset.rep}"]`)},
    decidir_rechazar:{id_reprogramacion:el.dataset.rep,decision:'RECHAZAR',comentario:$v(`[data-tms-coment="${el.dataset.rep}"]`)},
    cliente_acepta:{id_reprogramacion:el.dataset.rep,aceptar:true},
    cliente_rechaza:{id_reprogramacion:el.dataset.rep,aceptar:false},
    registrar_ubicacion:{id_orden:v,referencia:$v(`[data-tms-ubic="${v}"]`),hora:$v(`[data-tms-horaubic="${v}"]`)},
    estimar_incidente:{id_incidente:el.dataset.inc,demora_min:$v(`[data-tms-estim="${el.dataset.inc}"]`)===''?NaN:Number($v(`[data-tms-estim="${el.dataset.inc}"]`))},
    registrar_incidente:{id_orden:v,tipo:$v(`[data-tms-tipo="${v}"]`),descripcion:$v(`[data-tms-desc="${v}"]`),ubicacion:$v(`[data-tms-ubicinc="${v}"]`),sin_estimacion:$(`[data-tms-sinest="${v}"]`)?.checked===true,demora_min:$v(`[data-tms-demora="${v}"]`)===''?NaN:Number($v(`[data-tms-demora="${v}"]`)),inoperable:$(`[data-tms-inop="${v}"]`)?.checked===true,hora:$v(`[data-tms-horainc="${v}"]`)},
    incidente_continuar:{id_incidente:el.dataset.inc,opcion:'CONTINUAR',comentario:$v(`[data-tms-comentinc="${el.dataset.inc}"]`)},
    incidente_reemplazar:{id_incidente:el.dataset.inc,opcion:'REEMPLAZAR_VEHICULO',id_vehiculo:$v(`[data-tms-reemp="${el.dataset.inc}"]`),comentario:$v(`[data-tms-comentinc="${el.dataset.inc}"]`)},
    registrar_entrega_fallida:{id_orden:v,motivo:$v(`[data-tms-motivofalla="${v}"]`),observacion:$v(`[data-tms-obsfalla="${v}"]`),hora:$v(`[data-tms-horafalla="${v}"]`)},
    registrar_retorno:{id_orden:v,condicion:$v(`[data-tms-cond="${v}"]`),observacion:$v(`[data-tms-obsret="${v}"]`),hora:$v(`[data-tms-horaret="${v}"]`),
      lineas:$$('[data-tms-ret]').filter(i=>i.dataset.tmsRet===v).map(i=>({id_producto:i.dataset.prod,cajas:i.value===''?NaN:Number(i.value)}))},
    dividir_viaje:{id_orden:v},
    reintentar_envio_erp:{id_acuse:el.dataset.acuse},
    conciliar_manual:{id_acuse:el.dataset.acuse,evidencia:$v(`[data-tms-evid="${el.dataset.acuse}"]`)},
    erp_no_disponible:{disponible:false},
    erp_disponible:{disponible:true},
    confirmar_entrega:{id_orden:v,receptor:$v(`[data-tms-receptor="${v}"]`),hora:$v(`[data-tms-horaent="${v}"]`),observacion:$v(`[data-tms-obs="${v}"]`),
      lineas:$$('[data-tms-rec]').filter(i=>i.dataset.tmsRec===v).map(i=>({id_producto:i.dataset.prod,cajas:i.value===''?NaN:Number(i.value)}))}
  };
  if(!Object.hasOwn(mapa,clave))return;
  const accion={decidir_aprobar:'decidir_reprogramacion',decidir_rechazar:'decidir_reprogramacion',cliente_acepta:'responder_reprogramacion',cliente_rechaza:'responder_reprogramacion',incidente_continuar:'resolver_incidente',incidente_reemplazar:'resolver_incidente',erp_no_disponible:'simular_erp',erp_disponible:'simular_erp'}[clave]||clave;
  const d=await api('/api/transporte',{method:'POST',body:{accion,id_pedido:p.id_pedido,...mapa[clave]}});
  app.transporte={seguimiento:d.seguimiento};app.transporteError=null;
  toast(MENSAJES_TMS[accion](d.resultado));
  await cargar({silencioso:true});
}
const MENSAJES_ALM={
  generar_orden:r=>r.ya_existia?'La orden ya estaba registrada.':`Orden ${r.orden.numero} enviada al WMS.`,
  recibir_produccion:r=>r.ya_procesado?'Esa recepción ya estaba registrada.':`Producción recibida en el lote ${r.lote}; queda en inspección.${r.diferencia?` Diferencia de ${r.diferencia} cajas: se escaló a Control de existencias.`:''}`,
  decidir_calidad:r=>r.calidad==='LIBERADO'?`Calidad liberó el lote ${r.lote}.`:`Calidad bloqueó el lote ${r.lote}.`,
  ubicar:r=>r.ya_procesado?'El lote ya estaba en esa ubicación.':`Lote ${r.id_lote} ubicado en ${r.id_ubicacion}.`,
  confirmar_preparacion:r=>r.faltante?'Preparación confirmada con faltante: se escaló a Jefatura Comercial.':`Preparación completa. Carga ${r.carga.numero} autorizada para Transporte.`,
  decidir_faltante:r=>r.faltante.estado==='APROBADO_JEFATURA'?'Opción aprobada; falta la aceptación del cliente.':'Propuesta rechazada: queda en gestión manual.',
  emitir_guia:r=>r.ya_existia?'La guía ya estaba emitida.':`Guía de remisión ${r.guia.numero} emitida: Transporte ya puede despachar.`,
  anular_guia:r=>`Guía ${r.guia.numero} anulada: hay que emitir una nueva antes de la salida.`,
  responder_faltante:r=>r.faltante.estado==='RESUELTO'?(r.carga?`El cliente aceptó. Carga ${r.carga.numero} autorizada.`:'El cliente aceptó la nueva fecha.'):'El cliente no aceptó: queda en gestión manual.'
};
async function accionAlmacen(el){
  const p=pedidoActual();if(!p)return toast('Primero confirma un pedido.',true);
  const k=el.dataset.alm,$v=s=>$(s)?.value||'';
  const falt=el.dataset.falt,lote=el.dataset.lote;
  const mapa={
    generar_orden:['generar_orden',{}],
    recibir_produccion:['recibir_produccion',{id_asignacion:el.dataset.asg,fecha_vencimiento:$v(`[data-alm-vence="${el.dataset.asg}"]`),cajas_recibidas:$v(`[data-alm-recib="${el.dataset.asg}"]`)}],
    calidad_liberar:['decidir_calidad',{id_lote:lote,decision:'LIBERAR'}],
    calidad_bloquear:['decidir_calidad',{id_lote:lote,decision:'BLOQUEAR',comentario:$v('[data-alm-motivo-calidad]')}],
    ubicar:['ubicar',{id_lote:lote,id_ubicacion:$v(`[data-alm-ubic="${lote}"]`)}],
    confirmar_preparacion:['confirmar_preparacion',{id_orden:el.dataset.orden,lineas:$$('[data-alm-prep]').map(i=>{const id=i.dataset.almPrep;return {id_producto:id,lotes:$$('[data-alm-tarea]').filter(t=>t.dataset.prod===id).map(t=>({id_lote:t.dataset.lote,id_ubicacion:t.dataset.ubic,cajas:t.value===''?NaN:Number(t.value)})),motivo:$v(`[data-alm-motivo="${id}"]`)||undefined,detalle:$v(`[data-alm-detalle="${id}"]`)||undefined};})}],
    decidir_aprobar:['decidir_faltante',{id_faltante:falt,decision:'APROBAR',opcion:$v(`[data-alm-opcion="${falt}"]`),nueva_fecha:$v(`[data-alm-fecha="${falt}"]`)||undefined,comentario:$v(`[data-alm-coment="${falt}"]`)}],
    decidir_rechazar:['decidir_faltante',{id_faltante:falt,decision:'RECHAZAR',comentario:$v(`[data-alm-coment="${falt}"]`)}],
    emitir_guia:['emitir_guia',{id_orden:el.dataset.viaje}],
    anular_guia:['anular_guia',{id_guia:el.dataset.guia,motivo:$v(`[data-alm-motivo-guia="${el.dataset.guia}"]`)}],
    cliente_acepta:['responder_faltante',{id_faltante:falt,aceptar:true}],
    cliente_rechaza:['responder_faltante',{id_faltante:falt,aceptar:false}]
  };
  const par=mapa[k];if(!par)return;
  const [accion,extra]=par;
  const d=await api('/api/almacen',{method:'POST',body:{accion,id_pedido:p.id_pedido,...extra}});
  app.almacen={seguimiento:d.seguimiento,inventario:d.inventario};app.almacenError=null;
  toast(MENSAJES_ALM[accion](d.resultado));
  await cargar({silencioso:true});
}
async function cargar({silencioso=false}={}){
  try{
    const qs=new URLSearchParams({cliente_id:app.clienteId});if(app.cotizacionId)qs.set('cotizacion_id',app.cotizacionId);
    const d=await api('/api/bootstrap?'+qs);
    app.datos=d;
    if(!app.conversacionId && d.cliente?.ultima_conversacion){
      app.conversacionId=d.cliente.ultima_conversacion.id_conversacion;
      app.mensajes=d.cliente.ultima_conversacion.mensajes||[];
    }
    if(!app.cotizacionId && d.cotizacion?.id_cotizacion)app.cotizacionId=d.cotizacion.id_cotizacion;
    if(necesitaAlmacen())await cargarAlmacen();
    if(necesitaTransporte())await cargarTransporte();
    if(!d.cliente && d.clientes.length)app.clienteId=d.clientes[0].id_cliente;
    render();
  }catch(err){
    if(silencioso)toast(err.message,true);
    else $('#workspace').innerHTML=head('⚠️','Configuración pendiente','Conecta Supabase y ejecuta el SQL del proyecto nuevo.')+`<div class="notice warn"><strong>${esc(err.message)}</strong><p>Revisa el archivo <code>README.md</code>, configura <code>DATABASE_URL</code> en Vercel y ejecuta <code>01_esquema.sql</code> y <code>02_datos_demo.sql</code> en Supabase.</p></div>`;
  }
}
const VISTAS_CLIENTE=['chat','productos','cotizaciones','pedidos'];
const vistaInicial=()=>app.rol==='personal'?'clientes':'chat';
const permitida=v=>app.rol==='personal'?v!=='chat':VISTAS_CLIENTE.includes(v);
function aplicarRol(){
  document.body.classList.toggle('modo-personal',app.rol==='personal');
  document.body.classList.toggle('modo-cliente',app.rol!=='personal');
  $$('[data-modo]').forEach(b=>b.classList.toggle('selected',b.dataset.modo===app.rol));
}
function setRol(rol){
  app.rol=rol==='personal'?'personal':'cliente';
  try{sessionStorage.setItem(ROL_KEY,app.rol);}catch{}
  elegirVista(vistaInicial());
}
async function elegirVista(view){
  if(!permitida(view))view=vistaInicial();
  app.view=view;render();
  if(['finanzas','jefatura'].includes(view))cargarStaff(view);
  if(view==='finanzas'&&app.finTab!=='creditos'){await cargarFinanzas();render();}
  if(necesitaAlmacen()){await cargarAlmacen();render();}
  if(necesitaTransporte()){await cargarTransporte();render();}
}
function cambiarCliente(id){app.clienteId=id;app.cotizacionId=null;app.conversacionId=null;app.mensajes=[];app.view=vistaInicial();cargar();}
function menu(){
  aplicarRol();
  $$('[data-view]').forEach(b=>b.classList.toggle('active',b.dataset.view===app.view));
  const topActual=['almacen','transporte','finanzas','jefatura'].includes(app.view)?app.view:'chat';
  $$('[data-top]').forEach(b=>b.classList.toggle('selected',b.dataset.top===topActual));
  const corte=ES_CASO_PC3&&app.datos?.escenario_pc3?.fecha_corte;
  // En el caso PC3 la pantalla muestra la fecha SIMULADA (la del caso), no la real, para que todo sea coherente.
  $('#dateBadge').textContent=corte?'Simulación: '+new Intl.DateTimeFormat('es-PE',{timeZone:'UTC',weekday:'short',day:'2-digit',month:'short',year:'numeric'}).format(new Date(corte+'T12:00:00Z')):new Intl.DateTimeFormat('es-PE',{timeZone:'America/Lima',weekday:'short',day:'2-digit',month:'short',year:'numeric'}).format(new Date());
}
// La conversación siempre muestra lo más reciente: se baja al dibujar, al enviar y otra vez cuando el navegador termina de acomodar el contenido.
function bajarChat(){const baja=()=>{const box=document.querySelector('.chat-messages');if(box)box.scrollTop=box.scrollHeight;};baja();requestAnimationFrame(baja);}
function render(){menu();if(!app.datos)return;
  const v=app.view;
  $('#workspace').innerHTML=selectorEscenario()+(v==='chat'?chatView():v==='clientes'?clientesView():v==='productos'?productosView():v==='cotizaciones'?cotizacionesView():v==='pedidos'?pedidosView():v==='stock'?stockView():v==='produccion'?produccionView():v==='almacen'?almacenView():v==='transporte'?transporteView():v==='finanzas'||v==='jefatura'?staffView(v):chatView());
  if(v==='chat')bajarChat();
}
function barCliente(){const c=app.datos.cliente?.cliente;return `<div class="client-bar card"><strong>Cliente:</strong><select id="selectCliente" aria-label="Seleccionar cliente">${app.datos.clientes.map(x=>`<option value="${esc(x.id_cliente)}" ${x.id_cliente===app.clienteId?'selected':''}>${esc(x.razon_social)}</option>`).join('')}</select>${c?`<div class="credit">${Number(c.linea_credito)>0?badge('✓ Crédito aprobado','success'):badge('Sin crédito aprobado','warn')}<small>Línea: ${money(c.linea_credito)} &nbsp; | &nbsp; Plazo: ${c.plazo_credito_dias||0} días</small></div>`:''}</div>`;}
function welcome(){return [{rol:'agente',texto:`¡Hola! Soy el Agente Comercial Gloria 👋\nYa tengo registrada a ${nombreCliente()}.\n¿En qué puedo ayudarte hoy?`,fecha:new Date().toISOString()}];}
function sugerenciasDelMomento(q){
  if(q?.estado==='CONFIRMADA')return [['Nueva cotización','Quiero otra cotización'],['Ver pedido','¿Cómo va mi pedido?']];
  const ultimo=[...app.mensajes].reverse().find(m=>m.rol==='agente'&&m.estado_chat);
  const estado=ultimo?.estado_chat||{};
  const espera=estado.esperando;
  if(espera==='ACLARAR_CAMBIO_PRODUCTOS')return [['Reemplazar productos','Reemplazar productos'],['Conservar los demás','Conservar los demas'],['Cancelar','Cancelar']];
  if(espera==='ACLARAR_FECHA_CANTIDAD')return [['Solo cambiar fecha','Solo fecha'],['Modificar cantidades','Modificar cantidades']];
  if(espera==='PEDIR_FECHA_EXACTA' && estado.fechas_sugeridas?.length){
    return estado.fechas_sugeridas.map(f=>[day(f),f]);
  }
  if(espera==='ELEGIR_FECHA')return [['La próxima semana','La próxima semana'],['Esta semana','Esta semana'],['Lo antes posible','Lo antes posible']];
  if(espera==='ACLARAR_SELECCION_PRODUCTOS')return [['Reemplazar selección','Reemplazar selección'],['Añadir leche','Añadir leche'],['Cancelar','Cancelar']];
  if(espera==='CONFIRMAR_PRODUCTOS_INTERPRETADOS')return [['Sí, es correcto','Sí'],['Corregir','Corregir']];
  if(espera==='ELEGIR_ACCION_MULTIPRODUCTO')return [['Reemplazar cantidades','Quiero modificar'],['Sumar esas cajas','Quiero sumar'],['Cancelar cambio','Cancelar']];
  if(espera==='SELECCIONAR_LECHES')return [['Leche UHT entera','Leche entera'],['Leche evaporada','Leche evaporada'],['Leche fresca','Leche fresca']];
  if(espera==='CANTIDAD_SELECCION'){
    const faltan=(estado.seleccion_productos?.items||[]).filter(x=>x.cantidad===null).length;
    return faltan>1?[['50 de cada una','50 cajas de cada una'],['100 de cada una','100 cajas de cada una']]:[['10 cajas','10 cajas'],['30 cajas','30 cajas'],['50 cajas','50 cajas']];
  }
  if(espera==='MODIFICAR_LINEAS')return [['Ver cotización','¿Cómo va mi cotización?'],['Añadir otra leche','¿Puedo añadir otro producto?']];
  if(espera==='PEDIR_PRODUCTO')return [['Leche UHT entera','Leche entera'],['Leche evaporada','Leche evaporada'],['Leche fresca','Leche fresca']];
  if(espera==='PEDIR_CANTIDAD')return [['10 cajas','10 cajas'],['30 cajas','30 cajas'],['50 cajas','50 cajas'],['Consultar stock','¿Cuánto stock hay?']];
  if(espera==='CONFIRMAR_TIPO_LECHE')return [['Sí, es ese','Sí'],['No, otro producto','No']];
  if(espera==='AGREGAR_PRODUCTO')return [['Leche UHT','Leche UHT'],['Leche evaporada','Leche evaporada'],['Leche fresca','Leche fresca']];
  if(espera==='ELEGIR_CAMBIO_LINEA')return [['Sumar cajas','Sumar esas cajas'],['Cambiar cantidad','Cambiar a esa cantidad']];
  if(espera==='CANTIDAD_ADICIONAL')return [['10 cajas','10 cajas'],['30 cajas','30 cajas'],['50 cajas','50 cajas']];
  if(espera==='ACEPTAR_DESCUENTO')return [['Acepto descuento','Acepto el descuento'],['Consultar Jefatura','¿Qué decidió Jefatura?'],['Seguir negociando','Quiero negociar otro descuento']];
  if(espera==='ESPERAR_JEFATURA')return [['Estado de descuento','¿Ya respondió Jefatura?'],['Revisar cotización','¿Cómo va mi cotización?']];
  if(espera==='ACEPTAR_DIRECCION_NUEVA'||espera==='CONFIRMAR_DIRECCION')return [['Confirmar dirección','Sí'],['Cambiar dirección','Quiero cambiar la dirección']];
  if(espera==='ACEPTAR_ENTREGA')return [['Aceptar entregas','Acepto la entrega'],['Quiero otra fecha','Quiero cambiar la fecha'],['Todo junto','Prefiero todo junto']];
  if(espera==='ELEGIR_PAGO')return [['Pagar a crédito','Con mi crédito aprobado'],['Pago al contado','Pagar al contado'],['Anticipo 40 %','Quiero pagar con anticipo']];
  if(espera==='DESCUENTO_OPCIONAL'||espera==='PEDIR_DESCUENTO')return [['Sin descuento','Sin descuento'],['Solicitar 5 %','Quiero 5% de descuento'],['Solicitar 8 %','Quiero 8% de descuento']];
  if(espera==='CONFIRMAR_PEDIDO'&&mostrarResumenFinal(q))return [['Confirmar pedido','Sí'],['Cambiar algo','Quiero modificar mi cotización']];
  if(espera==='ACLARAR_FECHA')return [['Vencimiento','Fecha de vencimiento'],['Entrega','Fecha de entrega']];
  if(espera==='REDUCIR_CANTIDAD'&&q)return [['Mantener cantidad','Quiero mantener el pedido completo'],['Entrega parcial','Prefiero entrega parcial'],['Revisar Planeamiento','Consultar Planeamiento']];
  if(!q)return [['Ver tipos de leche','¿Qué leches tienes?'],['Consultar stock','¿Qué stock tienes de leche UHT?'],['Cotizar leche fresca','Quiero cotizar leche fresca']];
  if(!q.entregas?.length)return [['Añadir otra leche','¿Puedo añadir otro producto?'],['Modificar cantidades','Quiero modificar'],['¿Qué stock hay?','¿Qué stock tienes del producto?'],['Negociar entrega','Quiero acordar una fecha de entrega']];
  if(!q.entrega_aceptada)return [['Aceptar propuesta','Acepto la entrega'],['Cambiar fechas','Quiero cambiar las fechas']];
  if(q.forma_pago==='SIN_DEFINIR')return [['Con mi crédito','Quiero pagar con el crédito aprobado'],['Pago contado','Quiero pagar al contado']];
  return [['Añadir otra leche','¿Puedo añadir otro producto?'],['Consultar cotización','¿Cómo va mi cotización?'],['Solicitar descuento','Quiero solicitar descuento']];
}
function panelCasoPC3(){
  const e=app.datos?.escenario_pc3;
  if(!e)return '';
  const m=e.mantenimiento?.[0];
  const hoy=fechaLarga(e.fecha_corte),f1=fechaLarga(e.fecha_solicitada),f2=fechaLarga(e.fecha_alternativa);
  return `<details class="card" style="padding:12px 18px;margin:0 0 15px;border-left:4px solid #0c58ca;background:#f3f7ff">
    <summary style="cursor:pointer;font-weight:700">Caso PC3 · Datos del escenario (consulta opcional)</summary>
    <p style="margin:9px 0 5px">Solicitud: 180 cajas UHT, 60 de evaporada 400 g y 120 de fresca. Inventario liberado para el ${esc(f1)}: 340 de las 360 cajas. Las otras 20 son de evaporada y se prevén desde el ${esc(f2)} por OP-EVA-1711; no hay promesa de despacho.</p>
    <p style="margin:6px 0">Parada de cerradora: ${esc(m?.duracion_horas||2)} h el ${esc(hoy)} (día de la simulación). Capacidad: 19,200 → 17,600 cajas; brecha agregada: 400.</p>
    ${!quote()?'<button class="quick-btn" style="margin:8px 0 4px;font-size:15px;padding:11px 18px" data-chat-suggest="Quiero preparar el caso PC3 del informe">▶ Iniciar caso PC3 · 360 cajas</button><br>':''}
    <small>Información académica sintética. Para iniciar el caso pulsa «Iniciar caso PC3» (o escribe «Quiero preparar el caso PC3 del informe») y acepta las entregas con los botones del chat. Stock, Calidad, logística y aceptación se validan por separado.</small>
  </details>`;
}
const MESES=['enero','febrero','marzo','abril','mayo','junio','julio','agosto','septiembre','octubre','noviembre','diciembre'];
function fechaLarga(iso){const p=String(iso||'').slice(0,10).split('-').map(Number);return p.length===3&&p[1]?`${p[2]} de ${MESES[p[1]-1]}`:'';}
function selectorEscenario(){
  const normal=ES_CASO_PC3?'':' selected';
  const pc3=ES_CASO_PC3?' selected':'';
  // Controles de quien presenta la demostración (no forman parte de lo que ve el cliente).
  const acciones=`<span class="scenario-actions"><button class="btn outline sm" type="button" data-nueva-simulacion title="Nueva sesión independiente con los mismos datos originales">↻ Nueva simulación</button></span>`;
  return `<div class="scenario-nav" aria-label="Elegir modo de demostración"><span>Modo de demostración:</span><a class="scenario-link${normal}" href="/" ${!ES_CASO_PC3?'aria-current="page"':''}>Venta normal</a><a class="scenario-link${pc3}" href="/?escenario=pc3" ${ES_CASO_PC3?'aria-current="page"':''}>Caso PC3 · 360 cajas</a>${acciones}</div>`;
}
function chatView(){
  const mensajes=app.mensajes.length?app.mensajes:welcome();
  const q=quote();
  const qactions=sugerenciasDelMomento(q);
  return `${head('🤖','Atención Comercial con IA','Conversa, cotiza, negocia y gestiona pedidos.')}
  ${barCliente()}${panelCasoPC3()}
  <section class="card chat-card" aria-label="Conversación"><div class="chat-messages" id="chatHistory">${mensajes.map(m=>`<div class="chat-row ${m.rol==='cliente'?'client':'agente'}">${m.rol==='cliente'?'':'<div class="avatar">🤖</div>'}<div class="bubble">${esc(m.texto)}<div class="msg-meta">${m.fecha?new Date(m.fecha).toLocaleTimeString('es-PE',{hour:'2-digit',minute:'2-digit',timeZone:'America/Lima'}):''}</div></div></div>`).join('')}</div></section>
  <div class="chat-actions">${qactions.map(([label,mensaje])=>`<button class="quick-btn" data-chat-suggest="${esc(mensaje)}">${esc(label)}</button>`).join('')}</div>
  <form id="chatForm" class="composer"><textarea id="chatMessage" placeholder="Escribe tu mensaje al Agente Comercial Gloria..." aria-label="Mensaje" rows="1" maxlength="1200" required></textarea><button title="Enviar" aria-label="Enviar mensaje" type="submit" ${app.busy?'disabled':''}>➤</button></form>
  <p class="compact-note">${app.ultimoMotor==='groq'?`✓ ${app.ultimoProveedor==='deepseek'?'DeepSeek':'Groq'} respondió · Operaciones validadas por el backend`:app.ultimoMotor==='respaldo_groq'?`⚠ La IA no respondió (${esc(app.diagnosticoGroq||'causa por revisar')}). Modo guiado activo; revisa Vercel → Logs → /api/chat.`:app.ultimoMotor==='reglas_contextuales'?'✓ Consulta resuelta con reglas ERP/CRM verificadas (sin consumir cuota de IA).':app.ultimoMotor==='reglas_sin_groq'?'Modo guiado: falta configurar la clave de IA.':app.datos.con_groq?'IA configurada · Envía un mensaje para verificar la conexión':'Modo guiado: envía un mensaje para verificar la conexión.'}</p>
  ${creditoOferta()?creditoOferta():''}${mostrarResumenFinal(q)?summaryView(q):''}`;
}
function creditoOferta(){const c=app.datos.cliente?.creditos?.find(x=>x.estado==='OFERTADO');if(!c)return '';return `<section class="card panel" style="margin-top:12px"><strong>🏦 Finanzas respondió a tu solicitud</strong><p>Se ha autorizado ofrecer ${money(c.monto_ofrecido)} a ${c.plazo_ofrecido} días; la línea todavía no está activada.</p><div class="chat-actions">${button('Aceptar crédito',`data-responder-credit="${esc(c.id_solicitud)}" data-acepta="true"`,'primary')}${button('Rechazar oferta',`data-responder-credit="${esc(c.id_solicitud)}" data-acepta="false"`,'outline')}</div></section>`;}
function summaryView(q){
  const ap=q.aprobaciones?.find(x=>['PENDIENTE_JEFATURA','OFERTADO'].includes(x.estado));
  const credito=app.datos.cliente?.creditos?.find(x=>x.estado==='OFERTADO');
  const deliveries=q.entregas?.length?q.entregas.map(e=>`${(q.items||[]).find(i=>i.id_producto===e.id_producto)?.producto_nombre||q.producto_nombre}: ${e.cajas} cajas · ${day(e.fecha)}${e.origen==='PRODUCCION'?' (producción pendiente QM)':''}`).join(' / '):'Pendiente de acordar';
  const reservadas=q.estado==='CONFIRMADA'?(q.entregas||[]).filter(e=>e.origen==='STOCK').reduce((n,e)=>n+Number(e.cajas||0),0):0;
  const pendientes=[];if(!q.direccion_confirmada)pendientes.push('confirmar dirección');if(q.ventana_confirmada===false)pendientes.push('indicar horario de recepción');if(q.forma_pago==='SIN_DEFINIR')pendientes.push('definir pago');if(!q.entrega_aceptada)pendientes.push('aceptar entregas');if(ap)pendientes.push('resolver descuento con Jefatura y cliente');
  const listo=!pendientes.length&&q.estado!=='CONFIRMADA';
  return `<section class="card summary"><div class="summary-header"><h2>▤ Resumen final ${q.estado==='CONFIRMADA'?'del pedido':'de la cotización'} · V${q.version}</h2>${badge(q.estado==='CONFIRMADA'?'CONFIRMADA':pendientes.length?'EN NEGOCIACIÓN':'LISTA PARA CONFIRMAR',q.estado==='CONFIRMADA'||!pendientes.length?'success':'warn')}</div>
  <div class="table-wrap"><table class="data-table"><thead><tr><th>Producto</th><th>Cajas</th><th>Unidades</th><th>Precio/caja sin IGV</th><th>Importe con descuento, sin IGV</th></tr></thead><tbody>${(q.items||[]).map(x=>`<tr><td>${esc(x.producto_nombre)}</td><td>${x.cantidad}</td><td>${x.unidades_caja?Number(x.cantidad)*Number(x.unidades_caja):'—'}</td><td>${money(x.precio_unitario)}</td><td>${money(x.subtotal)}</td></tr>`).join('')}</tbody></table></div>
  <div class="summary-body">
    <div class="kv"><span class="key">Cliente</span><span class="value">${esc(q.razon_social)}</span></div>
    <div class="kv"><span class="key">Producto</span><span class="value">${esc((q.items||[]).map(x=>`${x.cantidad} cajas · ${x.producto_nombre}`).join(' / ')||q.producto_nombre)}</span></div>
    <div class="kv"><span class="key">Dirección</span><span class="value">${esc((q.direccion||'')+', '+(q.distrito||''))} ${q.direccion_confirmada?'✓':'(por confirmar)'}</span></div>
    ${q.ventana_confirmada!==undefined?`<div class="kv"><span class="key">Horario de recepción</span><span class="value">${q.ventana_desde&&q.ventana_hasta?`${esc(q.ventana_desde)} a ${esc(q.ventana_hasta)} ✓`:'(por indicar)'}</span></div>`:''}
    <div class="kv"><span class="key">Cantidad</span><span class="value">${q.cantidad} cajas</span></div>
    <div class="kv"><span class="key">${q.estado==='CONFIRMADA'?'Stock reservado para este pedido':'Stock disponible ahora'}</span><span class="value">${q.estado==='CONFIRMADA'?reservadas+' cajas reservadas de lotes liberados':(q.items||[]).map(x=>`${x.producto_nombre}: ${x.disponibilidad?.disponibles??0} cajas`).join(' / ')}</span></div>
    ${q.estado==='CONFIRMADA'?`<div class="kv"><span class="key">Stock libre tras la reserva</span><span class="value">${(q.items||[]).map(x=>`${x.producto_nombre}: ${x.disponibilidad?.disponibles??0}`).join(' / ')} cajas libres para otros pedidos</span></div>`:''}
    <div class="kv"><span class="key">Descuento aplicado</span><span class="value">${q.descuento_pct}% ${ap?'(solicitud pendiente)':''}</span></div>
    <div class="kv"><span class="key">Pago</span><span class="value">${esc(q.forma_pago.replaceAll('_',' '))}</span></div>
    <div class="kv"><span class="key">Entrega</span><span class="value">${esc(deliveries)}</span></div>
    <div class="kv"><span class="key">Subtotal sin IGV</span><span class="value">${money(q.calculo?.subtotal??q.subtotal)}</span></div>
    <div class="kv"><span class="key">IGV (18%)</span><span class="value">${money(q.calculo?.igv??q.igv)}</span></div>
    <div class="kv"><span class="key">Total con IGV</span><span class="value">${money(q.total)}</span></div>
  </div>
  ${!q.direccion_confirmada?`<div class="notice" style="margin:0 20px 14px"><strong>Confirma la dirección de entrega:</strong><div class="chat-actions"><select id="direccionSeleccionada" aria-label="Dirección de entrega">${(app.datos.cliente?.direcciones||[]).map(dir=>`<option value="${esc(dir.id_direccion)}" ${dir.id_direccion===q.id_direccion?'selected':''}>${esc(dir.direccion+', '+dir.distrito)}</option>`).join('')}</select>${button('Confirmar dirección','data-confirmar-direccion','primary')}</div></div>`:''}
  ${q.direccion_confirmada&&q.ventana_confirmada===false?`<div class="notice" style="margin:0 20px 14px"><strong>${q.ventana_habitual_desde?'Confirma el horario de recepción:':'¿En qué horario pueden recibir el pedido ese día?'}</strong>${q.ventana_habitual_desde?` <small>Es el último que indicaron en esta dirección; cámbialo si ese día solo pueden en otro.</small>`:''}<div class="chat-actions"><label>Desde <input type="time" id="ventanaDesde" value="${esc(q.ventana_habitual_desde||'')}" min="06:00" max="20:00" step="900"/></label><label>Hasta <input type="time" id="ventanaHasta" value="${esc(q.ventana_habitual_hasta||'')}" min="06:00" max="20:00" step="900"/></label>${button('Confirmar horario','data-confirmar-ventana','primary')}</div></div>`:''}
  ${ap?.estado==='OFERTADO'?`<div class="notice" style="margin:0 20px 14px">Jefatura ofrece <strong>${ap.ofrecido_pct}%</strong>. ¿Aceptas el porcentaje?<div class="chat-actions">${button('Aceptar descuento',`data-responder-desc="${esc(ap.id_solicitud)}" data-acepta="true"`,'primary')}${button('Rechazar oferta',`data-responder-desc="${esc(ap.id_solicitud)}" data-acepta="false"`,'outline')}</div></div>`:''}
  ${credito?`<div class="notice" style="margin:0 20px 14px">Finanzas ofrece ${money(credito.monto_ofrecido)} a ${credito.plazo_ofrecido} días.${button('Aceptar crédito',`data-responder-credit="${esc(credito.id_solicitud)}" data-acepta="true"`,'primary')} ${button('Rechazar',`data-responder-credit="${esc(credito.id_solicitud)}" data-acepta="false"`,'outline')}</div>`:''}
  ${pendientes.length&&q.estado!=='CONFIRMADA'?`<div class="notice warn" style="margin:0 20px 14px">Antes de confirmar: ${esc(pendientes.join(' · '))}.</div>`:''}
  <div class="summary-footer">
   ${q.estado!=='CONFIRMADA'?`${button('Modificar cotización','data-fast="modificar"','outline')} ${!q.entrega_aceptada&&q.entregas?.length?button('Aceptar entregas','data-aceptar-entrega="true"','secondary'):''} ${button('Confirmar pedido','data-confirmar="true" '+(listo?'':'disabled'),'primary')}`:badge('Pedido registrado','success')}
  </div></section>`;
}
function clientesView(){const c=app.datos.cliente;return `${head('♧','Clientes','Solo empresas mayoristas y distribuidoras.')}
  <div class="toolbar">${button('+ Registrar nuevo cliente','data-fast="nuevo_cliente"','primary')} ${button('Solicitar crédito a Finanzas','data-fast="credito"','secondary')}</div>
  <div class="cards">${app.datos.clientes.map(x=>`<article class="card item-card"><div class="staff-meta"><h3>${esc(x.razon_social)}</h3>${badge(x.segmento,'neutral')}</div><p>RUC demo: ${esc(x.ruc)}<br/>Celular: ${esc(x.celular)}<br/>Correo: ${esc(x.correo)}</p><div class="smallinfo">Crédito: <strong>${money(x.linea_credito)}</strong> · ${x.plazo_credito_dias} días</div><div class="card-actions">${button('Seleccionar cliente',`data-cliente="${esc(x.id_cliente)}"`,'secondary')}</div></article>`).join('')}</div>
  ${c?`<h2 class="section-title">Datos registrados de ${esc(c.cliente.razon_social)}</h2><div class="grid2"><div class="card panel"><h2>Contactos</h2>${c.contactos.map(x=>`<p><strong>${esc(x.nombre)}</strong> · ${esc(x.cargo)}<br/>${esc(x.celular)} · ${esc(x.correo)}</p>`).join('')}</div><div class="card panel"><h2>Direcciones</h2>${c.direcciones.map(x=>`<p><strong>${esc(x.distrito)}</strong> · ${esc(x.direccion)}<br/>${esc(x.referencia)}</p>`).join('')}</div></div>`:''}
  <p class="footnote">Los RUC, correos y teléfonos precargados son datos sintéticos. Un cliente nuevo empieza sin crédito y solicita evaluación opcional.</p>`;}
function productosView(){return `${head('▣','Catálogo de productos','Solo leches Gloria · Imágenes ilustrativas del prototipo.')}<div class="cards">${app.datos.productos.map(p=>`<article class="card item-card"><img class="product-img" src="${esc(p.imagen)}" alt="Ilustración de ${esc(p.nombre)}"/><h3>${esc(p.nombre)}</h3><p>${esc(p.presentacion)} · SKU ${esc(p.sku)}</p><div class="smallinfo">Precio lista sin IGV: <strong>${money(p.precio)} / caja</strong></div><div class="card-actions">${button(quote()&&quote().estado!=='CONFIRMADA'?'Añadir a la cotización':'Cotizar producto',`data-producto-cotizar="${esc(p.id_producto)}"`,'primary')}</div></article>`).join('')}</div>`;}
function cotizacionesView(){const arr=app.datos.cliente?.cotizaciones||[];return `${head('▤','Cotizaciones','Versiones y estados de negociación del cliente seleccionado.')}${barCliente()}<div class="toolbar">${button('+ Nueva cotización','data-fast="cotizar"','primary')}</div>${arr.length?`<div class="table-wrap"><table class="data-table"><thead><tr><th>Creada</th><th>Versión</th><th>Producto</th><th>Cajas</th><th>Descuento</th><th>Total</th><th>Estado</th><th></th></tr></thead><tbody>${arr.map(q=>`<tr><td>${day(q.fecha_emision)}</td><td>V${q.version}</td><td>${esc(q.producto_nombre)}</td><td>${q.cantidad}</td><td>${q.descuento_pct}%</td><td>${money(q.total)}</td><td>${badge(q.estado,q.estado==='CONFIRMADA'?'success':'warn')}</td><td>${button('Continuar',`data-abrir-cotizacion="${esc(q.id_cotizacion)}"`,'secondary')}</td></tr>`).join('')}</tbody></table></div>`:'<div class="card empty">Aún no hay cotizaciones para este cliente.</div>'}`;}
function pedidosView(){const arr=app.datos.cliente?.pedidos||[];return `${head('▧','Pedidos','Solo se crean después de aprobaciones y aceptación del cliente.')}${barCliente()}${arr.length?`<div class="table-wrap"><table class="data-table"><thead><tr><th>Fecha</th><th>Pedido</th><th>Estado</th><th>Total</th><th>Forma de pago</th><th>Entregas</th></tr></thead><tbody>${arr.map(p=>`<tr><td>${day(p.creado_en)}</td><td>${esc(p.id_pedido.slice(0,8).toUpperCase())}</td><td>${badge(p.estado,p.estado==='PROGRAMADO_CONDICIONAL'?'warn':'success')}</td><td>${money(p.total)}</td><td>${esc(p.forma_pago)}</td><td>${p.entregas.map(e=>`${esc(app.datos.productos.find(x=>x.id_producto===e.id_producto)?.nombre||'Leche')}: ${e.cajas} cajas (${day(e.fecha)})`).join(' / ')}</td></tr>`).join('')}</tbody></table></div>`:'<div class="card empty">Aún no hay pedidos confirmados.</div>'}<div class="notice" style="margin-top:14px">Un pedido con producción programada se registra como <b>condicional</b> hasta la liberación de Calidad y la confirmación del almacén.</div>${app.almacen?.seguimiento?faltanteCliente(app.almacen.seguimiento,hUI,nombresProducto(app.datos.productos)):''}`;}
function stockView(){const l=app.datos.lotes||[];return `${head('◫','Stock y lotes','El ERP considera disponibles solo los lotes liberados por Calidad y no reservados.')}
  <div class="table-wrap"><table class="data-table"><thead><tr><th>Lote</th><th>Producto</th><th>Almacén</th><th>Cajas físicas</th><th>Calidad</th><th>Vencimiento</th></tr></thead><tbody>${l.map(x=>`<tr><td>${esc(x.id_lote)}</td><td>${esc(x.producto)}</td><td>${esc(x.almacen)}</td><td>${x.cajas}</td><td>${badge(x.calidad,x.calidad==='LIBERADO'?'success':'warn')}</td><td>${day(x.fecha_vencimiento)}</td></tr>`).join('')}</tbody></table></div><div class="notice" style="margin-top:14px">Ejemplo central: UHT tiene 250 cajas liberadas y otras 40 en inspección que <strong>NO</strong> se cuentan en la disponibilidad comercial. Las reservas de pedidos confirmados también descuentan stock.</div>`;}
function produccionView(){const l=app.datos.planes||[];return `${head('▥','Plan de producción (PP-PI)','El agente consulta esta tabla al detectar un faltante de stock.')}
  <div class="table-wrap"><table class="data-table"><thead><tr><th>Referencia PP-PI</th><th>Producto</th><th>Cajas</th><th>Producción</th><th>Disponible estimado</th><th>Estado</th></tr></thead><tbody>${l.map(x=>`<tr><td>${esc(x.referencia_pp_pi)}</td><td>${esc(x.producto)}</td><td>${x.cajas}</td><td>${day(x.fecha_produccion)}</td><td>${day(x.fecha_disponibilidad)}</td><td>${badge(x.estado,'warn')}</td></tr>`).join('')}</tbody></table></div><div class="notice warn" style="margin-top:14px">Una fecha de producción NO significa que el producto ya está liberado ni que se puede prometer una entrega. El agente ofrece alternativas tentativas y revalida al confirmar.</div>`;}
const necesitaFinanzas=()=>app.view==='finanzas'&&app.finTab!=='creditos';
async function cargarFinanzas(){
  try{app.fin=await api('/api/finanzas'+(app.finFecha?'?fecha='+encodeURIComponent(app.finFecha):''));app.finError=null;}
  catch(err){app.fin=null;app.finError=err.message;}
}
const MENSAJES_FIN={
  facturar:r=>`Factura ${r.factura.numero} emitida por ${money(r.factura.total)}; vence el ${day(r.factura.fecha_vencimiento)}.`,
  autorizar_facturacion_parcial:()=>'Autorización de Jefatura registrada: ya se puede facturar lo entregado.',
  registrar_abono:r=>`Abono ${r.movimiento.referencia} registrado en el extracto: pendiente de aplicar.`,
  registrar_cargo:r=>`Cargo ${r.movimiento.referencia} registrado en el extracto.`,
  aplicar_cobro:r=>`Cobro ${r.cobro.numero} aplicado a ${r.factura.numero}; saldo ${money(r.factura.saldo)}.`,
  crear_oc:r=>`Orden de compra ${r.orden.numero} emitida.`,
  registrar_recepcion:r=>`Recepción ${r.recepcion.numero} registrada.`,
  registrar_factura_proveedor:r=>r.factura.estado==='APROBADA'?`Factura ${r.factura.numero} aprobada por el cotejo: entra en la propuesta de pagos.`:`Factura ${r.factura.numero} en revisión: no pasa el cotejo de tres vías y queda fuera de la propuesta de pagos.`,
  recotejar:r=>r.factura.estado==='APROBADA'?'El cotejo ya coincide: la factura entra en la propuesta de pagos.':'Sigue habiendo diferencias: la factura continúa en revisión.',
  solicitar_correccion:()=>'Factura rechazada: se pidió una factura corregida al proveedor.',
  autorizar_pago:r=>`Pago ${r.pago.numero} autorizado por Tesorería; el cargo del banco queda conciliado.`,
  caso_cxp:r=>`Caso guiado cargado: ${r.factura.numero} quedó ${r.factura.estado==='EN_REVISION'?'en revisión por diferencia de recepción':'aprobada'}.`
};
async function accionFinanzas(el){
  const k=el.dataset.fin,$v=s=>$(s)?.value||'';
  if(k==='refrescar'){app.finFecha=$v('[data-fin-fecha]')||'';await cargarFinanzas();return render();}
  const num=s=>{const v=$v(s);return v===''?NaN:Number(v);};
  const mapa={
    facturar:{id_pedido:el.dataset.pedido},
    autorizar_facturacion_parcial:{id_pedido:el.dataset.pedido,comentario:$v(`[data-fin-coment="${el.dataset.pedido}"]`)},
    registrar_abono:{importe:num('[data-fin-ab-importe]'),contraparte:$v('[data-fin-ab-titular]'),ruc:$v('[data-fin-ab-ruc]')||undefined,glosa:$v('[data-fin-ab-glosa]')},
    aplicar_cobro:{id_movimiento:el.dataset.mov,id_factura:el.dataset.fac},
    crear_oc:{id_proveedor:$v('[data-fin-oc-prov]'),lineas:[{concepto:$v('[data-fin-oc-concepto]'),unidad:'caja',cantidad:num('[data-fin-oc-cant]'),precio_unitario:num('[data-fin-oc-precio]')}]},
    registrar_recepcion:{id_oc:el.dataset.oc,lineas:$$('[data-fin-rc]').filter(i=>i.dataset.finRc===el.dataset.oc&&i.value!=='').map(i=>({concepto:i.dataset.concepto,cantidad:Number(i.value)}))},
    registrar_factura_proveedor:{id_oc:el.dataset.oc,numero:$v(`[data-fin-fp-num="${el.dataset.oc}"]`),lineas:$$('[data-fin-fp]').filter(i=>i.dataset.finFp===el.dataset.oc).map(i=>({concepto:i.dataset.concepto,cantidad:i.value===''?NaN:Number(i.value),precio_unitario:Number(i.dataset.precio)}))},
    recotejar:{id_factura:el.dataset.fac},
    solicitar_correccion:{id_factura:el.dataset.fac,motivo:$v(`[data-fin-corr="${el.dataset.fac}"]`)},
    autorizar_pago:{id_factura:el.dataset.fac},
    caso_cxp:{}
  };
  if(!Object.hasOwn(mapa,k))return;
  const d=await api('/api/finanzas',{method:'POST',body:{accion:k,fecha_corte:app.finFecha||undefined,...mapa[k]}});
  app.fin={seguimiento:d.seguimiento};app.finError=null;
  toast(MENSAJES_FIN[k](d.resultado));render();
}
function finanzasHtml(){
  if(app.finError)return `<div class="notice error"><strong>No se pudo cargar Finanzas.</strong> ${esc(app.finError)}<br/><small>Si es la primera vez, comprueba que ejecutaste <code>sql/09_finanzas.sql</code> en Supabase.</small></div>`;
  if(!app.fin?.seguimiento)return sinDatosFinanzas();
  return vistaFinanzas(app.fin.seguimiento,hUI,{tab:app.finTab,fecha:app.finFecha});
}
function staffView(rol){const fin=rol==='finanzas',arr=app.staff[rol];
  if(fin&&app.finTab!=='creditos')return `${head('▤','Área de Finanzas','Cuentas por cobrar, cuentas por pagar y conciliación.')}${finTabs()}${finanzasHtml()}`;
  return staffViewCreditos(rol,arr);}
const finTabs=()=>`<nav class="top-tabs" style="margin:10px 0 0">${[['creditos','Créditos'],['cxc','Por cobrar'],['cxp','Por pagar'],['banco','Banco'],['bitacora','Bitácora']].map(([k,t])=>`<button type="button" class="top-tab ${app.finTab===k?'selected':''}" data-fin-vista="${k}">${t}</button>`).join('')}</nav>`;
function staffViewCreditos(rol,arr){const fin=rol==='finanzas';return `${head(fin?'▤':'♙',fin?'Área de Finanzas':'Jefatura Comercial',fin?'Evaluación humana de líneas de crédito.':'Descuentos especiales mayores al 5 % y hasta 12 %, sujetos a margen mínimo.')}
  ${fin?finTabs():''}<div class="notice">${fin?'Finanzas puede aprobar una línea, ofrecer un monto menor o rechazarla. El cliente debe aceptar antes de que se active el crédito.':'Jefatura puede aprobar el porcentaje, ofrecer uno menor o rechazarlo; el descuento nunca se aplica sin aceptación del cliente.'}</div>
  <div class="toolbar" style="margin-top:13px">${button('Actualizar solicitudes',`data-actualizar-staff="${rol}"`,'secondary')}</div>
  <h2 class="section-title">Solicitudes recibidas</h2>
  ${!arr.length?'<div class="card empty">No hay solicitudes cargadas o pendientes. Pulsa «Actualizar solicitudes» para revisar.</div>':arr.map(s=>renderSolicitud(s,rol)).join('')}
  ${rol==='jefatura'&&app.almacen?.seguimiento?faltanteJefatura(app.almacen.seguimiento,hUI,nombresProducto(app.datos.productos)):''}`;}
function renderSolicitud(s,rol){const fin=rol==='finanzas';const pending=fin?s.estado==='PENDIENTE_FINANZAS':s.estado==='PENDIENTE_JEFATURA';return `<article class="card staff-card" data-staff-card="${esc(s.id_solicitud)}"><div class="staff-meta"><strong>${esc(s.razon_social)}</strong>${badge(s.estado,pending?'warn':s.estado==='OFERTADO'||s.estado==='ACEPTADA_CLIENTE'?'success':'neutral')}</div>
  <p>${fin?`Solicitó crédito: <strong>${money(s.monto_solicitado)}</strong> · ${s.plazo_solicitado} días. Línea actual: ${money(s.linea_credito)}.`:`Descuento solicitado: <strong>${s.solicitado_pct}%</strong> · ${esc(s.producto_nombre)} · ${s.cantidad} cajas. Margen mínimo: ${s.margen_minimo}%.`}</p>
  ${pending?`<div class="staff-actions">${fin?`<label class="field">Monto a ofrecer<input data-value="monto" type="number" step="0.01" min="1" value="${s.monto_solicitado}"/></label><label class="field">Plazo días<input data-value="plazo" type="number" min="1" max="120" value="${s.plazo_solicitado}"/></label>`:`<label class="field">% a ofrecer (máx. 12)<input data-value="pct" type="number" min="0" max="12" step="0.5" value="${s.solicitado_pct}"/></label>`}<label class="field comment">Observación<input data-value="comentario" maxlength="500" placeholder="Motivo / evidencia"/></label>${button('Aprobar',`data-staff-decision="APROBAR" data-id="${esc(s.id_solicitud)}" data-rol="${rol}"`,'primary')}${button('Ofrecer otro monto / %',`data-staff-decision="CONTRAOFERTAR" data-id="${esc(s.id_solicitud)}" data-rol="${rol}"`,'secondary')}${button('Rechazar',`data-staff-decision="RECHAZAR" data-id="${esc(s.id_solicitud)}" data-rol="${rol}"`,'danger')}</div>`:`<p><strong>Decisión:</strong> ${esc(s.estado)}${s.monto_ofrecido?' · '+money(s.monto_ofrecido):''}${s.ofrecido_pct!=null?' · '+s.ofrecido_pct+'%':''}${s.comentario?' · '+esc(s.comentario):''}</p>`}</article>`;}
function modal(titulo,cuerpo,botones=''){const dlg=$('#modal');$('#modalInner').innerHTML=`<div class="modal-head"><h2>${esc(titulo)}</h2><button class="close-x" data-close aria-label="Cerrar">×</button></div><div class="modal-body">${cuerpo}</div>${botones?`<div class="modal-foot">${botones}</div>`:''}`;dlg.showModal();}
function cerrarModal(){const dlg=$('#modal');if(dlg.open)dlg.close();}
function formQuote(idProduct){const products=app.datos.productos;const anadir=!!idProduct&&quote()&&quote().estado!=='CONFIRMADA';modal(anadir?'Añadir producto a la cotización':'Nueva cotización',`<form id="modalQuoteForm" data-anadir="${anadir?'1':'0'}" class="form-grid"><label class="field wide">Producto<select name="producto">${products.map(p=>`<option value="${esc(p.id_producto)}" ${(idProduct||'PRD-001')===p.id_producto?'selected':''}>${esc(p.nombre)} · ${money(p.precio)}/caja</option>`).join('')}</select></label><label class="field wide">Cantidad de cajas<input name="cantidad" type="number" min="1" max="10000" value="300" required /></label><button type="submit" class="btn">Preparar cotización</button></form><p class="footnote">El agente verificará inventario, calidad y planes de producción.</p>`);}
function formModificacion(){const q=quote();if(!q)return toast('Primero crea una cotización.',true);if(q.items?.length>1){toast('Esta cotización tiene varias líneas. Puedes decir en el chat: cambia UHT a 20 cajas o quita leche fresca.',true);return;}modal('Modificar cotización',`<form id="modalEditQuote" class="form-grid"><label class="field wide">Producto<select name="producto">${app.datos.productos.map(p=>`<option value="${esc(p.id_producto)}" ${p.id_producto===q.id_producto?'selected':''}>${esc(p.nombre)}</option>`).join('')}</select></label><label class="field wide">Cantidad de cajas<input name="cantidad" type="number" value="${q.cantidad}" min="1" max="10000" required /></label><button type="submit" class="btn">Guardar nueva versión</button></form><p class="footnote">Cambiar producto o cantidad obliga a revisar las aprobaciones de descuentos y las entregas anteriores.</p>`);}
function formDescuento(){if(!quote())return toast('Primero prepara una cotización.',true);modal('Solicitar descuento',`<form id="modalDiscount" class="form-grid"><label class="field wide">Porcentaje solicitado<input type="number" name="pct" step="0.5" min="0" max="12" value="8" required /></label><div class="notice wide">Hasta 5 %: agente, si se cumple margen. Más de 5 % y hasta 12 %: Jefatura Comercial; puede aprobar menos de lo solicitado.</div><button class="btn" type="submit">Presentar solicitud</button></form>`);}
function formPago(){const q=quote();if(!q)return toast('Primero prepara una cotización.',true);modal('Condiciones de pago',`<p>Selecciona la modalidad de pago para ${money(q.total)}.</p><div class="chat-actions" style="padding-top:0">${button('Contado','data-pago="CONTADO"','primary')}${button('Crédito aprobado','data-pago="CREDITO"','secondary')}${button('Anticipo 40 % + saldo','data-pago="ANTICIPO"','secondary')}</div><p class="footnote">El anticipo es una política académica simulada. No registra un pago real.</p>`);}
function formEntrega(){const q=quote();if(!q)return toast('Primero prepara una cotización.',true);if(q.items?.length>1){modal('Entregas por producto',`<p>Esta cotización incluye ${q.items.length} leches. Las fechas se validan para cada tipo y lote.</p><div class=\"chat-actions\">${button('Entregas por partes','data-quick-entrega=\"DOS_PARTES\"','primary')}${button('Todo junto','data-quick-entrega=\"TODO_DESPUES\"','secondary')}</div><p class=\"footnote\">Puedes negociar fechas precisas por chat.</p>`);return;}const d=q.disponibilidad;const f=d.planes?.[0]?.fecha_disponibilidad;const dp=f?String(f).slice(0,10):'';const hoy=app.datos.fecha_servidor;const manana=new Date(hoy+'T12:00:00Z');manana.setUTCDate(manana.getUTCDate()+1);const f1=ES_CASO_PC3?'2026-11-16':manana.toISOString().slice(0,10);const primero=Math.min(q.cantidad,d.disponibles);const segundo=q.cantidad-primero;
  modal('Proponer entregas y fechas',`<p>Pedido: <strong>${q.cantidad} cajas</strong>. Stock libre: <strong>${d.disponibles}</strong> · Producción prevista: <strong>${d.planificadas}</strong>.</p>
  <div class="chat-actions" style="padding:0 0 15px">${button('250 ahora + faltante después','data-quick-entrega="DOS_PARTES"','primary')}${button('Todo junto después','data-quick-entrega="TODO_DESPUES"','secondary')}</div>
  <div class="notice">O también registra una distribución de fechas propuesta por el cliente. Se verificará contra el stock y PP-PI.</div>
  <form id="modalCustomDelivery" class="form-grid" style="margin-top:14px"><label class="field">Primera entrega (cajas)<input type="number" name="cantidad1" min="1" max="${q.cantidad}" value="${primero}" required /></label><label class="field">Fecha primera entrega<input type="date" name="fecha1" value="${f1}" min="${hoy}" required /></label><label class="field">Segunda entrega (cajas)<input type="number" name="cantidad2" min="0" max="${q.cantidad}" value="${segundo}" required /></label><label class="field">Fecha segunda entrega<input type="date" name="fecha2" value="${dp||f1}" min="${hoy}" required /></label><button type="submit" class="btn">Validar fechas y proponer</button></form><p class="footnote">Las fechas se proponen, no se prometen automáticamente. La liberación QM y la logística son condiciones posteriores.</p>`);}
function formCredito(){const previo=Number(app.datos?.cliente?.cliente?.linea_credito||0);const sugerido=previo>0?previo+5000:3000;modal('Solicitar línea de crédito a Finanzas',`<p>Cliente seleccionado: <strong>${esc(nombreCliente())}</strong>. Línea actual: <strong>${money(previo)}</strong>; el importe solicitado representa la nueva línea total, no un adicional.</p><form id="modalCredit" class="form-grid"><label class="field">Línea total solicitada (S/)<input name="monto" type="number" min="1" step="100" value="${sugerido}" required /></label><label class="field">Plazo (días)<select name="plazo"><option value="15">15 días</option><option value="30" selected>30 días</option><option value="45">45 días</option></select></label><button type="submit" class="btn">Enviar a Finanzas</button></form><p class="footnote">Finanzas puede aprobar, ofrecer un monto menor o rechazar; después responde el cliente.</p>`);}
function formCliente(){modal('Registrar cliente nuevo',`<p>Solo mayoristas o distribuidores. Ejemplo con datos ficticios.</p><form id="modalClient" class="form-grid"><label class="field wide">Razón social<input name="razon_social" required maxlength="120" placeholder="Distribuidora Ejemplo S.A.C."/></label><label class="field">RUC de prueba<input name="ruc" required pattern="[0-9]{11}" maxlength="11" placeholder="20600000004"/></label><label class="field">Segmento<select name="segmento"><option value="MAYORISTA">Mayorista</option><option value="DISTRIBUIDOR">Distribuidor</option></select></label><label class="field">Contacto<input name="contacto" required placeholder="Persona encargada"/></label><label class="field">Celular<input name="celular" required placeholder="900000404"/></label><label class="field wide">Correo<input name="correo" type="email" required placeholder="contacto@ejemplo.invalid"/></label><label class="field wide">Dirección<input name="direccion" required placeholder="Av. Ejemplo 123"/></label><label class="field">Distrito<input name="distrito" required placeholder="Ate"/></label><button class="btn" type="submit">Guardar cliente</button></form>`);}
async function cargarStaff(rol){try{const a=await api('/api/gestion?rol='+rol);app.staff[rol]=a.solicitudes;render();}catch(err){toast(err.message,true);app.staff[rol]=[];render();}}
async function action(accion,rest={},notify=true){const d=await api('/api/action',{method:'POST',body:{accion,...rest}});const r=d.resultado;if(notify)toast(r.mensaje||'Operación realizada.');if(r.cotizacion?.id_cotizacion)app.cotizacionId=r.cotizacion.id_cotizacion; if(r.id_cotizacion)app.cotizacionId=r.id_cotizacion;await cargar({silencioso:true});return r;}
async function sendChat(){const textarea=$('#chatMessage');const msg=textarea?.value.trim();if(!msg||app.busy)return;
  if(!ES_CASO_PC3 && solicitaCasoPC3(msg)){
    // Mantener la sesión normal y abrir una copia independiente de los datos PC3.
    sessionStorage.setItem('gloria_demo_session_pc3_informe',crypto.randomUUID());
    sessionStorage.setItem(PENDIENTE_MENSAJE_PC3,msg);
    location.assign('/?escenario=pc3');
    return;
  }
  app.busy=true;const history=$('.chat-messages');if(history)history.insertAdjacentHTML('beforeend',`<div class="chat-row client"><div class="bubble">${esc(msg)}</div></div>`);bajarChat();textarea.value='';try{
  const d=await api('/api/chat',{method:'POST',body:{mensaje:msg,id_cliente:app.clienteId,id_conversacion:app.conversacionId,id_cotizacion:app.cotizacionId}});
  app.mensajes=d.mensajes;app.ultimoMotor=d.motor;app.ultimoProveedor=d.proveedor_ia||null;app.diagnosticoGroq=d.diagnostico_groq||null;app.conversacionId=d.id_conversacion;app.cotizacionId=d.cotizacion?.id_cotizacion||null;await cargar({silencioso:true});
 }catch(err){toast(err.message,true);app.mensajes.push({rol:'cliente',texto:msg,fecha:new Date().toISOString()});render();}finally{app.busy=false;$('#chatForm button[type="submit"]')?.removeAttribute('disabled');}
}
async function run(fn){if(app.busy)return;app.busy=true;try{await fn();}catch(err){toast(err.message,true);}finally{app.busy=false;$('#chatForm button[type="submit"]')?.removeAttribute('disabled');}}
function enviarDatos(form){return Object.fromEntries(new FormData(form).entries());}
document.addEventListener('change',ev=>{if(ev.target.id==='selectCliente')cambiarCliente(ev.target.value);});
document.addEventListener('submit',e=>{const form=e.target;e.preventDefault();
  if(form.id==='chatForm'){sendChat();return;}
  run(async()=>{
    if(form.id==='modalQuoteForm'){const x=enviarDatos(form);const actual=quote();const anadir=form.dataset.anadir==='1'&&actual&&actual.estado!=='CONFIRMADA';const r=anadir?await action('agregar_producto',{id_cotizacion:actual.id_cotizacion,id_producto:x.producto,cantidad:Number(x.cantidad)}):await action('crear_cotizacion',{id_cliente:app.clienteId,id_producto:x.producto,cantidad:Number(x.cantidad)});app.cotizacionId=r.id_cotizacion;app.view='chat';cerrarModal();await cargar();return;}
    if(form.id==='modalEditQuote'){const x=enviarDatos(form);await action('modificar_cotizacion',{id_cotizacion:app.cotizacionId,cambios:{id_producto:x.producto,cantidad:Number(x.cantidad)}});cerrarModal();return;}
    if(form.id==='modalDiscount'){await action('solicitar_descuento',{id_cotizacion:app.cotizacionId,porcentaje:Number(form.pct.value)});cerrarModal();return;}
    if(form.id==='modalCustomDelivery'){const x=enviarDatos(form);const partes=[{cajas:Number(x.cantidad1),fecha:x.fecha1}];if(Number(x.cantidad2)>0)partes.push({cajas:Number(x.cantidad2),fecha:x.fecha2});await action('proponer_entrega',{id_cotizacion:app.cotizacionId,datos:{modo:'PERSONALIZADA',partes}});cerrarModal();return;}
    if(form.id==='modalCredit'){await action('solicitar_credito',{id_cliente:app.clienteId,monto:Number(form.monto.value),plazo_dias:Number(form.plazo.value)});cerrarModal();return;}
    if(form.id==='modalClient'){const r=await action('nuevo_cliente',{datos:enviarDatos(form)});cerrarModal();cambiarCliente(r.cliente.id_cliente);toast('Nuevo cliente registrado. Puede solicitar crédito opcionalmente desde Clientes.');return;}
  });
});
document.addEventListener('keydown',e=>{if(e.target.id==='chatMessage'&&e.key==='Enter'&&!e.shiftKey){e.preventDefault();e.target.closest('form')?.requestSubmit();}});
document.addEventListener('click',e=>{const el=e.target.closest('button');if(!el||el.disabled)return;
  if(el.dataset.nuevaSimulacion!==undefined){
    if(!confirm('¿Iniciar otra simulación limpia? Se conservarán los datos originales de Gloria.'))return;
    app.sesionId=nuevaSesionId();
    app.view='chat';app.clienteId='CLI-LA-001';app.cotizacionId=null;app.conversacionId=null;
    app.mensajes=[];app.datos=null;app.staff={finanzas:[],jefatura:[]};app.fin=null;app.finTab='creditos';app.finFecha='';app.ultimoMotor=null;app.ultimoProveedor=null;app.diagnosticoGroq=null;
    return cargar();
  }
  if(el.dataset.close!==undefined)return cerrarModal();
  if(el.dataset.modo!==undefined)return setRol(el.dataset.modo);
  if(el.dataset.imprimir!==undefined)return window.print();
  if(el.dataset.alm!==undefined)return run(()=>accionAlmacen(el));
  if(el.dataset.tms!==undefined)return run(()=>accionTransporte(el));
  if(el.dataset.fin!==undefined)return run(()=>accionFinanzas(el));
  if(el.dataset.finVista!==undefined)return run(async()=>{app.finTab=el.dataset.finVista;if(app.finTab!=='creditos'&&!app.fin)await cargarFinanzas();else if(app.finTab!=='creditos')cargarFinanzas().then(render);render();});
  if(el.dataset.top!==undefined)return elegirVista(el.dataset.top);
  if(el.dataset.view!==undefined)return elegirVista(el.dataset.view);
  if(el.dataset.actualizarStaff!==undefined)return cargarStaff(el.dataset.actualizarStaff);
  if(el.dataset.chatSuggest!==undefined){const input=$('#chatMessage');if(input){input.value=el.dataset.chatSuggest;sendChat();}return;}
  if(el.dataset.cliente!==undefined)return cambiarCliente(el.dataset.cliente);
  if(el.dataset.productoCotizar!==undefined)return formQuote(el.dataset.productoCotizar);
  if(el.dataset.abrirCotizacion!==undefined){app.cotizacionId=el.dataset.abrirCotizacion;app.view='chat';return cargar();}
  if(el.dataset.fast!==undefined){const k=el.dataset.fast;return ({catalogo:()=>elegirVista('productos'),cotizar:()=>formQuote(),nuevo_cliente:formCliente,credito:formCredito,modificar:formModificacion,descuento:formDescuento,pago:formPago,entrega:formEntrega})[k]?.();}
  if(el.dataset.pago!==undefined)return run(async()=>{await action('definir_pago',{id_cotizacion:app.cotizacionId,modalidad:el.dataset.pago});cerrarModal();});
  if(el.dataset.quickEntrega!==undefined)return run(async()=>{await action('proponer_entrega',{id_cotizacion:app.cotizacionId,datos:{modo:el.dataset.quickEntrega}});cerrarModal();});
  if(el.dataset.confirmarDireccion!==undefined)return run(()=>action('confirmar_direccion',{id_cotizacion:app.cotizacionId,id_direccion:$('#direccionSeleccionada')?.value}));
  if(el.dataset.confirmarVentana!==undefined)return run(()=>action('confirmar_ventana',{id_cotizacion:app.cotizacionId,desde:$('#ventanaDesde')?.value,hasta:$('#ventanaHasta')?.value}));
  if(el.dataset.aceptarEntrega!==undefined)return run(()=>action('aceptar_entrega',{id_cotizacion:app.cotizacionId,aceptar:true}));
  if(el.dataset.confirmar!==undefined)return run(()=>action('confirmar_pedido',{id_cotizacion:app.cotizacionId}));
  if(el.dataset.responderDesc!==undefined)return run(()=>action('responder_descuento',{id_solicitud:el.dataset.responderDesc,aceptar:el.dataset.acepta==='true'}));
  if(el.dataset.responderCredit!==undefined)return run(()=>action('responder_credito',{id_solicitud:el.dataset.responderCredit,aceptar:el.dataset.acepta==='true'}));
  if(el.dataset.staffDecision!==undefined)return run(async()=>{const rol=el.dataset.rol,c=el.closest('[data-staff-card]');const val=key=>c.querySelector(`[data-value="${key}"]`)?.value;const body={rol,id_solicitud:el.dataset.id,decision:el.dataset.staffDecision,comentario:val('comentario')||''};if(rol==='finanzas'){body.monto=Number(val('monto'));body.plazo_dias=Number(val('plazo'));}else body.porcentaje=Number(val('pct'));const r=await api('/api/gestion',{method:'POST',body});toast(r.resultado.mensaje);await cargarStaff(rol);await cargar({silencioso:true});});
});
async function iniciarAplicacion(){
  await cargar();
  // Tras entrar al caso desde el chat normal, enviar el mensaje que lo activó.
  if(ES_CASO_PC3 && app.datos){
    const pendiente=sessionStorage.getItem(PENDIENTE_MENSAJE_PC3);
    if(pendiente){
      sessionStorage.removeItem(PENDIENTE_MENSAJE_PC3);
      const input=$('#chatMessage');
      if(input){input.value=pendiente;await sendChat();}
    }
  }
}
iniciarAplicacion();
