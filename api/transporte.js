import {enSimulacion,consulta} from '../lib/db.js';
import {respuesta,errorJson,metodo,falla} from '../lib/http.js';
import {conRepo} from '../lib/almacen-db.js';
import {recibirCarga,confirmarPlan,confirmarDespacho,registrarLlegada,registrarLectura,confirmarEntrega,solicitarReprogramacion,decidirReprogramacion,responderReprogramacion,registrarIncidente,estimarIncidente,registrarUbicacion,registrarPosicionGps,resolverIncidente,registrarEntregaFallida,registrarRetorno,dividirViaje,reintentarEnvioERP,conciliarManual,simularERP,seguimientoTransporte} from '../lib/transporte.js';

const UUID=/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const CODIGO=/^[A-Za-z0-9_-]{1,60}$/;
const id=(v,nombre)=>{if(typeof v!=='string'||!UUID.test(v))falla(`${nombre} inválido.`);return v;};
const codigo=(v,nombre)=>{if(typeof v!=='string'||!CODIGO.test(v))falla(`${nombre} inválido.`);return v;};
// Solo se aceptan datos de negocio. El actor y el reloj los fija el servidor, no el navegador.
const acciones={
  recibir_carga:{args:x=>({id_pedido:id(x.id_pedido,'Pedido')}),run:recibirCarga},
  confirmar_plan:{args:x=>({id_orden:id(x.id_orden,'Viaje'),id_vehiculo:codigo(x.id_vehiculo,'Vehículo')}),run:confirmarPlan},
  confirmar_despacho:{args:x=>({id_orden:id(x.id_orden,'Viaje')}),run:confirmarDespacho},
  registrar_llegada:{args:x=>({id_orden:id(x.id_orden,'Viaje'),hora:x.hora}),run:registrarLlegada},
  registrar_lectura:{args:x=>({id_orden:id(x.id_orden,'Viaje'),temperatura:x.temperatura,hora:x.hora}),run:registrarLectura},
  solicitar_reprogramacion:{args:x=>({id_orden:id(x.id_orden,'Viaje'),nueva_fecha:x.nueva_fecha,motivo:x.motivo,origen:x.origen}),run:solicitarReprogramacion},
  decidir_reprogramacion:{args:x=>({id_reprogramacion:id(x.id_reprogramacion,'Reprogramación'),decision:x.decision,comentario:x.comentario}),run:decidirReprogramacion},
  responder_reprogramacion:{args:x=>({id_reprogramacion:id(x.id_reprogramacion,'Reprogramación'),aceptar:!!x.aceptar}),run:responderReprogramacion},
  registrar_incidente:{args:x=>({id_orden:id(x.id_orden,'Viaje'),tipo:x.tipo,descripcion:x.descripcion,demora_min:x.demora_min,sin_estimacion:x.sin_estimacion===true,ubicacion:x.ubicacion,lat:x.lat,lng:x.lng,inoperable:x.inoperable===true,hora:x.hora}),run:registrarIncidente},
  estimar_incidente:{args:x=>({id_incidente:id(x.id_incidente,'Incidente'),demora_min:x.demora_min}),run:estimarIncidente},
  reportar_posicion:{args:x=>({id_orden:id(x.id_orden,'Viaje'),lat:x.lat,lng:x.lng,precision_m:x.precision_m,simulado:x.simulado===true}),run:registrarPosicionGps,ligera:true},
  registrar_ubicacion:{args:x=>({id_orden:id(x.id_orden,'Viaje'),referencia:x.referencia,lat:x.lat,lng:x.lng,hora:x.hora}),run:registrarUbicacion},
  resolver_incidente:{args:x=>({id_incidente:id(x.id_incidente,'Incidente'),opcion:x.opcion,id_vehiculo:x.id_vehiculo?codigo(x.id_vehiculo,'Vehículo'):undefined,comentario:x.comentario}),run:resolverIncidente},
  registrar_entrega_fallida:{args:x=>({id_orden:id(x.id_orden,'Viaje'),motivo:x.motivo,observacion:x.observacion,hora:x.hora}),run:registrarEntregaFallida},
  registrar_retorno:{args:x=>({id_orden:id(x.id_orden,'Viaje'),condicion:x.condicion,observacion:x.observacion,hora:x.hora,
    lineas:Array.isArray(x.lineas)?x.lineas.map(l=>({id_producto:codigo(l.id_producto,'Producto'),cajas:l.cajas})):undefined}),run:registrarRetorno},
  dividir_viaje:{args:x=>({id_orden:id(x.id_orden,'Viaje')}),run:dividirViaje},
  reintentar_envio_erp:{args:x=>({id_acuse:id(x.id_acuse,'Acuse')}),run:reintentarEnvioERP},
  conciliar_manual:{args:x=>({id_acuse:id(x.id_acuse,'Acuse'),evidencia:x.evidencia}),run:conciliarManual},
  simular_erp:{args:x=>({disponible:x.disponible!==false}),run:simularERP},
  confirmar_entrega:{args:x=>({id_orden:id(x.id_orden,'Viaje'),receptor:x.receptor,hora:x.hora,observacion:x.observacion,
    lineas:Array.isArray(x.lineas)?x.lineas.map(l=>({id_producto:codigo(l.id_producto,'Producto'),cajas:l.cajas})):undefined}),run:confirmarEntrega}
};

