import {enSimulacion,consulta} from '../lib/db.js';
import {respuesta,errorJson,metodo,falla} from '../lib/http.js';
import {conRepo} from '../lib/recorrido-db.js';
import {iniciarCasoPC4} from '../lib/caso-pc4.js';
import {prepararPedido,proponerCambioEntrega,responderClienteCambio,decidirCambioEntrega,despachar,confirmarRecepcion,facturar,registrarCobro,conciliarPedido,liberarProduccion,seguimiento} from '../lib/recorrido.js';

const UUID=/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const id=(v,nombre)=>{if(typeof v!=='string'||!UUID.test(v))falla(`${nombre} inválido.`);return v;};
// Solo se aceptan datos de negocio. El actor y el reloj los fija el servidor, no el navegador.
const comunes=x=>({id_pedido:id(x.id_pedido,'Pedido')});
const acciones={
  preparar:x=>({...comunes(x),lineas:x.lineas,auto_proponer:true}),
  liberar_calidad:x=>({...comunes(x),fecha:x.fecha}),
  proponer_cambio_entrega:x=>({...comunes(x),lineas:x.lineas,motivo:x.motivo}),
  responder_cambio_entrega:x=>({...comunes(x),id_solicitud:id(x.id_solicitud,'Solicitud'),aceptar:!!x.aceptar}),
  decidir_cambio_entrega:x=>({...comunes(x),id_solicitud:id(x.id_solicitud,'Solicitud'),decision:x.decision,comentario:x.comentario}),
  despachar:x=>({...comunes(x),lineas:x.lineas,fecha:x.fecha,vehiculo:x.vehiculo,ventana:x.ventana}),
  confirmar_recepcion:x=>({...comunes(x),id_guia:id(x.id_guia,'Guía'),lineas:x.lineas,fecha:x.fecha,recibido_por:x.recibido_por,hora:x.hora}),
  facturar:x=>({...comunes(x),fecha:x.fecha}),
  registrar_cobro:x=>({...comunes(x),id_cxc:id(x.id_cxc,'Cuenta por cobrar'),monto:x.monto,fecha:x.fecha}),
  conciliar:x=>comunes(x)
};
const funciones={
  preparar:prepararPedido,proponer_cambio_entrega:proponerCambioEntrega,responder_cambio_entrega:responderClienteCambio,liberar_calidad:liberarProduccion,
  decidir_cambio_entrega:decidirCambioEntrega,despachar,confirmar_recepcion:confirmarRecepcion,facturar,registrar_cobro:registrarCobro,conciliar:conciliarPedido
};

async function atender(req,res){
  try{
    metodo(req,['GET','POST']);
    // Las tablas del recorrido se crean la primera vez que la simulación las usa (también en simulaciones ya abiertas).
    await consulta('SELECT public.demo_pc4_configurar($1::uuid)',[req.headers['x-demo-session']]);
    if(req.method==='GET'){
      const pedido=id(req.query?.id_pedido,'Pedido');
      return respuesta(res,200,{ok:true,seguimiento:await conRepo(repo=>seguimiento(repo,pedido),{lectura:true})});
    }
    const accion=req.body?.accion;
    // Botón «Iniciar caso PC4»: deja listo el pedido de 360 cajas ya confirmado (idempotente).
    if(accion==='iniciar_caso_pc4'){
      const caso=await iniciarCasoPC4();
      return respuesta(res,200,{ok:true,resultado:caso,seguimiento:await conRepo(repo=>seguimiento(repo,caso.id_pedido),{lectura:true})});
    }
    if(!Object.hasOwn(acciones,accion))falla('Acción no reconocida.');
    const args=acciones[accion](req.body||{});
    const resultado=await conRepo(async repo=>({resultado:await funciones[accion](repo,args),seguimiento:await seguimiento(repo,args.id_pedido)}));
    respuesta(res,200,{ok:true,...resultado});
  }catch(err){errorJson(res,err);}
}

// El recorrido posterior al pedido pertenece a la sesión de esta pestaña, igual que las demás operaciones.
export default async function handler(req,res){
  try{
    await enSimulacion(req,()=>atender(req,res));
  }catch(err){errorJson(res,err);}
}
