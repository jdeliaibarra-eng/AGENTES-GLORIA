// AGENTE DE FINANZAS OPERATIVAS: cuentas por cobrar (entrega → factura → saldo → cobro) y cuentas por pagar (compra → recepción →
// factura de proveedor → cotejo de tres vías → pago), con conciliación contra un extracto bancario sintético.
// Teoría: GE703 S13 (un evento, un registro y una evidencia; la prueba de entrega respalda la factura; el vencimiento orienta la cobranza;
// «si el abono no se puede identificar, escalar antes de aplicarlo»; cotejo a tres vías con tolerancia; la propuesta de pagos identifica quién autoriza)
// y S5 (O2C/P2P: la factura crea la cuenta por cobrar contra ingreso e impuesto; regla de diseño: ningún agente emite documentos, aprueba pagos ni
// cambia datos maestros fuera de permisos explícitos, controles, bitácora y escalamiento humano).
// Las reglas deciden; no hay IA aquí. El agente propone y señala; cada documento lo emite o autoriza el rol responsable.
import {falla} from './http.js';
import {IGV,dinero,fechaLimaHoy,sumarDias} from './rules.js';
import {ACTORES} from './almacen.js';

export const ROLES_FIN={cxc:'Finanzas · Cuentas por cobrar',cxp:'Finanzas · Cuentas por pagar',tesoreria:'Tesorería',compras:'Compras',almacen:'Almacén',jefatura:ACTORES.jefatura,banco:'Banco (extracto simulado)'};
// Supuestos G6 (no están en las PPT): plazo de crédito por defecto (PC2: «crédito a 30 días»), tolerancia cero del ejercicio de S13, ventana de la propuesta de pagos.
export const FIN={plazo_defecto_dias:30,tolerancia:{cantidad:0,precio:0},importe_max:10000000,proximos_dias:7};
const ESTADOS_ACUSE_OK=['RECIBIDO','CONCILIADO'];

const NUMERO=/^[A-Za-z0-9][A-Za-z0-9\-\/]{0,29}$/;
const FECHA=/^\d{4}-\d{2}-\d{2}$/;
const num=(n,largo)=>String(n).padStart(largo,'0');
const suma=(xs,f=x=>x)=>xs.reduce((t,x)=>t+Number(f(x)),0);
const entero=(v,nombre,min=0,max=1000000)=>{const n=Number(v);if(v===''||v===null||v===undefined||!Number.isInteger(n)||n<min||n>max)falla(`${nombre} debe ser un número entero entre ${min} y ${max}.`);return n;};
const importe=(v,nombre,max=FIN.importe_max)=>{const n=Number(v);if(v===''||v===null||v===undefined||!Number.isFinite(n)||n<=0||n>max)falla(`${nombre} debe ser mayor que 0 y no pasar de S/ ${max.toLocaleString('es-PE')}.`);return dinero(n);};
const texto=(v,nombre,max,{obligatorio=true}={})=>{const t=String(v??'').trim();if(obligatorio&&!t)falla(`${nombre} es obligatorio.`);if(t.length>max)falla(`${nombre} es demasiado largo (máximo ${max} caracteres).`);return t;};
const fechaValida=(v,nombre)=>{if(typeof v!=='string'||!FECHA.test(v)||Number.isNaN(new Date(v+'T12:00:00Z').getTime())||new Date(v+'T12:00:00Z').toISOString().slice(0,10)!==v)falla(`${nombre} no es una fecha válida (AAAA-MM-DD).`);return v;};
const f10=f=>typeof f==='string'?f.slice(0,10):new Date(f).toISOString().slice(0,10);
export const diasEntre=(a,b)=>Math.round((new Date(f10(b)+'T12:00:00Z')-new Date(f10(a)+'T12:00:00Z'))/86400000);

// Bitácora de finanzas: inmutable, con la clave de idempotencia y la correlación por ID de pedido (o por documento cuando no hay pedido).
async function evento(repo,hoy,e){
  if(e.clave){const previo=await repo.eventoFinPorClave(e.clave);if(previo)return previo;}
  return repo.insertar('eventos_fin',{id_pedido:e.id_pedido??null,referencia:e.referencia??null,tipo:e.tipo,origen:e.origen,destino:e.destino,estado:e.estado,resultado:e.resultado,actor:e.actor,
    detalle:e.detalle??null,clave:e.clave??null,fecha_sim:hoy});
}

// =====================================================================================================================================
// CUENTAS POR COBRAR
// =====================================================================================================================================

/** Qué se puede facturar de un pedido hoy: lo entregado y aceptado (prueba de entrega) menos lo ya facturado. Función pura. */
export function calcularFacturable({condiciones,constancias,acuses,facturas,autorizada}){
  const entregado={},facturado={};
  for(const c of constancias)for(const l of c.lineas)entregado[l.id_producto]=(entregado[l.id_producto]||0)+Number(l.recibidas);
  for(const f of facturas.filter(x=>x.id_pedido===condiciones.id_pedido))for(const l of f.lineas)facturado[l.id_producto]=(facturado[l.id_producto]||0)+Number(l.cajas);
  const lineas=condiciones.lineas.map(l=>{
    const cajas=Math.max(0,(entregado[l.id_producto]||0)-(facturado[l.id_producto]||0));
    const unit=l.precio_unitario*(1-l.descuento_pct/100);
    return {id_producto:l.id_producto,nombre:l.nombre,cajas,pedidas:l.cajas,entregadas:entregado[l.id_producto]||0,precio_unitario:l.precio_unitario,descuento_pct:l.descuento_pct,subtotal:dinero(unit*cajas)};
  });
  const conCajas=lineas.filter(l=>l.cajas>0);
  const subtotal=dinero(suma(conCajas,l=>l.subtotal)),igv=dinero(subtotal*IGV),total=dinero(subtotal+igv);
  // Condición base del caso (PC2, supuesto G6): se factura con la entrega completa. Otra condición la autoriza la Jefatura Comercial.
  const completa=lineas.every(l=>l.entregadas>=l.pedidas);
  const sinAcuse=constancias.filter(c=>{const a=acuses.find(x=>x.id_orden===c.id_orden&&x.tipo==='ENTREGA_CONFIRMADA');return !a||!ESTADOS_ACUSE_OK.includes(a.estado);});
  let bloqueo=null;
  if(!constancias.length)bloqueo='Aún no hay prueba de entrega (constancia): sin ella no se factura.';
  else if(!conCajas.length)bloqueo='No hay entregas pendientes de facturar.';
  else if(sinAcuse.length)bloqueo='El ERP aún no acusó recibo de la entrega: sin acuse no se factura. Se concilia primero en Transporte.';
  else if(!completa&&!autorizada)bloqueo='La entrega es parcial. La condición base es facturar con la entrega completa; otra condición la autoriza la Jefatura Comercial.';
  const previas=facturas.filter(f=>f.id_pedido===condiciones.id_pedido);
  // Control S13 «facturas con diferencia»: la factura completa debe coincidir con el pedido.
  const dif=completa&&!previas.length?dinero(total-condiciones.total):0;
  if(!bloqueo&&Math.abs(dif)>0.02)bloqueo=`El importe calculado (S/ ${total.toFixed(2)}) no coincide con el pedido (S/ ${condiciones.total.toFixed(2)}): no se emite hasta revisar el pedido.`;
  return {lineas:conCajas,todas:lineas,subtotal,igv,total,completa,autorizada:!!autorizada,bloqueo,diferencia_con_pedido:dif,cajas:suma(conCajas,l=>l.cajas)};
}

