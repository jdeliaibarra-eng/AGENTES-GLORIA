// API de Finanzas operativas: cuentas por cobrar, cuentas por pagar y conciliación (sql/09). El navegador solo envía datos de negocio;
// el actor, el reloj y las reglas los fija el servidor (lib/finanzas.js).
import {enSimulacion,consulta} from '../lib/db.js';
import {respuesta,errorJson,metodo,falla} from '../lib/http.js';
import {conRepo} from '../lib/almacen-db.js';
import {facturar,autorizarFacturacionParcial,registrarAbono,registrarCargoBancario,aplicarCobro,crearOrdenCompra,registrarRecepcionCompra,registrarFacturaProveedor,
  recotejarFactura,solicitarCorreccion,autorizarPago,cargarCasoCuentasPorPagar,seguimientoFinanzas} from '../lib/finanzas.js';

const UUID=/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const CODIGO=/^[A-Za-z0-9_-]{1,60}$/;
const id=(v,nombre)=>{if(typeof v!=='string'||!UUID.test(v))falla(`${nombre} inválido.`);return v;};
const idOpc=(v,nombre)=>v===undefined||v===null||v===''?undefined:id(v,nombre);
const codigo=(v,nombre)=>{if(typeof v!=='string'||!CODIGO.test(v))falla(`${nombre} inválido.`);return v;};
// Las líneas se reducen a los campos conocidos: lo demás que llegue se descarta.
const lineas=(v,campos)=>{
  if(!Array.isArray(v)||v.length>20)falla('Las líneas no son válidas (máximo 20).');
  return v.map(l=>{if(l===null||typeof l!=='object')falla('Una línea no es válida.');return Object.fromEntries(campos.map(c=>[c,l[c]]));});
};
const FECHA=/^\d{4}-\d{2}-\d{2}$/;
const corte=v=>v===undefined||v===null||v===''?undefined:(typeof v==='string'&&FECHA.test(v)?v:falla('La fecha de corte no es válida (AAAA-MM-DD).'));

const acciones={
  facturar:{args:x=>({id_pedido:id(x.id_pedido,'Pedido')}),run:facturar},
  autorizar_facturacion_parcial:{args:x=>({id_pedido:id(x.id_pedido,'Pedido'),comentario:x.comentario}),run:autorizarFacturacionParcial},
  registrar_abono:{args:x=>({importe:x.importe,contraparte:x.contraparte,ruc:x.ruc,glosa:x.glosa}),run:registrarAbono},
  registrar_cargo:{args:x=>({importe:x.importe,contraparte:x.contraparte,glosa:x.glosa}),run:registrarCargoBancario},
  aplicar_cobro:{args:x=>({id_movimiento:id(x.id_movimiento,'Movimiento'),id_factura:id(x.id_factura,'Factura')}),run:aplicarCobro},
  crear_oc:{args:x=>({id_proveedor:codigo(x.id_proveedor,'Proveedor'),lineas:lineas(x.lineas,['concepto','unidad','cantidad','precio_unitario']),id_pedido:idOpc(x.id_pedido,'Pedido')}),run:crearOrdenCompra},
  registrar_recepcion:{args:x=>({id_oc:id(x.id_oc,'Orden de compra'),lineas:lineas(x.lineas,['concepto','cantidad']),observacion:x.observacion}),run:registrarRecepcionCompra},
  registrar_factura_proveedor:{args:x=>({id_oc:id(x.id_oc,'Orden de compra'),numero:x.numero,lineas:lineas(x.lineas,['concepto','cantidad','precio_unitario']),
    fecha_emision:x.fecha_emision||undefined,plazo_dias:x.plazo_dias,corrige:idOpc(x.corrige,'Factura')}),run:registrarFacturaProveedor},
  recotejar:{args:x=>({id_factura:id(x.id_factura,'Factura')}),run:recotejarFactura},
  solicitar_correccion:{args:x=>({id_factura:id(x.id_factura,'Factura'),motivo:x.motivo}),run:solicitarCorreccion},
  autorizar_pago:{args:x=>({id_factura:id(x.id_factura,'Factura')}),run:autorizarPago},
  caso_cxp:{args:()=>({}),run:cargarCasoCuentasPorPagar}
};

async function atender(req,res){
  try{
    metodo(req,['GET','POST']);
    const sesion=req.headers['x-demo-session'];
    // Finanzas lee las entregas del TMS y los acuses del ERP: se preparan las tres capas de la simulación.
    await consulta('SELECT public.demo_almacen_configurar($1::uuid)',[sesion]);
    await consulta('SELECT public.demo_transporte_configurar($1::uuid)',[sesion]);
    await consulta('SELECT public.demo_finanzas_configurar($1::uuid)',[sesion]);
    if(req.method==='GET'){
      const fecha=corte(req.query?.fecha);
      return respuesta(res,200,{ok:true,...await conRepo(async repo=>({seguimiento:await seguimientoFinanzas(repo,{fecha})}),{lectura:true})});
    }
    const accion=req.body?.accion;
    if(!Object.hasOwn(acciones,accion))falla('Acción no reconocida.');
    // La «fecha de trabajo» (simulada) también fecha el documento que se registra: así la factura, el cobro y el corte de cartera son coherentes.
    const a=acciones[accion],args=a.args(req.body||{}),fecha=corte(req.body?.fecha_corte);
    const out=await conRepo(async repo=>({resultado:await a.run(repo,{...args,fecha}),seguimiento:await seguimientoFinanzas(repo,{fecha})}));
    respuesta(res,200,{ok:true,...out});
  }catch(err){errorJson(res,err);}
}

export default async function handler(req,res){
  try{
    await enSimulacion(req,()=>atender(req,res));
  }catch(err){errorJson(res,err);}
}
