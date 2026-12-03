// Reglas del recorrido posterior al pedido (almacén → despacho → entrega → factura → conciliación).
// Funciones puras: NO consultan la base ni usan IA. La IA puede interpretar lo que escribe el cliente,
// pero estas reglas son las que autorizan o rechazan cada paso. Los mensajes de error se muestran tal cual.
export const IGV=0.18;
const dinero=n=>Math.round((Number(n)+Number.EPSILON)*100)/100;
// Pedidos que ya están aprobados y pueden entrar al almacén.
export const ESTADOS_PEDIDO_APROBADO=['REGISTRADO','PROGRAMADO_CONDICIONAL','EN_PREPARACION','DESPACHO_PARCIAL','DESPACHADO','ENTREGADO_PARCIAL'];

function mapa(lista,nombre){
  const m=new Map();
  for(const l of lista||[]){
    const cajas=Number(l.cajas??l.cantidad);
    if(!l.id_producto)throw new Error(`${nombre}: falta el producto.`);
    if(!Number.isInteger(cajas)||cajas<0)throw new Error(`${nombre}: las cajas deben ser un entero no negativo.`);
    m.set(l.id_producto,(m.get(l.id_producto)||0)+cajas);
  }
  return m;
}
const total=m=>[...m.values()].reduce((t,v)=>t+v,0);

// R2 (primera mitad): no se prepara más de lo que se pidió.
export function validarPreparacion(pedido,preparado){
  const p=mapa(pedido,'Pedido'),h=mapa(preparado,'Preparación');
  for(const [id,cajas] of h){
    if(!p.has(id))throw new Error(`La preparación incluye un producto que no está en el pedido (${id}).`);
    if(cajas>p.get(id))throw new Error(`No se pueden preparar ${cajas} cajas de ${id}: el pedido es de ${p.get(id)}.`);
  }
  const lineas=[...p].map(([id,cajas])=>({id_producto:id,pedido:cajas,preparado:h.get(id)||0,faltante:cajas-(h.get(id)||0)}));
  const faltante_total=lineas.reduce((t,l)=>t+l.faltante,0);
  return {lineas,faltante_total,completo:faltante_total===0};
}

// R1 y R2: no se despacha sin pedido aprobado, ni más de lo preparado que aún no salió.
export function validarDespacho({estadoPedido,preparado,despachado=[],solicitud}){
  if(!ESTADOS_PEDIDO_APROBADO.includes(estadoPedido))throw new Error('No se puede despachar: el pedido no está aprobado.');
  const s=mapa(solicitud,'Despacho');
  if(!total(s))throw new Error('Indica qué cajas se despachan.');
  const prep=mapa(preparado,'Preparación'),ya=mapa(despachado,'Despachado');
  for(const [id,cajas] of s){
    const disponible=(prep.get(id)||0)-(ya.get(id)||0);
    if(cajas>disponible)throw new Error(`No se pueden despachar ${cajas} cajas de ${id}: solo hay ${Math.max(0,disponible)} preparadas y sin despachar.`);
  }
  return true;
}

// La recepción del cliente no puede superar lo que salió con guía.
export function validarRecepcion({despachado,entregado=[],recepcion}){
  const r=mapa(recepcion,'Recepción');
  if(!total(r))throw new Error('Indica qué cajas recibió el cliente.');
  const d=mapa(despachado,'Despachado'),e=mapa(entregado,'Entregado');
  for(const [id,cajas] of r){
    const pendiente=(d.get(id)||0)-(e.get(id)||0);
    if(cajas>pendiente)throw new Error(`El cliente no puede recibir ${cajas} cajas de ${id}: con guía solo salieron ${Math.max(0,pendiente)} pendientes de recibir.`);
  }
  return true;
}

// R3: no se factura más de lo entregado (acumulado).
export function validarFactura({entregado,facturado=[],solicitud}){
  const s=mapa(solicitud,'Factura');
  if(!total(s))throw new Error('No hay cajas entregadas por facturar.');
  const e=mapa(entregado,'Entregado'),f=mapa(facturado,'Facturado');
  for(const [id,cajas] of s){
    const disponible=(e.get(id)||0)-(f.get(id)||0);
    if(cajas>disponible)throw new Error(`No se puede facturar ${cajas} cajas de ${id}: solo hay ${Math.max(0,disponible)} entregadas sin facturar.`);
  }
  return true;
}