async function contextoFacturacion(repo,id_pedido){
  const condiciones=await repo.facturacion(id_pedido);
  if(!condiciones)return null;
  const [constancias,acuses,facturas,aut]=[await repo.constancias(id_pedido),await repo.acuses(id_pedido),await repo.listar('facturas_cliente'),await repo.eventoFinPorClave(`AUT_FACT_PARCIAL:${id_pedido}`)];
  return {condiciones,constancias,acuses,facturas,autorizada:!!aut,calculo:calcularFacturable({condiciones,constancias,acuses,facturas,autorizada:!!aut})};
}

/** Finanzas (cuentas por cobrar) emite la factura desde el ERP con la prueba de entrega y el acuse del ERP. */
export async function facturar(repo,{id_pedido,fecha}={}){
  const hoy=fecha?fechaValida(fecha,'La fecha'):fechaLimaHoy();
  const ctx=await contextoFacturacion(repo,id_pedido);
  if(!ctx)falla('Pedido no encontrado.',404);
  const {condiciones,constancias,facturas,calculo}=ctx;
  if(calculo.bloqueo)falla(calculo.bloqueo,409);
  const credito=condiciones.forma_pago==='CREDITO';
  const plazo=credito?(condiciones.plazo_dias||FIN.plazo_defecto_dias):0;
  const numero=`F001-${num(await repo.siguienteNumero('facturas_cliente'),8)}`;
  const guias=[...new Set(constancias.map(c=>c.numero_guia).filter(Boolean))];
  const f=await repo.insertar('facturas_cliente',{numero,id_pedido,id_cliente:condiciones.cliente.id_cliente,razon_social:condiciones.cliente.razon_social,ruc:condiciones.cliente.ruc,
    lineas:calculo.lineas.map(l=>({id_producto:l.id_producto,nombre:l.nombre,cajas:l.cajas,precio_unitario:l.precio_unitario,descuento_pct:l.descuento_pct,subtotal:l.subtotal})),
    subtotal:calculo.subtotal,igv:calculo.igv,total:calculo.total,saldo:calculo.total,moneda:'PEN',forma_pago:condiciones.forma_pago,
    condicion:calculo.completa?'ENTREGA_COMPLETA':'AUTORIZADA_JEFATURA',constancias:constancias.map(c=>c.id),guias,
    fecha_emision:hoy,fecha_vencimiento:sumarDias(hoy,plazo),estado:'EMITIDA',emitida_por:ROLES_FIN.cxc});
  await evento(repo,hoy,{id_pedido,referencia:numero,tipo:'FACTURA_EMITIDA',origen:'ERP',destino:'ERP',estado:'EMITIDA',actor:ROLES_FIN.cxc,clave:`FACTURA:${numero}`,
    resultado:`${numero} a ${condiciones.cliente.razon_social}: S/ ${calculo.total.toFixed(2)} (subtotal ${calculo.subtotal.toFixed(2)} + IGV ${calculo.igv.toFixed(2)}), vence ${f.fecha_vencimiento}`,
    detalle:{condicion:f.condicion,constancias:f.constancias,guias,lineas:f.lineas,fecha_vencimiento:f.fecha_vencimiento,
      asiento_conceptual:{debe:'Cuenta por cobrar',haber:'Ingreso e impuesto aplicable'}}});
  return {factura:f};
}

/** Jefatura Comercial autoriza facturar una entrega parcial (otra condición de facturación distinta de la base). */
export async function autorizarFacturacionParcial(repo,{id_pedido,comentario,fecha}={}){
  const hoy=fecha?fechaValida(fecha,'La fecha'):fechaLimaHoy();
  const ctx=await contextoFacturacion(repo,id_pedido);
  if(!ctx)falla('Pedido no encontrado.',404);
  if(!ctx.constancias.length)falla('Aún no hay entregas: no hay nada que autorizar.',409);
  if(ctx.calculo.completa)falla('La entrega está completa: se factura con la condición base, no hace falta autorización.',409);
  const motivo=texto(comentario,'El motivo de la autorización',300);
  if(motivo.length<5)falla('Explica brevemente por qué se autoriza facturar la entrega parcial.');
  const e=await evento(repo,hoy,{id_pedido,referencia:id_pedido,tipo:'FACTURACION_PARCIAL_AUTORIZADA',origen:'Jefatura Comercial',destino:'ERP',estado:'AUTORIZADA',actor:ROLES_FIN.jefatura,clave:`AUT_FACT_PARCIAL:${id_pedido}`,
    resultado:`Se autoriza facturar lo entregado (${ctx.calculo.cajas} cajas por facturar de un pedido incompleto)`,detalle:{motivo,cajas:ctx.calculo.cajas}});
  return {autorizacion:e};
}

// ---------- Banco simulado y cobro ----------
/** El extracto bancario es sintético: este es el banco informando un abono. No aplica nada; solo aparece en el extracto. */
export async function registrarAbono(repo,{importe:imp,contraparte,ruc,glosa,fecha}={}){
  const hoy=fecha?fechaValida(fecha,'La fecha'):fechaLimaHoy();
  const monto=importe(imp,'El importe del abono');
  const quien=texto(contraparte,'El titular del abono',80);
  const doc=texto(ruc,'El RUC del titular',11,{obligatorio:false});
  if(doc&&!/^\d{11}$/.test(doc))falla('El RUC debe tener 11 dígitos.');
  const g=texto(glosa,'La glosa',100,{obligatorio:false});
  const referencia=`BAN-${num(await repo.siguienteNumero('movimientos_banco'),4)}`;
  const m=await repo.insertar('movimientos_banco',{referencia,tipo:'ABONO',fecha:hoy,importe:monto,contraparte:quien,ruc:doc||null,glosa:g||null,estado:'PENDIENTE'});
  await evento(repo,hoy,{referencia,tipo:'ABONO_BANCARIO',origen:'Banco',destino:'ERP',estado:'PENDIENTE',actor:ROLES_FIN.banco,clave:`MOV:${referencia}`,
    resultado:`${referencia}: abono de S/ ${monto.toFixed(2)} de ${quien}${doc?` (RUC ${doc})`:''}`,detalle:{glosa:g||null}});
  return {movimiento:m};
}