async function atender(req,res){
  try{
    metodo(req,['GET','POST']);
    // Las tablas del almacén y del TMS se crean la primera vez que la simulación las usa (también en simulaciones ya abiertas).
    await consulta('SELECT public.demo_almacen_configurar($1::uuid)',[req.headers['x-demo-session']]);
    await consulta('SELECT public.demo_transporte_configurar($1::uuid)',[req.headers['x-demo-session']]);
    if(req.method==='GET'){
      const pedido=req.query?.id_pedido?id(req.query.id_pedido,'Pedido'):null;
      return respuesta(res,200,{ok:true,...await conRepo(async repo=>({seguimiento:pedido?await seguimientoTransporte(repo,pedido):null}),{lectura:true})});
    }
    const accion=req.body?.accion;
    if(!Object.hasOwn(acciones,accion))falla('Acción no reconocida.');
    const a=acciones[accion],args=a.args(req.body||{});
    const pedido=id(req.body?.id_pedido,'Pedido');
    const out=await conRepo(async repo=>{
      // El viaje debe pertenecer al pedido que se dice consultar.
      if(args.id_acuse){const r=await repo.acuse(args.id_acuse);if(!r||r.id_pedido!==pedido)falla('El acuse no pertenece a este pedido.',404);}
      if(args.id_incidente){const r=await repo.incidente(args.id_incidente);if(!r||r.id_pedido!==pedido)falla('El incidente no pertenece a este pedido.',404);}
      if(args.id_reprogramacion){const r=await repo.reprogramacion(args.id_reprogramacion);if(!r||r.id_pedido!==pedido)falla('La reprogramación no pertenece a este pedido.',404);}
      if(args.id_orden){const v=await repo.viaje(args.id_orden);if(!v||v.id_pedido!==pedido)falla('El viaje no pertenece a este pedido.',404);}
      const resultado=await a.run(repo,args);
      // El celular del conductor envía posiciones seguido: responde lo mínimo, sin recalcular todo el seguimiento.
      if(a.ligera)return {resultado:{omitida:resultado.omitida===true,motivo:resultado.motivo||null}};
      return {resultado,seguimiento:await seguimientoTransporte(repo,pedido)};
    });
    respuesta(res,200,{ok:true,...out});
  }catch(err){errorJson(res,err);}
}

export default async function handler(req,res){
  try{
    await enSimulacion(req,()=>atender(req,res));
  }catch(err){errorJson(res,err);}
}
