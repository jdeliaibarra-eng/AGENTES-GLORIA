import test from 'node:test';
import assert from 'node:assert/strict';
import * as nodeModule from 'node:module';
import {calcularLineas} from '../lib/multiproducto.js';
import {ejecutarEnEscenarioPC3} from '../lib/escenario.js';

// El handler es real; Groq y la persistencia ERP/CRM están simulados. El cálculo
// y las reglas comerciales usan los módulos reales del proyecto.
test('Horario de recepción: pregunta inicial abierta y, después, solo confirmación',{skip:!nodeModule.registerHooks},async()=>{
 const key=process.env.GROQ_API_KEY,DateReal=globalThis.Date;
 delete process.env.GROQ_API_KEY;
 globalThis.Date=class extends DateReal {constructor(...args){super(...(args.length?args:['2026-11-13T18:00:00Z']));}static now(){return new DateReal('2026-11-13T18:00:00Z').getTime();}};
 const defs={
  'PRD-001':{nombre:'Leche UHT Gloria Entera 1 L',precio:60,costo:46,margen_minimo:15},
  'PRD-002':{nombre:'Leche Evaporada Gloria 400 g',precio:58,costo:43,margen_minimo:15},
  'PRD-003':{nombre:'Leche Fresca Gloria 1 L',precio:62,costo:42,margen_minimo:25}
 };
 const idQ='22222222-2222-4222-8222-222222222222',idS='11111111-1111-4111-8111-111111111111';
 const m={habitual:null,q:null,sesion:null,pc3:false,stock:null,asignaciones:[],direcciones:[],reiniciar(pc3){
  this.q=null;this.pc3=pc3;this.asignaciones=[];
  this.direcciones=[{id_direccion:'DIR-LA-01',direccion:'Av. Ejemplo 2450',distrito:'Ate',principal:true},{id_direccion:'DIR-LA-02',direccion:'Jr. Demostración 450',distrito:'Santa Anita',principal:false}];
  this.sesion={id_conversacion:idS,mensajes:[],id_cotizacion:null};
  this.stock=pc3?{'PRD-001':250,'PRD-002':40,'PRD-003':120}:{'PRD-001':250,'PRD-002':300,'PRD-003':90};
 },
 async enSimulacion(req,fn){return ejecutarEnEscenarioPC3(req.headers['x-demo-scenario']==='pc3',fn);},
 async uno(){return this.sesion;},
 async consulta(sql,args=[]){
  if(sql.startsWith('UPDATE conversaciones')){this.sesion.mensajes=JSON.parse(args[1]);this.sesion.id_cotizacion=args[2];}
  if(sql.startsWith('SELECT id_producto,nombre,precio'))return Object.entries(defs).map(([id_producto,p])=>({id_producto,nombre:p.nombre,precio:p.precio}));
  if(sql.startsWith('INSERT INTO direcciones_entrega'))this.direcciones.push({id_direccion:args[0],direccion:args[2],distrito:args[3],principal:false});
  return [];
 },
 async contextoCliente(){return {cliente:{razon_social:'La Alameda',linea_credito:30000,plazo_credito_dias:30},creditos:[],direcciones:this.direcciones,pedidos:[]};},
 actualizar(){
  const q=this.q;if(!q)return null;
  q.items=q.items.map(x=>({...x,disponibilidad:this.stockItem(x.id_producto)}));q.disponibilidad=q.items[0].disponibilidad;
  const c=calcularLineas(q.items.map(x=>({...x,...defs[x.id_producto],precio_unitario:defs[x.id_producto].precio,producto_nombre:defs[x.id_producto].nombre})),q.descuento_pct);
  Object.assign(q,{cantidad:c.cantidad,total:c.total,subtotal:c.subtotal,igv:c.igv,calculo:{total:c.total,subtotal:c.subtotal,igv:c.igv},producto_nombre:q.items.map(x=>defs[x.id_producto].nombre).join(' + ')});
  return structuredClone(q);
 },
 stockItem(id){const plan=id==='PRD-002'&&this.pc3?20:0;return {disponibles:this.stock[id],planificadas:plan,planes:plan?[{libres:20,fecha_disponibilidad:'2026-11-17'}]:[],lotes:[]};},
 async disponibilidad(id){return this.stockItem(id);},
 async detalleCotizacion(){return this.actualizar();},
 async crearCotizacion(cliente,id,n){this.q={id_cotizacion:idQ,id_cliente:cliente,id_producto:id,estado:'BORRADOR',version:1,items:[{id_producto:id,cantidad:n,producto_nombre:defs[id].nombre}],descuento_pct:0,entregas:[],entrega_aceptada:false,forma_pago:'SIN_DEFINIR',direccion:'Av. Ejemplo 2450',distrito:'Ate',id_direccion:'DIR-LA-01',direccion_confirmada:false,ventana_desde:null,ventana_hasta:null,ventana_confirmada:false,ventana_habitual_desde:this.habitual?.desde||null,ventana_habitual_hasta:this.habitual?.hasta||null,linea_credito:30000,deuda_vigente:0,aprobaciones:[]};return this.actualizar();},
 async crearCotizacionLineas(cliente,items){await this.crearCotizacion(cliente,items[0].id,items[0].cantidad);for(const x of items.slice(1))await this.cambiarLinea(idQ,x.id,x.cantidad,{modo:'AGREGAR'});return this.actualizar();},
 async cambiarLinea(id,prod,n,{modo}={}){let x=this.q.items.find(y=>y.id_producto===prod);if(x)x.cantidad=modo==='AGREGAR'?x.cantidad+n:n;else this.q.items.push({id_producto:prod,cantidad:n,producto_nombre:defs[prod].nombre});this.q.version++;return this.actualizar();},
 async cambiarLineas(id,items,{modo,version}={}){
  assert.equal(this.q.version,version);
  for(const item of items){const actual=this.q.items.find(x=>x.id_producto===item.id);
   if(actual)actual.cantidad=modo==='AGREGAR'?actual.cantidad+item.cantidad:item.cantidad;
   else this.q.items.push({id_producto:item.id,cantidad:item.cantidad,producto_nombre:defs[item.id].nombre});}
  this.q.entregas=[];this.q.entrega_aceptada=false;this.q.descuento_pct=0;this.q.version++;
  return this.actualizar();
 },
 async proponerEntrega(id,datos){
  let partes;if(this.pc3&&this.q.items.length===3&&datos.modo==='DOS_PARTES')partes=[{id_producto:'PRD-001',cajas:180,fecha:'2026-11-16',origen:'STOCK'},{id_producto:'PRD-002',cajas:40,fecha:'2026-11-16',origen:'STOCK'},{id_producto:'PRD-003',cajas:120,fecha:'2026-11-16',origen:'STOCK'},{id_producto:'PRD-002',cajas:20,fecha:'2026-11-17',origen:'PRODUCCION'}];
  else if(datos.modo==='PERSONALIZADA')partes=datos.partes.map(x=>({...x,origen:'STOCK'}));
  else partes=this.q.items.map(x=>({id_producto:x.id_producto,cajas:x.cantidad,fecha:datos.fecha,origen:'STOCK'}));
  this.q.entregas=partes;this.q.entrega_aceptada=false;this.q.version++;
  return {mensaje:`Propuesta: ${partes.map(x=>`${x.cajas} cajas ${x.fecha}`).join('; ')}. Sujeta a logística y Calidad. ¿La aceptas?`,cotizacion:this.actualizar()};
 },
 async aceptarEntrega(){this.q.entrega_aceptada=true;this.q.version++;return {mensaje:'Se aceptó el esquema de entrega propuesto.',cotizacion:this.actualizar()};},
 async definirPago(id,modo){this.q.forma_pago=modo;return {mensaje:modo==='CONTADO'?'Se seleccionó pago al contado.':'Se seleccionó crédito dentro de la línea aprobada.',cotizacion:this.actualizar()};},
 async confirmarDireccion(id,idDireccion){const d=this.direcciones.find(x=>x.id_direccion===idDireccion);assert.ok(d);Object.assign(this.q,{id_direccion:idDireccion,direccion:d.direccion,distrito:d.distrito,direccion_confirmada:true});this.q.version++;return {mensaje:`Dirección confirmada: ${d.direccion}, ${d.distrito}.`,cotizacion:this.actualizar()};},
 async solicitarDescuento(id,pct){this.q.aprobaciones=[{id_solicitud:'DESC-1',estado:'PENDIENTE_JEFATURA',solicitado_pct:pct}];this.q.estado='PENDIENTE_JEFATURA';return {mensaje:`Envié tu solicitud de ${pct} % a Jefatura Comercial.`,cotizacion:this.actualizar()};},
 async decidirDescuento(id,decision,pct){const s=this.q.aprobaciones[0];assert.equal(s.estado,'PENDIENTE_JEFATURA');assert.equal(decision,'APROBAR');calcularLineas(this.q.items.map(x=>({...x,...defs[x.id_producto],precio_unitario:defs[x.id_producto].precio})),pct);s.estado='OFERTADO';s.ofrecido_pct=Number(pct);return {mensaje:'Jefatura autorizó ofrecer el descuento.'};},
 async clienteRespondeDescuento(id,acepta){if(!acepta){this.q.aprobaciones[0].estado='RECHAZADA_CLIENTE';this.q.estado='EN_NEGOCIACION';return {mensaje:'Rechazaste la oferta de Jefatura; se puede renegociar.'};}this.q.aprobaciones[0].estado='ACEPTADA_CLIENTE';this.q.descuento_pct=this.q.aprobaciones[0].ofrecido_pct;this.q.estado='EN_NEGOCIACION';this.q.version++;return {mensaje:`Aceptaste el descuento de ${this.q.descuento_pct} %.`,cotizacion:this.actualizar()};},
 async confirmarVentana(id,desde,hasta){const {validarVentana}=await import('../lib/ventana-recepcion.js');const v=validarVentana(desde,hasta);Object.assign(this.q,{ventana_desde:v.desde,ventana_hasta:v.hasta,ventana_confirmada:true});this.habitual=v;return {mensaje:`Anotado: recibirán el pedido entre las ${v.desde} y las ${v.hasta}.`,cotizacion:this.actualizar()};},
 async confirmarPedido(){assert.equal(this.q.ventana_confirmada,true,'no se confirma el pedido sin horario de recepción');
  assert.equal(this.q.entrega_aceptada,true);assert.equal(this.q.direccion_confirmada,true);assert.notEqual(this.q.forma_pago,'SIN_DEFINIR');
  assert.equal(this.q.aprobaciones.some(x=>['PENDIENTE_JEFATURA','OFERTADO'].includes(x.estado)),false);
  for(const p of this.q.entregas){if(p.origen==='STOCK'){assert.ok(this.stock[p.id_producto]>=p.cajas);this.stock[p.id_producto]-=p.cajas;}else this.asignaciones.push(p);}
  this.q.estado='CONFIRMADA';this.q.version++;
  return {mensaje:this.asignaciones.length?'Pedido registrado con producción CONDICIONAL, sujeta a Calidad y logística.':'Pedido registrado; despachos sujetos a logística.'};
 }};
 m.reiniciar(false);globalThis.__casosChat=m;
 const dbCode="export const enSimulacion=(...a)=>globalThis.__casosChat.enSimulacion(...a);export const uno=(...a)=>globalThis.__casosChat.uno(...a);export const consulta=(...a)=>globalThis.__casosChat.consulta(...a);";
 const names=['contextoCliente','crearCotizacion','crearCotizacionLineas','modificarCotizacion','detalleCotizacion','solicitarDescuento','proponerEntrega','confirmarDireccion','confirmarVentana','definirPago','confirmarPedido','clienteRespondeDescuento','clienteRespondeCredito','aceptarEntrega','disponibilidad','cambiarLinea','cambiarLineas','listarAprobaciones','decidirCredito','decidirDescuento'];
 const code=names.map(n=>`export const ${n}=(...a)=>globalThis.__casosChat.${n}(...a);`).join('\n');
 const url=x=>'data:text/javascript,'+encodeURIComponent(x);
 const hook=nodeModule.registerHooks({resolve(specifier,ctx,next){
  if((ctx.parentURL?.includes('/api/chat.js')||ctx.parentURL?.includes('/api/gestion.js'))&&specifier==='../lib/db.js')return {url:url(dbCode),shortCircuit:true};
  if((ctx.parentURL?.includes('/api/chat.js')||ctx.parentURL?.includes('/api/gestion.js'))&&specifier==='../lib/service.js')return {url:url(code),shortCircuit:true};
  return next(specifier,ctx);
 }});
 try{
  const {default:chat}=await import('../api/chat.js?casos_completos');
  const {default:gestion}=await import('../api/gestion.js?casos_completos');
  async function llamar(handler,body,headers={}){const req={method:'POST',headers:{'x-demo-scenario':m.pc3?'pc3':'normal',...headers},body};let result;const res={setHeader(){},end(x){result=JSON.parse(x);}};await handler(req,res);assert.equal(res.statusCode,200,JSON.stringify(result));return result;}
  const decir=async mensaje=>llamar(chat,{mensaje,id_cliente:'CLI-LA-001',id_conversacion:idS});
  const paso=async(texto,regex)=>{const r=await decir(texto);assert.match(r.respuesta,regex,`Al decir «${texto}» respondió: ${r.respuesta}`);return r;};
  const hastaDireccion=async()=>{
   await paso('quiero 50 cajas de leche UHT',/50 cajas/i);
   await paso('el 27 de noviembre',/2026-11-27/);
   await paso('sí, acepto la propuesta',/pagar|cr[eé]dito|contado/i);
   await paso('al contado',/descuento/i);
   await paso('sin descuento',/direcci[oó]n|enviamos/i);
  };
  // 1) Primera vez: el agente pregunta el horario de forma abierta; el cliente lo dice una vez.
  await hastaDireccion();
  assert.equal(m.q.ventana_confirmada,false);
  const abierta=await paso('sí',/horario.*recibir|recibir.*horario/i);
  assert.doesNotMatch(abierta.respuesta,/Confirmas que ese d[ií]a/i,'la primera vez no hay horario habitual que confirmar');
  assert.equal(abierta.cotizacion.ventana_confirmada,false);
  const dicho=await paso('de 9 a 1 pm',/09:00 y las 13:00/);
  assert.deepEqual([m.q.ventana_desde,m.q.ventana_hasta,m.q.ventana_confirmada],['09:00','13:00',true]);
  assert.match(dicho.respuesta,/confirmas el pedido|resumen/i);
  await paso('sí, confirmo',/Pedido registrado/i);
  // 2) Las siguientes veces: solo pide confirmar el horario habitual de esa dirección.
  m.reiniciar(false);
  await hastaDireccion();
  const confirma=await paso('sí',/Confirmas que ese d[ií]a pueden recibir el pedido de 09:00 a 13:00/i);
  assert.equal(confirma.cotizacion.ventana_confirmada,false,'no se da por confirmado hasta que el cliente responda');
  await paso('sí',/09:00 y las 13:00/);
  assert.equal(m.q.ventana_confirmada,true);
  await paso('sí, confirmo',/Pedido registrado/i);
  // 3) Ese día solo puede en otro horario: lo dice en lugar de confirmar el habitual.
  m.reiniciar(false);
  await hastaDireccion();
  await paso('sí',/Confirmas que ese d[ií]a pueden recibir/i);
  await paso('ese día solo puedo de 10 a 12',/10:00 y las 12:00/);
  assert.deepEqual([m.q.ventana_desde,m.q.ventana_hasta],['10:00','12:00']);
  assert.deepEqual([m.habitual.desde,m.habitual.hasta],['10:00','12:00'],'el último horario pasa a ser el habitual');
  // 4) Un horario imposible no se acepta y se vuelve a preguntar.
  m.reiniciar(false);
  await hastaDireccion();
  await paso('sí',/Confirmas que ese d[ií]a pueden recibir/i);
  await paso('no',/en qu[eé] horario/i);
  const corto=await paso('de 10 a 10:30',/al menos 60 minutos/i);
  assert.equal(m.q.ventana_confirmada,false);
  await paso('de 14 a 16',/14:00 y las 16:00/);
 }finally{hook.deregister();globalThis.Date=DateReal;delete globalThis.__casosChat;if(key===undefined)delete process.env.GROQ_API_KEY;else process.env.GROQ_API_KEY=key;}
});