/** Cargo en el extracto que no viene de un pago autorizado (p. ej. comisión o cargo desconocido): se escala. */
export async function registrarCargoBancario(repo,{importe:imp,contraparte,glosa,fecha}={}){
  const hoy=fecha?fechaValida(fecha,'La fecha'):fechaLimaHoy();
  const monto=importe(imp,'El importe del cargo');
  const g=texto(glosa,'La glosa',100,{obligatorio:false});
  const referencia=`BAN-${num(await repo.siguienteNumero('movimientos_banco'),4)}`;
  const m=await repo.insertar('movimientos_banco',{referencia,tipo:'CARGO',fecha:hoy,importe:monto,contraparte:texto(contraparte||'Banco','El titular del cargo',80),ruc:null,glosa:g||null,estado:'PENDIENTE'});
  await evento(repo,hoy,{referencia,tipo:'CARGO_BANCARIO',origen:'Banco',destino:'ERP',estado:'PENDIENTE',actor:ROLES_FIN.banco,clave:`MOV:${referencia}`,
    resultado:`${referencia}: cargo de S/ ${monto.toFixed(2)} sin pago autorizado${g?` (${g})`:''}`,detalle:{glosa:g||null}});
  return {movimiento:m};
}

/** El agente propone a qué factura se aplica un abono. No lo aplica: aplica Tesorería. Función pura. */
export function proponerAplicacion(mov,facturas){
  const abiertas=facturas.filter(f=>f.estado!=='COBRADA'&&Number(f.saldo)>0);
  const delTitular=mov.ruc?abiertas.filter(f=>f.ruc===mov.ruc):[];
  const glosa=String(mov.glosa||'').toUpperCase();
  const porGlosa=abiertas.find(f=>glosa.includes(f.numero.toUpperCase()));
  let f=null,motivo;
  if(!mov.ruc){motivo='El abono no trae RUC del titular: no se puede identificar al cliente.';}
  else if(!delTitular.length){motivo=`Ningún cliente con facturas abiertas tiene el RUC ${mov.ruc}.`;}
  else if(porGlosa&&porGlosa.ruc===mov.ruc){f=porGlosa;motivo=`La glosa menciona ${porGlosa.numero} y el RUC coincide.`;}
  else if(delTitular.length===1){f=delTitular[0];motivo=`Es la única factura abierta del titular (RUC ${mov.ruc}).`;}
  else{motivo=`El titular tiene ${delTitular.length} facturas abiertas y la glosa no indica cuál: decide Tesorería.`;}
  const excede=f?dinero(Number(mov.importe)-Number(f.saldo)):0;
  return {id_factura:f?.id||null,numero:f?.numero||null,motivo,identificado:!!f,excede:excede>0.001?excede:0,candidatas:delTitular.map(x=>({id:x.id,numero:x.numero,saldo:Number(x.saldo)}))};
}

/** Tesorería aplica el abono a una factura. Se valida titular e importe; si no coincide, no se aplica y se escala. */
export async function aplicarCobro(repo,{id_movimiento,id_factura,fecha}={}){
  const hoy=fecha?fechaValida(fecha,'La fecha'):fechaLimaHoy();
  const mov=await repo.uno('movimientos_banco',id_movimiento);
  if(!mov)falla('Movimiento bancario no encontrado.',404);
  if(mov.tipo!=='ABONO')falla('Solo un abono se aplica a una factura de cliente.',409);
  if(mov.estado!=='PENDIENTE')falla(`El abono ${mov.referencia} ya fue aplicado.`,409);
  const fac=await repo.uno('facturas_cliente',id_factura);
  if(!fac)falla('Factura no encontrada.',404);
  if(fac.estado==='COBRADA'||Number(fac.saldo)<=0)falla(`La factura ${fac.numero} ya está cobrada.`,409);
  if(!mov.ruc||mov.ruc!==fac.ruc)falla(`El titular del abono ${mov.referencia} (${mov.ruc?`RUC ${mov.ruc}`:'sin RUC'}) no coincide con el cliente de ${fac.numero} (RUC ${fac.ruc}). No se aplica: escala a Tesorería para identificarlo.`,409);
  const saldo=Number(fac.saldo),monto=Number(mov.importe);
  if(monto-saldo>0.001)falla(`El abono (S/ ${monto.toFixed(2)}) supera el saldo de ${fac.numero} (S/ ${saldo.toFixed(2)}). No se aplica el exceso: Tesorería decide qué hacer con la diferencia.`,409);
  const nuevo=dinero(saldo-monto);
  const cobro=await repo.insertar('cobros',{numero:`COB-${num(await repo.siguienteNumero('cobros'),4)}`,id_factura:fac.id,id_pedido:fac.id_pedido,id_movimiento:mov.id,importe:monto,fecha:hoy,aplicado_por:ROLES_FIN.tesoreria});
  const f=await repo.actualizar('facturas_cliente',fac.id,{saldo:nuevo,estado:nuevo===0?'COBRADA':'COBRADA_PARCIAL'});
  const m=await repo.actualizar('movimientos_banco',mov.id,{estado:'APLICADO',id_cobro:cobro.id,aplicado_en:new Date().toISOString()});
  await evento(repo,hoy,{id_pedido:fac.id_pedido,referencia:fac.numero,tipo:'COBRO_APLICADO',origen:'Tesorería',destino:'ERP',estado:nuevo===0?'COBRADA':'COBRADA_PARCIAL',actor:ROLES_FIN.tesoreria,clave:`COBRO:${mov.id}`,
    resultado:`${cobro.numero}: S/ ${monto.toFixed(2)} aplicados a ${fac.numero} (${mov.referencia}); saldo S/ ${saldo.toFixed(2)} → S/ ${nuevo.toFixed(2)}`,
    detalle:{movimiento:mov.referencia,saldo_anterior:saldo,saldo_nuevo:nuevo,asiento_conceptual:{debe:'Banco/caja',haber:'Cuenta por cobrar'}}});
  return {cobro,factura:f,movimiento:m};
}

