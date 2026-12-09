// Repositorio en memoria para probar el almacén sin base de datos. Imita lo que garantiza PostgreSQL en sql/06:
// claves de idempotencia únicas y bitácora de solo altas. Las reglas se prueban contra lib/almacen.js, no contra esta copia.
let seq=0;
const uid=()=>`00000000-0000-4000-8000-${String(++seq).padStart(12,'0')}`;
const clon=x=>x===undefined?x:JSON.parse(JSON.stringify(x));

export const FLOTA=[
  {id_vehiculo:'VEH-01',placa:'ABC-101',tipo:'SECO',capacidad_cajas:400,conductor:'Conductor A',estado:'DISPONIBLE'},
  {id_vehiculo:'VEH-02',placa:'ABC-102',tipo:'SECO',capacidad_cajas:150,conductor:'Conductor B',estado:'DISPONIBLE'},
  {id_vehiculo:'VEH-03',placa:'FRI-201',tipo:'REFRIGERADO',capacidad_cajas:300,conductor:'Conductor C',estado:'DISPONIBLE'},
  {id_vehiculo:'VEH-04',placa:'FRI-202',tipo:'REFRIGERADO',capacidad_cajas:80,conductor:'Conductor D',estado:'DISPONIBLE'},
  {id_vehiculo:'VEH-05',placa:'ABC-105',tipo:'SECO',capacidad_cajas:600,conductor:'Conductor E',estado:'MANTENIMIENTO'}];