// Lo que falta por facturar: entregado menos facturado, por producto.
export function pendientePorFacturar(entregado,facturado=[]){
  const e=mapa(entregado,'Entregado'),f=mapa(facturado,'Facturado');
  return [...e].map(([id,cajas])=>({id_producto:id,cajas:cajas-(f.get(id)||0)})).filter(x=>x.cajas>0);
}

// Monto de una factura o guía valorizada. Mismo redondeo que las cotizaciones: línea a línea, IGV sobre el subtotal.
export function montoDocumento(lineas){
  if(!Array.isArray(lineas)||!lineas.length)throw new Error('El documento no tiene líneas.');
  const detalle=lineas.map(l=>{
    const cajas=Number(l.cajas??l.cantidad),precio=Number(l.precio_unitario),d=Number(l.descuento_pct||0);
    if(!Number.isInteger(cajas)||cajas<=0||!Number.isFinite(precio)||precio<=0||d<0||d>100)throw new Error('Línea de documento inválida.');
    return {id_producto:l.id_producto,cajas,precio_unitario:precio,descuento_pct:d,subtotal:dinero(cajas*precio*(1-d/100))};
  });
  const subtotal=dinero(detalle.reduce((t,l)=>t+l.subtotal,0));
  const igv=dinero(subtotal*IGV);
  return {lineas:detalle,subtotal,igv,total:dinero(subtotal+igv)};
}

// R4: conciliación pedido–guía–factura por producto (en cajas) y, si se envía, también en dinero.
// pendienteAutorizado = cajas aún por entregar dentro de la promesa vigente ya aceptada y aprobada por una persona.
// Una diferencia sin autorización es DISCREPANCIA y debe resolverla una persona (Finanzas).
export function conciliar({pedido,guias,entregas=null,facturas,pendienteAutorizado=[],montos=null}){
  const p=mapa(pedido,'Pedido'),g=mapa(guias,'Guías'),f=mapa(facturas,'Facturas'),a=mapa(pendienteAutorizado,'Pendiente autorizado');
  const e=entregas?mapa(entregas,'Entregas'):null;
  const ids=new Set([...p.keys(),...g.keys(),...f.keys()]);
  const discrepancias=[];
  const lineas=[...ids].map(id=>{
    const ped=p.get(id)||0,gui=g.get(id)||0,fac=f.get(id)||0,aut=a.get(id)||0,ent=e?e.get(id)||0:null;
    let resultado,motivo=null;
    if(!p.has(id))[resultado,motivo]=['DISCREPANCIA','PRODUCTO_FUERA_DEL_PEDIDO'];
    else if(gui>ped)[resultado,motivo]=['DISCREPANCIA','GUIA_MAYOR_AL_PEDIDO'];
    else if(ent!==null&&fac>ent)[resultado,motivo]=['DISCREPANCIA','FACTURADO_MAS_QUE_ENTREGADO'];
    else if(fac!==gui)[resultado,motivo]=['DISCREPANCIA','FACTURA_NO_COINCIDE_CON_GUIA'];
    else if(gui===ped)resultado='COINCIDE';
    else if(ped-gui===aut)resultado='VARIACION_AUTORIZADA';
    else[resultado,motivo]=['DISCREPANCIA','FALTANTE_SIN_AUTORIZACION'];
    if(resultado==='DISCREPANCIA')discrepancias.push({id_producto:id,motivo});
    return {id_producto:id,pedido:ped,guia:gui,entregado:ent,facturado:fac,pendiente_autorizado:aut,resultado,motivo};
  });
  if(montos){
    // Tolerancia de redondeo: un céntimo por factura, porque cada una redondea su IGV por separado.
    const tol=0.01*Math.max(1,Number(montos.n_facturas)||1);
    const dif=dinero(Number(montos.pedido)-Number(montos.facturado)-Number(montos.pendiente_autorizado||0));
    if(Math.abs(dif)>tol+1e-9)discrepancias.push({id_producto:null,motivo:'MONTO_NO_COINCIDE',diferencia:dif});
  }
  const estado=discrepancias.length?'DISCREPANCIA':lineas.every(l=>l.resultado==='COINCIDE')?'CONCILIADO':'PARCIAL_AUTORIZADO';
  return {estado,lineas,discrepancias,requiere_persona:estado==='DISCREPANCIA'};
}