// =====================================================================================================================================
// CUENTAS POR PAGAR
// =====================================================================================================================================
function validarLineasCompra(lineas,{conUnidad=false}={}){
  if(!Array.isArray(lineas)||!lineas.length)falla('Agrega al menos una línea.');
  if(lineas.length>20)falla('Máximo 20 líneas.');
  const vistos=new Set();
  return lineas.map((l,i)=>{
    const concepto=texto(l?.concepto,`El concepto de la línea ${i+1}`,80);
    const clave=concepto.toLowerCase();
    if(vistos.has(clave))falla(`El concepto «${concepto}» está repetido.`);
    vistos.add(clave);
    const cantidad=entero(l.cantidad,`La cantidad de «${concepto}»`,conUnidad?1:0,1000000);
    const precio=importe(l.precio_unitario,`El precio de «${concepto}»`,1000000);
    return {concepto,...(conUnidad?{unidad:texto(l.unidad||'caja','La unidad',20)}:{}),cantidad,precio_unitario:precio,importe:dinero(cantidad*precio)};
  });
}

/** Compras emite la orden de compra: el compromiso de cantidad y precio contra el que se cotejará la factura. */
export async function crearOrdenCompra(repo,{id_proveedor,lineas,id_pedido,fecha}={}){
  const hoy=fecha?fechaValida(fecha,'La fecha'):fechaLimaHoy();
  const prov=await repo.uno('proveedores',id_proveedor,'id_proveedor');
  if(!prov||prov.estado!=='ACTIVO')falla('Proveedor no encontrado o inactivo.',404);
  const ls=validarLineasCompra(lineas,{conUnidad:true});
  if(id_pedido&&!(await repo.pedido(id_pedido)))falla('El pedido indicado no existe.',404);
  const total=dinero(suma(ls,l=>l.importe));
  const numero=`OC-${num(await repo.siguienteNumero('ordenes_compra'),4)}`;
  const oc=await repo.insertar('ordenes_compra',{numero,id_proveedor,id_pedido:id_pedido||null,lineas:ls,total,estado:'EMITIDA',fecha:hoy,creada_por:ROLES_FIN.compras});
  await evento(repo,hoy,{id_pedido:id_pedido||null,referencia:numero,tipo:'ORDEN_COMPRA_EMITIDA',origen:'Compras',destino:'ERP',estado:'EMITIDA',actor:ROLES_FIN.compras,clave:`OC:${numero}`,
    resultado:`${numero} a ${prov.razon_social}: S/ ${total.toFixed(2)} sin IGV (${ls.map(l=>`${l.cantidad} ${l.unidad} ${l.concepto}`).join('; ')})`,detalle:{lineas:ls}});
  return {orden:oc};
}

const recibidoPorConcepto=(recepciones)=>{const m={};for(const r of recepciones)for(const l of r.lineas)m[l.concepto]=(m[l.concepto]||0)+Number(l.cantidad);return m;};

/** Almacén registra lo que realmente recibió de una orden de compra (puede ser parcial). */
export async function registrarRecepcionCompra(repo,{id_oc,lineas,observacion,fecha}={}){
  const hoy=fecha?fechaValida(fecha,'La fecha'):fechaLimaHoy();
  const oc=await repo.uno('ordenes_compra',id_oc);
  if(!oc)falla('Orden de compra no encontrada.',404);
  if(!Array.isArray(lineas)||!lineas.length)falla('Anota las cantidades recibidas.');
  const previas=(await repo.listar('recepciones_compra')).filter(r=>r.id_oc===oc.id);
  const ya=recibidoPorConcepto(previas);
  const nuevas=[];
  for(const l of lineas){
    const concepto=String(l?.concepto??'').trim();
    const o=oc.lineas.find(x=>x.concepto===concepto);
    if(!o)falla(`«${concepto}» no está en ${oc.numero}.`);
    const cant=entero(l.cantidad,`La cantidad recibida de «${concepto}»`,0,1000000);
    if(cant===0)continue;
    if((ya[concepto]||0)+cant>o.cantidad)falla(`Se recibiría más de lo ordenado de «${concepto}»: ordenadas ${o.cantidad}, ya recibidas ${ya[concepto]||0}. Una recepción en exceso se escala a Compras.`,409);
    nuevas.push({concepto,cantidad:cant});
  }
  if(!nuevas.length)falla('Anota al menos una cantidad recibida mayor que cero.');
  const obs=texto(observacion,'La observación',300,{obligatorio:false});
  const numero=`RC-${num(await repo.siguienteNumero('recepciones_compra'),4)}`;
  const rc=await repo.insertar('recepciones_compra',{numero,id_oc:oc.id,lineas:nuevas,observacion:obs||null,fecha:hoy,recibida_por:ROLES_FIN.almacen});
  const total=recibidoPorConcepto([...previas,rc]);
  const completa=oc.lineas.every(l=>(total[l.concepto]||0)>=l.cantidad);
  const o2=await repo.actualizar('ordenes_compra',oc.id,{estado:completa?'RECIBIDA':'RECIBIDA_PARCIAL'});
  await evento(repo,hoy,{id_pedido:oc.id_pedido,referencia:numero,tipo:'RECEPCION_COMPRA_REGISTRADA',origen:'Almacén',destino:'ERP',estado:completa?'COMPLETA':'PARCIAL',actor:ROLES_FIN.almacen,clave:`RC:${numero}`,
    resultado:`${numero} de ${oc.numero}: ${nuevas.map(l=>`${l.cantidad} ${l.concepto}`).join('; ')}${completa?' (orden completa)':' (recepción parcial)'}`,detalle:{oc:oc.numero,lineas:nuevas}});
  return {recepcion:rc,orden:o2};
}

