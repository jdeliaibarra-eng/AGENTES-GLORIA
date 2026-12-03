import test from 'node:test';
import assert from 'node:assert/strict';
import {prepararPedido,proponerCambioEntrega,decidirCambioEntrega,responderClienteCambio,despachar,confirmarRecepcion,facturar,conciliarPedido,liberarProduccion,seguimiento} from '../lib/recorrido.js';
import {panelSeguimiento,mensajeCambioEntrega,vistaAlmacen,vistaTransporte,vistaFinanzas,vistaEvidencia,cambioEntregaJefatura,vistaMantenimiento,sinPedido,nombresProducto,documento} from '../public/recorrido-ui.js';
import {repoMemoria} from './repo_memoria.mjs';

// Las vistas son funciones puras: se comprueba el texto clave que verá el docente, sin navegador.
const esc=x=>String(x??'').replace(/[&<>"']/g,m=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[m]));
const h={esc,money:x=>`S/ ${Number(x).toFixed(2)}`,day:x=>String(x).slice(0,10).split('-').reverse().join('/'),badge:(t)=>`<span class="badge">${esc(t)}</span>`,
  button:(t,a='')=>`<button ${a}>${esc(t)}</button>`,head:(i,t,s)=>`<h1>${esc(t)}</h1><p>${esc(s)}</p>`,fechaLarga:iso=>`${Number(iso.slice(8,10))} de diciembre`};
const n=nombresProducto([{id_producto:'PRD-001',nombre:'UHT'},{id_producto:'PRD-002',nombre:'Evaporada 400 g'},{id_producto:'PRD-003',nombre:'Fresca'}]);
// Constancia de entrega (POD) que firma el cliente al recibir
const POD={recibido_por:'Jorge Quispe',hora:'10:30'};
const LUN='2026-12-14',MAR='2026-12-15',h0={id_pedido:'p',hoy:'2026-12-11'};

async function caso(){
  const lineas=[{id_producto:'PRD-001',cajas:180,precio_unitario:60,descuento_pct:0},{id_producto:'PRD-002',cajas:60,precio_unitario:58,descuento_pct:0},{id_producto:'PRD-003',cajas:120,precio_unitario:62,descuento_pct:0}];
  const repo=repoMemoria({pedido:{id_pedido:'p',id_cliente:'C',cliente:{razon_social:'Comercial La Alameda S.A.C.',ruc:'20600000001',direccion:'Av. Ejemplo 123',distrito:'Ate'},estado:'PROGRAMADO_CONDICIONAL',total:25629.6,forma_pago:'CREDITO',plazo_credito_dias:30,lineas,entregas:lineas.map(l=>({id_producto:l.id_producto,cajas:l.cajas,fecha:LUN}))},
    reservado:[{id_producto:'PRD-001',cajas:180},{id_producto:'PRD-002',cajas:40},{id_producto:'PRD-003',cajas:120}],produccion:[{id_producto:'PRD-002',cajas:20,fecha_disponibilidad:MAR}]});
  return repo;
}

test('Las vistas muestran la excepción: faltante, propuesta del agente y botones de decisión',async()=>{
  const repo=await caso();
  await prepararPedido(repo,{...h0,auto_proponer:true});
  const rec=await seguimiento(repo,'p');
  const panel=panelSeguimiento(rec,h);
  assert.ok(panel.includes('340 de 360 cajas preparadas')&&panel.includes('Aprobación del cambio de entrega')&&panel.includes('Responsable: Jefatura Comercial'));
  const msg=mensajeCambioEntrega(rec,h,n);
  for(const t of ['340 de las 360 cajas','entrega parcial','340 cajas el 14 de diciembre','20 cajas el 15 de diciembre','aprobación de Jefatura Comercial','data-rec="cliente_acepta"','data-rec="cliente_rechaza"'])assert.ok(msg.includes(t),`Falta: ${t}`);
  const almacen=vistaAlmacen(rec,h,n);
  assert.ok(almacen.includes('rc-fila-alerta')&&almacen.includes('340 cajas listas para despacho')&&almacen.includes('Solicitud de cambio de entrega enviada a Jefatura Comercial'));
  assert.ok(!almacen.includes('data-rec="despachar"')); // el almacén ya no despacha: termina en «listo para despacho»
  assert.ok(almacen.includes('Picking: de dónde sale cada caja')&&almacen.includes('LOT-PRD-001'));
  const transporte=vistaTransporte(rec,h,n);
  for(const t of ['Carga lista para despacho','340 cajas','4,080 kg','13.6 m³','Camión mediano (8 t) · 8,000 kg / 32 m³ (sugerido)','data-rec="despachar"','Aceptar carga y despachar','08:00–12:00'])assert.ok(transporte.includes(t),`Falta en Transporte: ${t}`);
  assert.ok(cambioEntregaJefatura(rec,h,n).includes('data-rec="jefatura_aprueba"'));
  assert.equal(cambioEntregaJefatura({solicitud:null},h,n),'');
});

test('Las vistas muestran el cierre: facturas, conciliación y OTIF doble',async()=>{
  const repo=await caso();
  const sol=(await prepararPedido(repo,{...h0,auto_proponer:true})).solicitud;
  await decidirCambioEntrega(repo,{...h0,id_solicitud:sol.id,decision:'APROBAR'});
  await responderClienteCambio(repo,{...h0,id_solicitud:sol.id,aceptar:true});
  const g1=await despachar(repo,h0);await confirmarRecepcion(repo,{...h0,id_guia:g1.id,...POD});await facturar(repo,h0);await conciliarPedido(repo,h0);
  await liberarProduccion(repo,h0);await prepararPedido(repo,h0);
  const g2=await despachar(repo,h0);await confirmarRecepcion(repo,{...h0,id_guia:g2.id,...POD});await facturar(repo,h0);await conciliarPedido(repo,h0);
  const rec=await seguimiento(repo,'p');
  const ev=vistaEvidencia(rec,h,n);
  for(const t of ['94.4%','INCUMPLIDO','CUMPLIDO','entregado tarde','Congelada','Renegociada','S/ 25629.60','Bitácora de decisiones','Aprobó el cambio de entrega'])assert.ok(ev.includes(t),`Falta en Evidencia: ${t}`);
  const fin=vistaFinanzas(rec,h,n);
  assert.ok(fin.includes('FAC-001')&&fin.includes('FAC-002')&&fin.includes('S/ 24260.80')&&fin.includes('S/ 1368.80')&&fin.includes('Cuadra'));
  assert.ok(vistaTransporte(rec,h,n).includes('GR-002'));
  assert.equal(mensajeCambioEntrega(rec,h,n),''); // ya aplicado: el agente no vuelve a preguntar
});

test('Mantenimiento usa los datos del caso y avisa cuando no hay caso; sin pedido se orienta al usuario',()=>{
  const datos={escenario_pc3:{fecha_corte:'2026-12-11',capacidad_nominal:19200,capacidad_ajustada:17600,demanda_linea:18000,brecha_linea:400,referencia_produccion:'OP-EVA-1711',mantenimiento:[{id_evento:'VEN-CIE-001',duracion_horas:2}]}};
  const v=vistaMantenimiento(datos,{produccion:[{id_producto:'PRD-002',cajas:20,fecha_disponibilidad:MAR}]},h,n);
  for(const t of ['19,200','17,600','18,000','400 cajas','OP-EVA-1711','VEN-CIE-001','Jefatura de Planta'])assert.ok(v.includes(t),`Falta: ${t}`);
  assert.ok(vistaMantenimiento(null,null,h,n).includes('Caso PC4'));
  assert.ok(sinPedido(h).includes('Iniciar caso PC4'));
});

test('Se puede abrir la guía de remisión, la factura y la nota de pedido como documentos',async()=>{
  const repo=await caso();
  const sol=(await prepararPedido(repo,{...h0,auto_proponer:true})).solicitud;
  await decidirCambioEntrega(repo,{...h0,id_solicitud:sol.id,decision:'APROBAR'});await responderClienteCambio(repo,{...h0,id_solicitud:sol.id,aceptar:true});
  const g=await despachar(repo,h0);await confirmarRecepcion(repo,{...h0,id_guia:g.id,...POD});const f=await facturar(repo,h0);
  const rec=await seguimiento(repo,'p');
  const productos=[{id_producto:'PRD-001',nombre:'UHT',sku:'GL-UHT-1L',unidades_caja:12},{id_producto:'PRD-002',nombre:'Evaporada 400 g',sku:'GL-EVA-400',unidades_caja:48},{id_producto:'PRD-003',nombre:'Fresca',sku:'GL-FRE-1L',unidades_caja:12}];
  const guia=documento('guia',g.id,rec,productos,h);
  assert.equal(guia.titulo,'Guía de remisión GR-001');
  for(const t of ['GUÍA DE REMISIÓN','GR-001','LECHE GLORIA S.A.','Comercial La Alameda S.A.C.','RUC: 20600000001','Av. Ejemplo 123, Ate','GL-EVA-400','Entregada y recibida por el cliente','340','Documento sintético'])assert.ok(guia.html.includes(t),`Falta en la guía: ${t}`);
  assert.ok(guia.html.includes('<td class="n">180</td><td class="n">2160</td>')); // 180 cajas de UHT × 12 unidades
  const fac=documento('factura',f.factura.id,rec,productos,h);
  for(const t of ['FACTURA','FAC-001','IGV (18 %)','S/ 24260.80','Total a pagar','GR-001','Vence: 13/01/2027'])assert.ok(fac.html.includes(t),`Falta en la factura: ${t}`);
  const ped=documento('pedido',rec.pedido.id_pedido,rec,productos,h);
  for(const t of ['NOTA DE PEDIDO','PED-P','Promesa original: 360 cajas el 14/12/2026','Promesa vigente (v2)'])assert.ok(ped.html.includes(t),`Falta en el pedido: ${t}`);
  assert.equal(documento('guia','no-existe',rec,productos,h),null);assert.equal(documento('otro','x',rec,productos,h),null);
});