export function crearRepo({entregas,lineas,lotes,ubicaciones,asignaciones=[],estado='REGISTRADO',flota:flotaInicial=FLOTA,ventana=null,precios={},forma_pago='CREDITO',plazo_dias=30,total_pedido}={}){
  const T={ordenes_preparacion:[],confirmaciones_preparacion:[],faltantes_preparacion:[],cargas_autorizadas:[],recepciones_wms:[],eventos_wms:[],ordenes_transporte:[],constancias_entrega:[],eventos_tms:[],reprogramaciones:[],incidentes_ruta:[],guias_remision:[],acuses_erp:[],facturas_cliente:[],movimientos_banco:[],cobros:[],proveedores:[{id_proveedor:'PR-01',razon_social:'Envases Andinos S.A.C. (sintético)',ruc:'20600000011',estado:'ACTIVO'},{id_proveedor:'PR-02',razon_social:'Acopio Lácteo del Sur S.A.C. (sintético)',ruc:'20600000029',estado:'ACTIVO'}],ordenes_compra:[],recepciones_compra:[],facturas_proveedor:[],pagos_proveedor:[],eventos_fin:[]};
  const sim={};
  const flota=clon(flotaInicial);
  const pedido={id_pedido:uid(),id_cliente:'CLI-1',estado,entregas:entregas||[],lineas:lineas||[],cliente:{razon_social:'La Alameda',direccion:'Av. Prueba 123',distrito:'Comas'},ventana};
  const reservas=[];
  const asg=asignaciones.map((a,i)=>({id_asignacion:i+1,...a}));
  const repo={
    estado:()=>pedido.estado,T,reservasRaw:reservas,lotes,asg,flotaRaw:flota,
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
      if(['eventos_wms','eventos_tms','ordenes_transporte','guias_remision','acuses_erp','eventos_fin'].includes(t)&&fila.clave&&T[t].some(e=>e.clave===fila.clave))throw Object.assign(new Error('duplicado'),{code:'23505'});
      const f={id:uid(),creado_en:new Date(++seq*1000).toISOString(),...clon(fila)};T[t].push(f);return clon(f);
    },
    async actualizar(t,id,cambios){const f=T[t].find(x=>x.id===id);Object.assign(f,clon(cambios));return clon(f);},
    async setEstadoPedido(id,e){pedido.estado=e;},
    async crearLote(l){lotes.push({...l,id_ubicacion:null});},
    async cambiarCalidadLote(id,c){lotes.find(l=>l.id_lote===id).calidad=c;},
    async marcarAsignacion(id,e){asg.find(a=>a.id_asignacion===id).estado=e;},
    async convertirAsignacionEnReserva({id_asignacion,id_lote,cajas}){asg.find(a=>a.id_asignacion===id_asignacion).estado='ELIMINADA';reservas.push({id_lote,cajas});},
    async ubicar(id,u){lotes.find(l=>l.id_lote===id).id_ubicacion=u;},
    // Transporte (imita sql/07 y el descuento del stock físico con su reserva)
    async descontarStock({id_pedido,id_lote,cajas}){
      const l=lotes.find(x=>x.id_lote===id_lote);
      if(!l||l.cajas<cajas)throw Object.assign(new Error('sin stock físico'),{status:409});
      let resto=cajas;
      for(const r of reservas.filter(x=>x.id_lote===id_lote&&x.cajas>0)){const x=Math.min(resto,r.cajas);r.cajas-=x;resto-=x;if(!resto)break;}
      if(resto>0)throw Object.assign(new Error('sin reserva'),{status:409});
      l.cajas-=cajas;
    },
    async flota(){return clon(flota);},
    async viajes(id){return clon(T.ordenes_transporte.filter(x=>x.id_pedido===id));},
    async viajesActivos(){return clon(T.ordenes_transporte.filter(x=>['PLANIFICADO','EN_RUTA','EN_DESTINO','ENTREGA_FALLIDA'].includes(x.estado)));},
    async viaje(id){return clon(T.ordenes_transporte.find(x=>x.id===id))||null;},
    async constancias(id){return clon(T.constancias_entrega.filter(x=>x.id_pedido===id));},
    async reprogramaciones(id){return clon(T.reprogramaciones.filter(x=>x.id_pedido===id));},
    async reprogramacion(id){return clon(T.reprogramaciones.find(x=>x.id===id))||null;},
    async incidentes(id){return clon(T.incidentes_ruta.filter(x=>x.id_pedido===id));},
    async incidente(id){return clon(T.incidentes_ruta.find(x=>x.id===id))||null;},
    async marcarVehiculo(id,e){flota.find(v=>v.id_vehiculo===id).estado=e;},
    async guias(id){return clon(T.guias_remision.filter(x=>x.id_pedido===id));},
    async guia(id){return clon(T.guias_remision.find(x=>x.id===id))||null;},
    async siguienteNumeroGuia(){return T.guias_remision.length+1;},
    async acuses(id){return clon(T.acuses_erp.filter(x=>x.id_pedido===id));},
    async acuse(id){return clon(T.acuses_erp.find(x=>x.id===id))||null;},
    async simulacion(c,d){return c in sim?sim[c]:d;},
    async setSimulacion(c,v){sim[c]=v;},
    async eventosTms(id){return clon(T.eventos_tms.filter(x=>x.id_pedido===id));},
    async eventoTmsPorClave(c){return clon(T.eventos_tms.find(e=>e.clave===c))||null;},
    // Finanzas (imita sql/09 y los métodos genéricos de repoPg)
    async listar(t){return clon(T[t]);},
    async uno(t,id,col='id'){return clon(T[t].find(x=>x[col]===id))||null;},
    async siguienteNumero(t){return T[t].length+1;},
    async eventoFinPorClave(c){return clon(T.eventos_fin.find(e=>e.clave===c))||null;},
    async pedidosConEntrega(){return [...new Set(T.constancias_entrega.map(c=>c.id_pedido))];},
    async facturacion(id){
      if(id!==pedido.id_pedido)return null;
      const ls=pedido.lineas.map(l=>({id_producto:l.id_producto,nombre:l.id_producto,cajas:l.cajas,precio_unitario:precios[l.id_producto]?.precio??100,descuento_pct:precios[l.id_producto]?.desc??0}));
      const sub=Math.round(ls.reduce((t,l)=>t+Math.round(l.precio_unitario*(1-l.descuento_pct/100)*l.cajas*100)/100,0)*100)/100;
      const igv=Math.round(sub*0.18*100)/100;
      return {id_pedido:id,total:total_pedido??Math.round((sub+igv)*100)/100,forma_pago,lineas:ls,cliente:{id_cliente:'CLI-1',razon_social:'La Alameda',ruc:'20100000001'},plazo_dias};
    }
  };
  return {repo,pedido};
}

export const lote=(id_lote,id_producto,cajas,{almacen='ALM-ATE',calidad='LIBERADO',vence='2027-06-01',ubic='A-01'}={})=>({id_lote,id_producto,almacen,cajas,calidad,fecha_vencimiento:vence,id_ubicacion:ubic});
export const UBICACIONES=[{id_ubicacion:'A-01',almacen:'ALM-ATE',capacidad_cajas:600},{id_ubicacion:'A-02',almacen:'ALM-ATE',capacidad_cajas:100},{id_ubicacion:'F-01',almacen:'ALM-FRIO',capacidad_cajas:300}];