/** Cotejo de tres vías (S13): precio contra la orden, cantidad contra lo recibido y lo ya facturado. Tolerancia cero. Función pura. */
export function cotejoTresVias({oc,recepciones,facturasPrevias=[],lineas,tolerancia=FIN.tolerancia}){
  const recibido=recibidoPorConcepto(recepciones);
  const yaFact={};
  for(const f of facturasPrevias)for(const l of f.lineas)yaFact[l.concepto]=(yaFact[l.concepto]||0)+Number(l.cantidad);
  const conceptos=[...new Set([...oc.lineas.map(l=>l.concepto),...lineas.map(l=>l.concepto)])];
  const filas=conceptos.map(c=>{
    const o=oc.lineas.find(l=>l.concepto===c),f=lineas.find(l=>l.concepto===c);
    const ordenada=o?.cantidad||0,rec=recibido[c]||0,fact=f?.cantidad||0,previa=yaFact[c]||0;
    const precioOc=o?.precio_unitario??null,precioFac=f?.precio_unitario??null;
    const disponible=Math.max(0,rec-previa);
    const exceso=Math.max(0,fact-disponible);
    const tipos=[];
    if(!o)tipos.push('NO_ORDENADO');
    if(o&&f&&Math.abs(precioFac-precioOc)>tolerancia.precio)tipos.push('PRECIO');
    if(f&&exceso>tolerancia.cantidad)tipos.push('CANTIDAD');
    return {concepto:c,ordenada,recibida:rec,facturada_antes:previa,facturada:fact,precio_oc:precioOc,precio_factura:precioFac,
      dif_cantidad:f?exceso:0,dif_importe:f?dinero(exceso*(precioOc??precioFac??0)):0,dif_precio:o&&f?dinero(precioFac-precioOc):0,tipos};
  }).filter(x=>x.facturada>0||x.ordenada>0);
  const dif=filas.filter(x=>x.tipos.length);
  return {resultado:dif.length?'DISCREPANCIA':'CONFORME',dos_vias_ok:!dif.some(x=>x.tipos.includes('PRECIO')||x.tipos.includes('NO_ORDENADO')),tres_vias_ok:!dif.some(x=>x.tipos.includes('CANTIDAD')),
    tolerancia,filas,diferencias:dif,importe_en_discusion:dinero(suma(dif,x=>x.dif_importe))};
}

const sinRechazadas=fs=>fs.filter(f=>f.estado!=='RECHAZADA');

/** Cuentas por pagar registra la factura del proveedor; el cotejo decide si queda aprobada o en revisión (con bloqueo de pago). */
export async function registrarFacturaProveedor(repo,{id_oc,numero,lineas,fecha_emision,plazo_dias,corrige,fecha}={}){
  const hoy=fecha?fechaValida(fecha,'La fecha'):fechaLimaHoy();
  const oc=await repo.uno('ordenes_compra',id_oc);
  if(!oc)falla('Orden de compra no encontrada.',404);
  const prov=await repo.uno('proveedores',oc.id_proveedor,'id_proveedor');
  const nro=texto(numero,'El número de la factura',30);
  if(!NUMERO.test(nro))falla('El número de la factura solo admite letras, números, guion y barra.');
  const existentes=await repo.listar('facturas_proveedor');
  if(existentes.some(f=>f.id_proveedor===oc.id_proveedor&&f.numero.toUpperCase()===nro.toUpperCase()))
    falla(`Factura duplicada: ${prov.razon_social} ya presentó la factura ${nro}. No se registra dos veces.`,409);
  const ls=validarLineasCompra(lineas);
  const emision=fecha_emision?fechaValida(fecha_emision,'La fecha de emisión'):hoy;
  const plazo=plazo_dias===undefined||plazo_dias===null||plazo_dias===''?FIN.plazo_defecto_dias:entero(plazo_dias,'El plazo de pago (días)',0,365);
  let original=null;
  if(corrige){
    original=existentes.find(f=>f.id===corrige);
    if(!original||original.id_oc!==oc.id)falla('La factura que se corrige no existe en esta orden de compra.',404);
    if(original.estado!=='RECHAZADA')falla('Solo se registra una factura corregida de una factura rechazada.',409);
    if(existentes.some(f=>f.corrige===original.id))falla('Esa factura ya tiene una corrección registrada.',409);
  }
  const recepciones=(await repo.listar('recepciones_compra')).filter(r=>r.id_oc===oc.id);
  const cotejo=cotejoTresVias({oc,recepciones,facturasPrevias:sinRechazadas(existentes.filter(f=>f.id_oc===oc.id)),lineas:ls});
  const subtotal=dinero(suma(ls,l=>l.importe)),igv=dinero(subtotal*IGV),total=dinero(subtotal+igv);
  const conforme=cotejo.resultado==='CONFORME';
  const f=await repo.insertar('facturas_proveedor',{numero:nro,id_proveedor:oc.id_proveedor,id_oc:oc.id,lineas:ls,subtotal,igv,total,saldo:total,fecha_emision:emision,fecha_vencimiento:sumarDias(emision,plazo),
    estado:conforme?'APROBADA':'EN_REVISION',cotejo,corrige:original?.id||null,motivo:null,revisada_por:null,registrada_por:ROLES_FIN.cxp});
  await evento(repo,hoy,{id_pedido:oc.id_pedido,referencia:nro,tipo:conforme?'COTEJO_CONFORME':'COTEJO_DISCREPANCIA',origen:'ERP',destino:'ERP',estado:f.estado,actor:ROLES_FIN.cxp,clave:`FP:${oc.id_proveedor}:${nro.toUpperCase()}`,
    resultado:conforme?`${nro} de ${prov.razon_social}: cotejo de tres vías conforme (S/ ${total.toFixed(2)}); pasa a la propuesta de pagos`
      :`${nro} de ${prov.razon_social}: discrepancia de ${cotejo.diferencias.map(d=>d.tipos.join('/')+' en '+d.concepto+(d.dif_cantidad?` (${d.dif_cantidad} u. = S/ ${d.dif_importe.toFixed(2)})`:'')).join('; ')}. Queda en revisión y fuera de la propuesta de pagos`,
    detalle:{oc:oc.numero,cotejo,...(original?{corrige:original.numero}:{}),...(conforme?{asiento_conceptual:{debe:'Inventario o gasto e impuesto recuperable',haber:'Cuenta por pagar'}}:{prioridad:'ALTA',plazo:hoy,responsable:ROLES_FIN.cxp})}});
  return {factura:f,cotejo};
}

/** Se repite el cotejo con las recepciones actuales (p. ej. Almacén registró lo que faltaba). Si queda conforme, se aprueba. */
export async function recotejarFactura(repo,{id_factura,fecha}={}){
  const hoy=fecha?fechaValida(fecha,'La fecha'):fechaLimaHoy();
  const f=await repo.uno('facturas_proveedor',id_factura);
  if(!f)falla('Factura no encontrada.',404);
  if(f.estado!=='EN_REVISION')falla('Solo una factura en revisión se vuelve a cotejar.',409);
  const oc=await repo.uno('ordenes_compra',f.id_oc);
  const todas=await repo.listar('facturas_proveedor');
  const recepciones=(await repo.listar('recepciones_compra')).filter(r=>r.id_oc===oc.id);
  const cotejo=cotejoTresVias({oc,recepciones,facturasPrevias:sinRechazadas(todas.filter(x=>x.id_oc===oc.id&&x.id!==f.id)),lineas:f.lineas});
  const conforme=cotejo.resultado==='CONFORME';
  const act=await repo.actualizar('facturas_proveedor',f.id,{cotejo,estado:conforme?'APROBADA':'EN_REVISION',revisada_por:conforme?ROLES_FIN.cxp:f.revisada_por,actualizado_en:new Date().toISOString()});
  const n=(await repo.listar('eventos_fin')).filter(e=>e.referencia===f.numero&&e.tipo==='RECOTEJO').length+1;
  await evento(repo,hoy,{id_pedido:oc.id_pedido,referencia:f.numero,tipo:'RECOTEJO',origen:'ERP',destino:'ERP',estado:act.estado,actor:ROLES_FIN.cxp,clave:`RECOTEJO:${f.id}:${n}`,
    resultado:conforme?`${f.numero}: con la recepción actualizada el cotejo queda conforme; se aprueba y pasa a la propuesta de pagos`:`${f.numero}: sigue con discrepancia (${cotejo.diferencias.map(d=>d.concepto).join(', ')})`,detalle:{cotejo}});
  return {factura:act,cotejo};
}

