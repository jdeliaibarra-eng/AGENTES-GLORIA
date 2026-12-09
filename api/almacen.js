import {enSimulacion,consulta} from '../lib/db.js';
import {respuesta,errorJson,metodo,falla} from '../lib/http.js';
import {conRepo} from '../lib/almacen-db.js';
import {generarOrden,recibirProduccion,decidirCalidad,ubicarLote,confirmarPreparacion,decidirFaltante,responderFaltante,seguimientoAlmacen,panelInventario,emitirGuiaRemision,anularGuiaRemision} from '../lib/almacen.js';

const UUID=/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const CODIGO=/^[A-Za-z0-9_-]{1,60}$/;
const id=(v,nombre)=>{if(typeof v!=='string'||!UUID.test(v))falla(`${nombre} inválido.`);return v;};
const codigo=(v,nombre)=>{if(typeof v!=='string'||!CODIGO.test(v))falla(`${nombre} inválido.`);return v;};
// Solo se aceptan datos de negocio. El actor y el reloj los fija el servidor, no el navegador.
const acciones={
  generar_orden:{args:x=>({id_pedido:id(x.id_pedido,'Pedido')}),run:generarOrden},
  recibir_produccion:{args:x=>({id_pedido:id(x.id_pedido,'Pedido'),id_asignacion:Number(x.id_asignacion),fecha_vencimiento:x.fecha_vencimiento,cajas_recibidas:x.cajas_recibidas}),run:recibirProduccion},
  decidir_calidad:{args:x=>({id_lote:codigo(x.id_lote,'Lote'),decision:x.decision,comentario:x.comentario}),run:decidirCalidad},
  ubicar:{args:x=>({id_lote:codigo(x.id_lote,'Lote'),id_ubicacion:codigo(x.id_ubicacion,'Ubicación')}),run:ubicarLote},
  confirmar_preparacion:{args:x=>({id_orden:id(x.id_orden,'Orden'),lineas:Array.isArray(x.lineas)?x.lineas.map(l=>({id_producto:codigo(l.id_producto,'Producto'),cajas:l.cajas,lotes:Array.isArray(l.lotes)?l.lotes.map(t=>({id_lote:String(t.id_lote||''),id_ubicacion:String(t.id_ubicacion||''),cajas:t.cajas})):undefined,motivo:l.motivo,detalle:l.detalle})):undefined}),run:confirmarPreparacion},
  decidir_faltante:{args:x=>({id_faltante:id(x.id_faltante,'Faltante'),decision:x.decision,opcion:x.opcion,nueva_fecha:x.nueva_fecha,comentario:x.comentario}),run:decidirFaltante},
  emitir_guia:{args:x=>({id_orden:id(x.id_orden,'Viaje')}),run:emitirGuiaRemision},
  anular_guia:{args:x=>({id_guia:id(x.id_guia,'Guía'),motivo:x.motivo}),run:anularGuiaRemision},
  responder_faltante:{args:x=>({id_faltante:id(x.id_faltante,'Faltante'),aceptar:!!x.aceptar}),run:responderFaltante}
};

async function atender(req,res){
  try{
    metodo(req,['GET','POST']);
    // Las tablas del almacén se crean la primera vez que la simulación las usa (también en simulaciones ya abiertas).
    await consulta('SELECT public.demo_almacen_configurar($1::uuid)',[req.headers['x-demo-session']]);
    // Las guías de remisión viven en las tablas del TMS (sql/07): si aún no se instalaron, el almacén sigue funcionando sin ellas.
    let tms=true;
    try{await consulta('SELECT public.demo_transporte_configurar($1::uuid)',[req.headers['x-demo-session']]);}catch{tms=false;}
    if(req.method==='GET'){
      const pedido=req.query?.id_pedido?id(req.query.id_pedido,'Pedido'):null;
      return respuesta(res,200,{ok:true,...await conRepo(async repo=>({
        seguimiento:pedido?await seguimientoAlmacen(repo,pedido,{tms}):null,inventario:await panelInventario(repo)}),{lectura:true})});
    }
    const accion=req.body?.accion;
    if(!Object.hasOwn(acciones,accion))falla('Acción no reconocida.');
    const a=acciones[accion],args=a.args(req.body||{});
    const pedido=req.body?.id_pedido?id(req.body.id_pedido,'Pedido'):args.id_pedido||null;
    if(['emitir_guia','anular_guia'].includes(accion)&&!tms)falla('Instala sql/08_transporte_tms.sql para emitir guías de remisión.',409);
    const out=await conRepo(async repo=>{
      if(accion==='emitir_guia'){const v=await repo.viaje(args.id_orden);if(!v||v.id_pedido!==pedido)falla('El viaje no pertenece a este pedido.',404);}
      if(accion==='anular_guia'){const g=await repo.guia(args.id_guia);if(!g||g.id_pedido!==pedido)falla('La guía no pertenece a este pedido.',404);}
      const resultado=await a.run(repo,args);
      return {resultado,seguimiento:pedido?await seguimientoAlmacen(repo,pedido,{tms}):null,inventario:await panelInventario(repo)};
    });
    respuesta(res,200,{ok:true,...out});
  }catch(err){errorJson(res,err);}
}

// El almacén pertenece a la sesión de esta pestaña, igual que las demás operaciones.
export default async function handler(req,res){
  try{
    await enSimulacion(req,()=>atender(req,res));
  }catch(err){errorJson(res,err);}
}
