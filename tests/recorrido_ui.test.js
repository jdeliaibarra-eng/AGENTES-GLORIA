import test from 'node:test';
import assert from 'node:assert/strict';
import {prepararPedido,proponerCambioEntrega,decidirCambioEntrega,responderClienteCambio,despachar,confirmarRecepcion,facturar,conciliarPedido,liberarProduccion,seguimiento} from '../lib/recorrido.js';
import {panelSeguimiento,mensajeCambioEntrega,vistaAlmacen,vistaTransporte,vistaFinanzas,vistaEvidencia,cambioEntregaJefatura,vistaMantenimiento,sinPedido,nombresProducto} from '../public/recorrido-ui.js';
import {repoMemoria} from './repo_memoria.mjs';

// Las vistas son funciones puras: se comprueba el texto clave que verá el docente, sin navegador.
const esc=x=>String(x??'').replace(/[&<>"']/g,m=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[m]));
const h={esc,money:x=>`S/ ${Number(x).toFixed(2)}`,day:x=>String(x).slice(0,10).split('-').reverse().join('/'),badge:(t)=>`<span class="badge">${esc(t)}</span>`,
  button:(t,a='')=>`<button ${a}>${esc(t)}</button>`,head:(i,t,s)=>`<h1>${esc(t)}</h1><p>${esc(s)}</p>`,fechaLarga:iso=>`${Number(iso.slice(8,10))} de diciembre`};
const n=nombresProducto([{id_producto:'PRD-001',nombre:'UHT'},{id_producto:'PRD-002',nombre:'Evaporada 400 g'},{id_producto:'PRD-003',nombre:'Fresca'}]);
const LUN='2026-12-14',MAR='2026-12-15',h0={id_pedido:'p',hoy:'2026-12-11'};

async function caso(){
  const lineas=[{id_producto:'PRD-001',cajas:180,precio_unitario:60,descuento_pct:0},{id_producto:'PRD-002',cajas:60,precio_unitario:58,descuento_pct:0},{id_producto:'PRD-003',cajas:120,precio_unitario:62,descuento_pct:0}];
  const repo=repoMemoria({pedido:{id_pedido:'p',id_cliente:'C',estado:'PROGRAMADO_CONDICIONAL',total:25629.6,forma_pago:'CREDITO',plazo_credito_dias:30,lineas,entregas:lineas.map(l=>({id_producto:l.id_producto,cajas:l.cajas,fecha:LUN}))},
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
  assert.ok(almacen.includes('rc-fila-alerta')&&almacen.includes('Despachar (340 cajas)')&&almacen.includes('Solicitud de cambio de entrega enviada a Jefatura Comercial'));
  assert.ok(cambioEntregaJefatura(rec,h,n).includes('data-rec="jefatura_aprueba"'));
  assert.equal(cambioEntregaJefatura({solicitud:null},h,n),'');
});

test('Las vistas muestran el cierre: facturas, conciliación y OTIF doble',async()=>{
  const repo=await caso();
  const sol=(await prepararPedido(repo,{...h0,auto_proponer:true})).solicitud;
  await decidirCambioEntrega(repo,{...h0,id_solicitud:sol.id,decision:'APROBAR'});
  await responderClienteCambio(repo,{...h0,id_solicitud:sol.id,aceptar:true});
  const g1=await despachar(repo,h0);await confirmarRecepcion(repo,{...h0,id_guia:g1.id});await facturar(repo,h0);await conciliarPedido(repo,h0);
  await liberarProduccion(repo,h0);await prepararPedido(repo,h0);
  const g2=await despachar(repo,h0);await confirmarRecepcion(repo,{...h0,id_guia:g2.id});await facturar(repo,h0);await conciliarPedido(repo,h0);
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