/** Cuentas por pagar rechaza la factura y pide una corregida al proveedor. La factura rechazada no entra a la propuesta de pagos. */
export async function solicitarCorreccion(repo,{id_factura,motivo,fecha}={}){
  const hoy=fecha?fechaValida(fecha,'La fecha'):fechaLimaHoy();
  const f=await repo.uno('facturas_proveedor',id_factura);
  if(!f)falla('Factura no encontrada.',404);
  if(f.estado!=='EN_REVISION')falla('Solo una factura en revisión puede rechazarse.',409);
  const m=texto(motivo,'El motivo',300);
  const oc=await repo.uno('ordenes_compra',f.id_oc);
  const act=await repo.actualizar('facturas_proveedor',f.id,{estado:'RECHAZADA',motivo:m,revisada_por:ROLES_FIN.cxp,actualizado_en:new Date().toISOString()});
  await evento(repo,hoy,{id_pedido:oc.id_pedido,referencia:f.numero,tipo:'FACTURA_PROVEEDOR_RECHAZADA',origen:'Finanzas',destino:'Proveedor',estado:'RECHAZADA',actor:ROLES_FIN.cxp,clave:`RECHAZO:${f.id}`,
    resultado:`${f.numero}: se pide al proveedor una factura corregida. Motivo: ${m}`,detalle:{motivo:m,cotejo:f.cotejo}});
  return {factura:act};
}

/** Tesorería autoriza el pago de una factura aprobada. El banco (simulado) deja el cargo en el extracto, ya enlazado al pago. */
export async function autorizarPago(repo,{id_factura,fecha}={}){
  const hoy=fecha?fechaValida(fecha,'La fecha'):fechaLimaHoy();
  const f=await repo.uno('facturas_proveedor',id_factura);
  if(!f)falla('Factura no encontrada.',404);
  if(f.estado==='PAGADA')falla(`La factura ${f.numero} ya fue pagada.`,409);
  if(f.estado!=='APROBADA')falla(`La factura ${f.numero} está ${f.estado==='EN_REVISION'?'en revisión':'rechazada'}: no entra en la propuesta de pagos y no se paga hasta que se resuelva.`,409);
  const prov=await repo.uno('proveedores',f.id_proveedor,'id_proveedor');
  const oc=await repo.uno('ordenes_compra',f.id_oc);
  const monto=Number(f.saldo);
  const referencia=`BAN-${num(await repo.siguienteNumero('movimientos_banco'),4)}`;
  const mov=await repo.insertar('movimientos_banco',{referencia,tipo:'CARGO',fecha:hoy,importe:monto,contraparte:prov.razon_social,ruc:prov.ruc,glosa:`Pago ${f.numero}`,estado:'PENDIENTE'});
  const pago=await repo.insertar('pagos_proveedor',{numero:`PAG-${num(await repo.siguienteNumero('pagos_proveedor'),4)}`,id_factura:f.id,id_movimiento:mov.id,importe:monto,fecha:hoy,autorizado_por:ROLES_FIN.tesoreria});
  await repo.actualizar('movimientos_banco',mov.id,{estado:'APLICADO',id_pago:pago.id,aplicado_en:new Date().toISOString()});
  const act=await repo.actualizar('facturas_proveedor',f.id,{estado:'PAGADA',saldo:0,actualizado_en:new Date().toISOString()});
  await evento(repo,hoy,{id_pedido:oc.id_pedido,referencia:f.numero,tipo:'PAGO_AUTORIZADO',origen:'Tesorería',destino:'Banco',estado:'PAGADO',actor:ROLES_FIN.tesoreria,clave:`PAGO:${f.id}`,
    resultado:`${pago.numero}: S/ ${monto.toFixed(2)} a ${prov.razon_social} por ${f.numero} (${referencia})`,detalle:{movimiento:referencia,asiento_conceptual:{debe:'Cuenta por pagar',haber:'Banco/caja'}}});
  return {pago,factura:act,movimiento:mov};
}

/** Caso guiado con los números del ejemplo de S13 (100 cajas × S/ 28; se reciben 90; la factura cobra 100). Datos sintéticos. */
export async function cargarCasoCuentasPorPagar(repo,{fecha}={}){
  const hoy=fecha?fechaValida(fecha,'La fecha'):fechaLimaHoy();
  const ya=(await repo.listar('ordenes_compra')).find(o=>o.lineas.some(l=>l.concepto==='Envases Tetra Brik 1 L (demo S13)'));
  if(ya)falla(`El caso guiado ya está cargado (${ya.numero}).`,409);
  const {orden}=await crearOrdenCompra(repo,{id_proveedor:'PR-01',lineas:[{concepto:'Envases Tetra Brik 1 L (demo S13)',unidad:'caja',cantidad:100,precio_unitario:28}],fecha:hoy});
  const {recepcion}=await registrarRecepcionCompra(repo,{id_oc:orden.id,lineas:[{concepto:'Envases Tetra Brik 1 L (demo S13)',cantidad:90}],observacion:'Llegaron 90 de 100 cajas (caso guiado).',fecha:hoy});
  const {factura,cotejo}=await registrarFacturaProveedor(repo,{id_oc:orden.id,numero:'FP-013',lineas:[{concepto:'Envases Tetra Brik 1 L (demo S13)',cantidad:100,precio_unitario:28}],fecha});
  return {orden,recepcion,factura,cotejo};
}

// =====================================================================================================================================
// SEGUIMIENTO (cartera, extracto, conciliación, alertas)
// =====================================================================================================================================
const antiguedad=dias=>dias<=0?'POR_VENCER':dias<=30?'1_30':dias<=60?'31_60':'MAS_60';

