// Repositorio en memoria para probar el recorrido sin base de datos. Imita lo que garantiza PostgreSQL en sql/06:
// la promesa original no se puede reescribir y la bitácora solo admite altas.
const TABLAS=['promesas_entrega','preparaciones','solicitudes_cambio_entrega','guias_remision','recepciones','facturas','cuentas_por_cobrar','cobros','conciliaciones','bitacora_eventos','liberaciones_calidad'];
const clonar=x=>JSON.parse(JSON.stringify(x));
const valido=(r,fecha)=>(r.calidad||'LIBERADO')==='LIBERADO'&&(!r.vence||!fecha||r.vence>fecha);

export function repoMemoria({pedido,reservado=[],produccion:asignada=[]}){
  // La producción nace CONDICIONAL (pendiente de Calidad); solo la LIBERADA puede prepararse y despacharse.
  const produccion=asignada.map(p=>({id_asignacion:'ASIG-'+p.id_producto,id_plan:'PLAN-'+p.id_producto,estado:'CONDICIONAL',...p}));
  const t=Object.fromEntries(TABLAS.map(n=>[n,[]]));
  let n=0;
  const inventario={salidas:[],deuda:0};
  return {
    pedidoActual:pedido,tablas:t,inventario,lotes:reservado,
    // Igual que en PostgreSQL: lo despachado consume primero la reserva de stock y luego la producción asignada.
    // Mismo criterio que PostgreSQL: solo lotes liberados y vigentes en la fecha, y solo producción liberada; si no alcanza, falla.
    async descontarStock(id,lineas,fecha){
      for(const l of lineas){
        let resto=l.cajas;
        const validas=[...reservado.filter(r=>valido(r,fecha)),...produccion.filter(p=>p.estado==='LIBERADA')];
        for(const r of validas.filter(x=>x.id_producto===l.id_producto)){
          const u=Math.min(resto,r.cajas);r.cajas-=u;resto-=u;
        }
        if(resto>0)throw new Error(`Inventario insuficiente de ${l.id_producto}: faltan ${resto} cajas`);
        inventario.salidas.push({...l});
      }
      for(const lista of [reservado,produccion])for(let i=lista.length-1;i>=0;i--)if(lista[i].cajas<=0)lista.splice(i,1);
    },
    // Lotes asignados al pedido (picking): por defecto un lote por producto en el Almacén Central.
    async lotesReservados(){return clonar(reservado.map(r=>({id_lote:r.id_lote||'LOT-'+r.id_producto,id_producto:r.id_producto,almacen:r.almacen||'Almacén Central',calidad:r.calidad||'LIBERADO',fecha_vencimiento:r.vence||'2027-06-30',cajas:r.cajas})));},
    async ajustarDeuda(idCliente,monto){inventario.deuda=Math.round((inventario.deuda+monto)*100)/100;},
    async pedido(id){return id===pedido.id_pedido?clonar(pedido):null;},
    async datos(){
      return {preparaciones:clonar(t.preparaciones),promesas:clonar(t.promesas_entrega),solicitudes:clonar(t.solicitudes_cambio_entrega),
        guias:clonar(t.guias_remision),recepciones:clonar(t.recepciones),facturas:clonar(t.facturas),cxc:clonar(t.cuentas_por_cobrar),
        cobros:clonar(t.cobros),conciliaciones:clonar(t.conciliaciones),bitacora:clonar(t.bitacora_eventos),liberaciones:clonar(t.liberaciones_calidad)};
    },
    async insertar(tabla,fila){const f=clonar({id:`${tabla}-${++n}`,...fila});t[tabla].push(f);return clonar(f);},
    async actualizar(tabla,id,cambios){
      if(tabla==='bitacora_eventos')throw new Error('La bitácora es de solo lectura');
      const f=t[tabla].find(x=>x.id===id);
      if(tabla==='promesas_entrega'&&f.tipo==='ORIGINAL'&&('lineas' in cambios||'tipo' in cambios))throw new Error('La promesa original está congelada');
      Object.assign(f,clonar(cambios));return clonar(f);
    },
    async setEstadoPedido(id,estado){pedido.estado=estado;},
    // Un lote cuenta solo si sigue liberado por Calidad y vigente en la fecha (por defecto liberado y sin vencimiento).
    async reservadoStock(id,fecha){return clonar(reservado.filter(r=>valido(r,fecha)));},
    async produccionAsignada(){return clonar(produccion);},
    async liberarProduccion(id,ids){for(const p of produccion)if(ids.includes(p.id_asignacion))p.estado='LIBERADA';}
  };
}
