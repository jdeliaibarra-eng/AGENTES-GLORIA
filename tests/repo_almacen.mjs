// Repositorio en memoria para probar el almacén sin base de datos. Imita lo que garantiza PostgreSQL en sql/06:
// claves de idempotencia únicas y bitácora de solo altas. Las reglas se prueban contra lib/almacen.js, no contra esta copia.
let seq=0;
const uid=()=>`00000000-0000-4000-8000-${String(++seq).padStart(12,'0')}`;
const clon=x=>x===undefined?x:JSON.parse(JSON.stringify(x));

export function crearRepo({entregas,lineas,lotes,ubicaciones,asignaciones=[],estado='REGISTRADO'}={}){
  const T={ordenes_preparacion:[],confirmaciones_preparacion:[],faltantes_preparacion:[],cargas_autorizadas:[],recepciones_wms:[],eventos_wms:[]};
  const pedido={id_pedido:uid(),id_cliente:'CLI-1',estado,entregas:entregas||[],lineas:lineas||[],cliente:{razon_social:'La Alameda',direccion:'Av. Prueba 123',distrito:'Comas'}};
  const reservas=[];
  const asg=asignaciones.map((a,i)=>({id_asignacion:i+1,...a}));
  const repo={
    estado:()=>pedido.estado,T,reservas,lotes,asg,
    reservar(id_lote,cajas){reservas.push({id_lote,cajas});},
    async pedido(id){return id===pedido.id_pedido?clon(pedido):null;},
    async datos(id){return {ordenes:clon(T.ordenes_preparacion.filter(x=>x.id_pedido===id)),confirmaciones:clon(T.confirmaciones_preparacion.filter(x=>x.id_pedido===id)),
      faltantes:clon(T.faltantes_preparacion.filter(x=>x.id_pedido===id)),cargas:clon(T.cargas_autorizadas.filter(x=>x.id_pedido===id)),
      recepciones:clon(T.recepciones_wms.filter(x=>x.id_pedido===id)),eventos:clon(T.eventos_wms.filter(x=>x.id_pedido===id))};},
    async reservas(){
      const m=new Map();for(const r of reservas)m.set(r.id_lote,(m.get(r.id_lote)||0)+r.cajas);
      return [...m].map(([id_lote,cajas])=>{const l=lotes.find(x=>x.id_lote===id_lote);return {id_lote,id_producto:l.id_producto,almacen:l.almacen,calidad:l.calidad,fecha_vencimiento:l.fecha_vencimiento,cajas};});
    },
    async produccion(){return clon(asg.filter(a=>a.estado!=='ELIMINADA'));},
    async inventario(){return clon({lotes,ubicaciones});},
    async lote(id){return clon(lotes.find(l=>l.id_lote===id))||null;},
    async orden(id){return clon(T.ordenes_preparacion.find(o=>o.id===id))||null;},
    async faltante(id){return clon(T.faltantes_preparacion.find(f=>f.id===id))||null;},
    async recepcionDeLote(id){return clon(T.recepciones_wms.find(r=>r.id_lote===id))||null;},
    async eventoPorClave(clave){return clon(T.eventos_wms.find(e=>e.clave===clave))||null;},
    async insertar(t,fila){
      if(t==='eventos_wms'&&fila.clave&&T[t].some(e=>e.clave===fila.clave))throw Object.assign(new Error('duplicado'),{code:'23505'});
      const f={id:uid(),creado_en:new Date(++seq*1000).toISOString(),...clon(fila)};T[t].push(f);return clon(f);
    },
    async actualizar(t,id,cambios){const f=T[t].find(x=>x.id===id);Object.assign(f,clon(cambios));return clon(f);},
    async setEstadoPedido(id,e){pedido.estado=e;},
    async crearLote(l){lotes.push({...l,id_ubicacion:null});},
    async cambiarCalidadLote(id,c){lotes.find(l=>l.id_lote===id).calidad=c;},
    async marcarAsignacion(id,e){asg.find(a=>a.id_asignacion===id).estado=e;},
    async convertirAsignacionEnReserva({id_asignacion,id_lote,cajas}){asg.find(a=>a.id_asignacion===id_asignacion).estado='ELIMINADA';reservas.push({id_lote,cajas});},
    async ubicar(id,u){lotes.find(l=>l.id_lote===id).id_ubicacion=u;}
  };
  return {repo,pedido};
}

export const lote=(id_lote,id_producto,cajas,{almacen='ALM-ATE',calidad='LIBERADO',vence='2027-06-01',ubic='A-01'}={})=>({id_lote,id_producto,almacen,cajas,calidad,fecha_vencimiento:vence,id_ubicacion:ubic});
export const UBICACIONES=[{id_ubicacion:'A-01',almacen:'ALM-ATE',capacidad_cajas:600},{id_ubicacion:'A-02',almacen:'ALM-ATE',capacidad_cajas:100},{id_ubicacion:'F-01',almacen:'ALM-FRIO',capacidad_cajas:300}];