/** Conciliación: extracto bancario contra lo que el ERP ya aplicó (cobros y pagos). El puente lista lo que explica la diferencia. */
export function conciliar({movimientos,cobros,pagos}){
  const abonos=movimientos.filter(m=>m.tipo==='ABONO'),cargos=movimientos.filter(m=>m.tipo==='CARGO');
  const pend=movimientos.filter(m=>m.estado==='PENDIENTE');
  const inconsistentes=movimientos.filter(m=>{
    if(m.estado!=='APLICADO')return false;
    const d=m.tipo==='ABONO'?cobros.find(c=>c.id===m.id_cobro):pagos.find(p=>p.id===m.id_pago);
    return !d||Math.abs(Number(d.importe)-Number(m.importe))>0.001;
  });
  const t=(xs,f)=>dinero(suma(xs,f));
  return {
    abonos:{extracto:t(abonos,m=>m.importe),erp:t(cobros,c=>c.importe),diferencia:dinero(t(abonos,m=>m.importe)-t(cobros,c=>c.importe))},
    cargos:{extracto:t(cargos,m=>m.importe),erp:t(pagos,p=>p.importe),diferencia:dinero(t(cargos,m=>m.importe)-t(pagos,p=>p.importe))},
    puente:pend.map(m=>({id:m.id,referencia:m.referencia,tipo:m.tipo,fecha:m.fecha,importe:Number(m.importe),contraparte:m.contraparte,motivo:m.tipo==='ABONO'?'Abono del banco que el ERP aún no aplicó a una factura':'Cargo del banco sin pago autorizado en el ERP'})),
    inconsistentes:inconsistentes.map(m=>({referencia:m.referencia,importe:Number(m.importe)})),
    conciliado:!pend.length&&!inconsistentes.length};
}

export async function seguimientoFinanzas(repo,{fecha}={}){
  const hoy=fecha?fechaValida(fecha,'La fecha de corte'):fechaLimaHoy();
  const [facturas,movimientos,cobros,proveedores,ordenes,recepciones,facturasProv,pagos,eventos]=[await repo.listar('facturas_cliente'),await repo.listar('movimientos_banco'),await repo.listar('cobros'),
    await repo.listar('proveedores','id_proveedor'),await repo.listar('ordenes_compra'),await repo.listar('recepciones_compra'),await repo.listar('facturas_proveedor'),await repo.listar('pagos_proveedor'),await repo.listar('eventos_fin')];
  const alertas=[];

  // ----- Por cobrar: entregas por facturar -----
  const pendientes=[];
  for(const id of await repo.pedidosConEntrega()){
    const ctx=await contextoFacturacion(repo,id);
    if(!ctx||!ctx.calculo.cajas)continue;
    const c=ctx.calculo;
    const cliente=ctx.condiciones.cliente.razon_social;
    pendientes.push({id_pedido:id,cliente,cajas:c.cajas,subtotal:c.subtotal,igv:c.igv,total:c.total,completa:c.completa,autorizada:c.autorizada,bloqueo:c.bloqueo,lineas:c.lineas,
      facturable:!c.bloqueo,puede_autorizar:!c.completa&&!c.autorizada&&!!ctx.constancias.length});
    if(!c.bloqueo)alertas.push({tipo:'ENTREGA_SIN_FACTURAR',prioridad:'MEDIA',plazo:hoy,responsable:ROLES_FIN.cxc,evidencia:{pedido:id,cliente,cajas:c.cajas,total:c.total},
      mensaje:`La entrega a ${cliente} (${c.cajas} cajas, S/ ${c.total.toFixed(2)} con IGV) tiene prueba de entrega y acuse del ERP y falta facturarla. Emite Finanzas desde el ERP.`});
    else if(!c.completa&&!c.autorizada&&/parcial/.test(c.bloqueo))
      alertas.push({tipo:'FACTURACION_PARCIAL_EN_ESPERA',prioridad:'MEDIA',plazo:hoy,responsable:ROLES_FIN.jefatura,evidencia:{pedido:id,cliente,cajas_entregadas:c.cajas},
        mensaje:`La entrega a ${cliente} es parcial. La condición base es facturar con la entrega completa: no se factura hasta que se complete o la Jefatura Comercial autorice otra condición.`});
    else if(c.bloqueo&&/importe calculado/.test(c.bloqueo))alertas.push({tipo:'FACTURA_CON_DIFERENCIA',prioridad:'ALTA',plazo:hoy,responsable:ROLES_FIN.cxc,evidencia:{pedido:id,diferencia:c.diferencia_con_pedido},mensaje:c.bloqueo});
    else if(c.bloqueo&&/acusó recibo/.test(c.bloqueo))alertas.push({tipo:'ENTREGA_SIN_ACUSE_ERP',prioridad:'ALTA',plazo:hoy,responsable:ROLES_FIN.cxc,evidencia:{pedido:id,cliente},mensaje:`${cliente}: ${c.bloqueo}`});
  }

  // ----- Por cobrar: cartera -----
  const cartera=facturas.map(f=>{
    const saldo=Number(f.saldo),dias=saldo>0?diasEntre(f.fecha_vencimiento,hoy):0;
    return {...f,saldo,total:Number(f.total),dias_vencida:Math.max(0,dias),tramo:saldo>0?antiguedad(dias):null,vencida:saldo>0&&dias>0};
  });
  for(const f of cartera.filter(x=>x.vencida))alertas.push({tipo:'FACTURA_VENCIDA',prioridad:'ALTA',plazo:hoy,responsable:ROLES_FIN.cxc,evidencia:{factura:f.numero,cliente:f.razon_social,saldo:f.saldo,dias_vencida:f.dias_vencida,vencimiento:f.fecha_vencimiento},
    mensaje:`${f.numero} de ${f.razon_social} está vencida hace ${f.dias_vencida} día(s) con saldo S/ ${f.saldo.toFixed(2)}. Cobranza contacta al cliente; el agente no cambia el plazo ni el crédito.`});
  const abiertas=cartera.filter(f=>f.saldo>0);
  const tramos={POR_VENCER:0,'1_30':0,'31_60':0,MAS_60:0};
  for(const f of abiertas)tramos[f.tramo]=dinero(tramos[f.tramo]+f.saldo);
  const saldoTotal=dinero(suma(abiertas,f=>f.saldo)),vencido=dinero(suma(abiertas.filter(f=>f.vencida),f=>f.saldo));

  // ----- Banco -----
  const movs=movimientos.map(m=>({...m,importe:Number(m.importe),propuesta:m.tipo==='ABONO'&&m.estado==='PENDIENTE'?proponerAplicacion(m,facturas):null}));
  for(const m of movs.filter(x=>x.tipo==='ABONO'&&x.estado==='PENDIENTE')){
    const p=m.propuesta;
    if(!p.identificado)alertas.push({tipo:'ABONO_SIN_IDENTIFICAR',prioridad:'ALTA',plazo:hoy,responsable:ROLES_FIN.tesoreria,evidencia:{movimiento:m.referencia,importe:m.importe,titular:m.contraparte,ruc:m.ruc,glosa:m.glosa},
      mensaje:`El abono ${m.referencia} de S/ ${m.importe.toFixed(2)} (${m.contraparte}) no se puede identificar: ${p.motivo} No se aplica; Tesorería lo identifica antes de aplicarlo.`});
    else if(p.excede)alertas.push({tipo:'COBRO_MAYOR_AL_SALDO',prioridad:'ALTA',plazo:hoy,responsable:ROLES_FIN.tesoreria,evidencia:{movimiento:m.referencia,factura:p.numero,exceso:p.excede},
      mensaje:`El abono ${m.referencia} supera en S/ ${p.excede.toFixed(2)} el saldo de ${p.numero}. No se aplica; Tesorería decide qué hacer con la diferencia.`});
    else alertas.push({tipo:'ABONO_POR_APLICAR',prioridad:'MEDIA',plazo:hoy,responsable:ROLES_FIN.tesoreria,evidencia:{movimiento:m.referencia,factura:p.numero,importe:m.importe},
      mensaje:`El abono ${m.referencia} (S/ ${m.importe.toFixed(2)}) se propone para ${p.numero}: ${p.motivo} Tesorería confirma y aplica.`});
  }
  for(const m of movs.filter(x=>x.tipo==='CARGO'&&x.estado==='PENDIENTE'))alertas.push({tipo:'CARGO_SIN_PAGO',prioridad:'ALTA',plazo:hoy,responsable:ROLES_FIN.tesoreria,evidencia:{movimiento:m.referencia,importe:m.importe,glosa:m.glosa},
    mensaje:`El extracto trae el cargo ${m.referencia} de S/ ${m.importe.toFixed(2)} sin un pago autorizado en el ERP. Tesorería lo investiga; el agente no lo registra por su cuenta.`});

  // ----- Por pagar -----
  const provPor=Object.fromEntries(proveedores.map(p=>[p.id_proveedor,p]));
  const ocPor=Object.fromEntries(ordenes.map(o=>[o.id,o]));
  const fp=facturasProv.map(f=>({...f,total:Number(f.total),saldo:Number(f.saldo),subtotal:Number(f.subtotal),igv:Number(f.igv),proveedor:provPor[f.id_proveedor]?.razon_social,oc:ocPor[f.id_oc]?.numero,
    vencida:f.estado==='APROBADA'&&diasEntre(f.fecha_vencimiento,hoy)>0,dias_vencida:Math.max(0,diasEntre(f.fecha_vencimiento,hoy))}));
  const propuesta=fp.filter(f=>f.estado==='APROBADA').sort((a,b)=>a.fecha_vencimiento.localeCompare(b.fecha_vencimiento));
  const enRevision=fp.filter(f=>f.estado==='EN_REVISION');
  for(const f of enRevision){
    const d=f.cotejo?.diferencias||[];
    alertas.push({tipo:'FACTURA_PROVEEDOR_EN_REVISION',prioridad:'ALTA',plazo:hoy,responsable:ROLES_FIN.cxp,evidencia:{factura:f.numero,oc:f.oc,diferencias:d,importe_en_discusion:f.cotejo?.importe_en_discusion},
      mensaje:`${f.numero} de ${f.proveedor} no pasa el cotejo de tres vías: ${d.map(x=>`${x.concepto} (${x.tipos.join('/')}${x.dif_cantidad?`: facturadas ${x.facturada}, recibidas ${x.recibida}, diferencia ${x.dif_cantidad} u. = S/ ${x.dif_importe.toFixed(2)}`:''})`).join('; ')}. Queda fuera de la propuesta de pagos. Compras y Almacén verifican la recepción; Cuentas por pagar pide la corrección. Tesorería no paga hasta resolver.`});
  }
  for(const f of fp.filter(x=>x.vencida))alertas.push({tipo:'PAGO_VENCIDO',prioridad:'ALTA',plazo:hoy,responsable:ROLES_FIN.tesoreria,evidencia:{factura:f.numero,proveedor:f.proveedor,saldo:f.saldo,dias_vencida:f.dias_vencida},
    mensaje:`${f.numero} de ${f.proveedor} está aprobada y vencida hace ${f.dias_vencida} día(s) (S/ ${f.saldo.toFixed(2)}). Tesorería la autoriza para pago.`});
  const ocVista=ordenes.map(o=>{const rec=recibidoPorConcepto(recepciones.filter(r=>r.id_oc===o.id));
    return {...o,total:Number(o.total),proveedor:provPor[o.id_proveedor]?.razon_social,recibido:rec,lineas:o.lineas.map(l=>({...l,recibida:rec[l.concepto]||0}))};});

  const conc=conciliar({movimientos:movs,cobros,pagos});
  if(!conc.conciliado&&conc.inconsistentes.length)alertas.push({tipo:'CONCILIACION_CON_DIFERENCIAS',prioridad:'ALTA',plazo:hoy,responsable:ROLES_FIN.tesoreria,evidencia:{inconsistentes:conc.inconsistentes},mensaje:'Hay movimientos aplicados cuyo importe no coincide con el documento del ERP. Tesorería revisa.'});
  const orden={ALTA:0,MEDIA:1,BAJA:2};
  alertas.sort((a,b)=>orden[a.prioridad]-orden[b.prioridad]);
  return {fecha_corte:hoy,
    cxc:{por_facturar:pendientes,facturas:cartera,cartera:{saldo:saldoTotal,vencido,por_vencer:dinero(saldoTotal-vencido),tramos,pct_vencido:saldoTotal?dinero(vencido/saldoTotal*100):0,facturas_abiertas:abiertas.length}},
    banco:{movimientos:movs,cobros:cobros.map(c=>({...c,importe:Number(c.importe)})),pagos:pagos.map(p=>({...p,importe:Number(p.importe)})),conciliacion:conc},
    cxp:{proveedores,ordenes:ocVista,recepciones,facturas:fp,propuesta_pagos:propuesta,en_revision:enRevision,
      total_por_pagar:dinero(suma(fp.filter(f=>['APROBADA','EN_REVISION'].includes(f.estado)),f=>f.saldo)),total_propuesta:dinero(suma(propuesta,f=>f.saldo))},
    alertas,eventos:eventos.slice(-40).reverse()};
}
