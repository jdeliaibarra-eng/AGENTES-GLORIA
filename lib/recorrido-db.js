// Repositorio PostgreSQL del recorrido posterior al pedido (las tablas se crean con sql/06). Capa delgada: sin reglas de negocio.
// Las fechas se leen como texto (::text) para que no cambien de día por la zona horaria; los numeric se devuelven como Number.
import {db} from './db.js';
import {falla} from './http.js';

const COLS={
  promesas_entrega:'id,id_pedido,version,tipo,lineas,vigente,motivo,creado_en',
  preparaciones:'id,id_pedido,lineas,registrada_por,creado_en',
  solicitudes_cambio_entrega:'id,id_pedido,propuesta,motivo,estado,aceptada_cliente,comentario,responsable,creado_en,decidido_en',
  guias_remision:'id,id_pedido,numero,fecha::text AS fecha,lineas,estado,transporte,creado_en',
  recepciones:'id,id_pedido,id_guia,fecha::text AS fecha,lineas,constancia,creado_en',
  facturas:'id,id_pedido,numero,fecha::text AS fecha,lineas,subtotal,igv,total,estado,creado_en',
  cuentas_por_cobrar:'id,id_pedido,id_factura,monto,vencimiento::text AS vencimiento,saldo,estado,creado_en',
  cobros:'id,id_pedido,id_cxc,monto,fecha::text AS fecha,medio,creado_en',
  conciliaciones:'id,id_pedido,estado,detalle,creado_en',
  bitacora_eventos:'id,id_pedido,agente,rol,actor,accion,detalle,fecha_sim::text AS fecha_sim,creado_en',
  liberaciones_calidad:'id,id_pedido,id_plan,id_producto,cajas,fecha::text AS fecha,responsable,creado_en'
};
const NUMERICAS=['subtotal','igv','total','monto','saldo'];
const COLUMNA=/^[a-z_]+$/;
const tabla=t=>{if(!Object.hasOwn(COLS,t))throw new Error('Tabla no permitida.');return t;};
const esJson=v=>v!==null&&typeof v==='object'&&!(v instanceof Date);
function normalizar(fila){
  if(!fila)return fila;
  const f={...fila};
  for(const k of NUMERICAS)if(f[k]!==undefined&&f[k]!==null)f[k]=Number(f[k]);
  for(const k of Object.keys(f))if(f[k] instanceof Date)f[k]=f[k].toISOString();
  return f;
}

export function repoPg(cn,{bloquear=true}={}){
  const q=async(sql,vals=[])=>(await cn.query(sql,vals)).rows;
  return {
    async pedido(id){
      const [p]=await q(`SELECT p.id_pedido,p.id_cotizacion,p.id_cliente,p.estado,p.total,p.entregas,p.forma_pago,c.plazo_credito_dias
        FROM pedidos p JOIN clientes c ON c.id_cliente=p.id_cliente WHERE p.id_pedido=$1 ${bloquear?'FOR UPDATE OF p':''}`,[id]);
      if(!p)return null;
      const lineas=(await q(`SELECT d.id_producto,d.cantidad AS cajas,d.precio_unitario,d.descuento_pct FROM cotizacion_detalle d WHERE d.id_cotizacion=$1 ORDER BY d.id_detalle`,[p.id_cotizacion]))
        .map(l=>({id_producto:l.id_producto,cajas:Number(l.cajas),precio_unitario:Number(l.precio_unitario),descuento_pct:Number(l.descuento_pct)}));
      // Datos del cliente y de la dirección de entrega: salen en la guía de remisión y en la factura.
      const [cl]=await q(`SELECT c.razon_social,c.ruc,d.direccion,d.distrito FROM clientes c
        LEFT JOIN cotizaciones z ON z.id_cotizacion=$2 LEFT JOIN direcciones_entrega d ON d.id_direccion=z.id_direccion WHERE c.id_cliente=$1`,[p.id_cliente,p.id_cotizacion]);
      return {...p,total:Number(p.total),plazo_credito_dias:Number(p.plazo_credito_dias||0),entregas:p.entregas||[],lineas,cliente:cl||null};
    },
    async datos(id){
      const leer=async t=>(await q(`SELECT ${COLS[tabla(t)]} FROM ${t} WHERE id_pedido=$1 ORDER BY creado_en,id`,[id])).map(normalizar);
      const [promesas,preparaciones,solicitudes,guias,recepciones,facturas,cxc,cobros,conciliaciones,bitacora,liberaciones]=await Promise.all([
        leer('promesas_entrega'),leer('preparaciones'),leer('solicitudes_cambio_entrega'),leer('guias_remision'),leer('recepciones'),
        leer('facturas'),leer('cuentas_por_cobrar'),leer('cobros'),leer('conciliaciones'),leer('bitacora_eventos'),leer('liberaciones_calidad')]);
      promesas.sort((a,b)=>a.version-b.version);
      return {promesas,preparaciones,solicitudes,guias,recepciones,facturas,cxc,cobros,conciliaciones,bitacora,liberaciones};
    },
    async insertar(t,fila){
      const cols=Object.keys(fila);
      if(!cols.every(c=>COLUMNA.test(c)))throw new Error('Columna no permitida.');
      const ph=cols.map((c,i)=>esJson(fila[c])?`$${i+1}::jsonb`:`$${i+1}`);
      const vals=cols.map(c=>esJson(fila[c])?JSON.stringify(fila[c]):fila[c]);
      const [r]=await q(`INSERT INTO ${tabla(t)}(${cols.join(',')}) VALUES (${ph.join(',')}) RETURNING ${COLS[t]}`,vals);
      return normalizar(r);
    },
    async actualizar(t,id,cambios){
      const cols=Object.keys(cambios);
      if(!cols.length||!cols.every(c=>COLUMNA.test(c)))throw new Error('Columna no permitida.');
      const set=cols.map((c,i)=>esJson(cambios[c])?`${c}=$${i+1}::jsonb`:`${c}=$${i+1}`);
      const vals=cols.map(c=>esJson(cambios[c])?JSON.stringify(cambios[c]):cambios[c]);
      const [r]=await q(`UPDATE ${tabla(t)} SET ${set.join(',')} WHERE id=$${cols.length+1} RETURNING ${COLS[t]}`,[...vals,id]);
      return normalizar(r);
    },
    async setEstadoPedido(id,estado){await q('UPDATE pedidos SET estado=$2 WHERE id_pedido=$1',[id,estado]);},
    // Stock físico reservado al pedido que SIGUE liberado por Calidad y vigente a la fecha de la simulación (un lote bloqueado o vencido no cuenta).
    async reservadoStock(id,hoy){
      return (await q(`SELECT l.id_producto,SUM(r.cajas)::int AS cajas FROM reservas_stock r JOIN stock_lotes l ON l.id_lote=r.id_lote WHERE r.id_pedido=$1 AND l.calidad='LIBERADO' AND l.fecha_vencimiento>$2::date GROUP BY l.id_producto ORDER BY l.id_producto`,[id,hoy]))
        .map(r=>({id_producto:r.id_producto,cajas:Number(r.cajas)}));
    },
    // Lo despachado sale del inventario: primero del stock reservado al pedido (lote por lote) y, si hace falta, de la producción asignada.
    // Mismo criterio que reservadoStock: solo cuentan lotes que SIGUEN liberados por Calidad y vigentes en la fecha, y solo la producción
    // ya LIBERADA por Calidad. Si el inventario no alcanza se aborta (la transacción se revierte): nunca se descuenta lo que no existe.
    // La reserva se libera en la misma cantidad, así el stock libre de otros pedidos no cambia.
    async descontarStock(id,lineas,fecha){
      for(const l of lineas){
        let resto=Number(l.cajas);
        const reservas=await q(`SELECT r.id_reserva,r.id_lote,r.cajas FROM reservas_stock r JOIN stock_lotes s ON s.id_lote=r.id_lote
          WHERE r.id_pedido=$1 AND s.id_producto=$2 AND s.calidad='LIBERADO' AND s.fecha_vencimiento>$3::date ORDER BY r.id_reserva FOR UPDATE OF r`,[id,l.id_producto,fecha]);
        for(const r of reservas){
          if(resto<=0)break;
          const n=Math.min(resto,Number(r.cajas));
          await q('UPDATE stock_lotes SET cajas=cajas-$2,actualizado_en=now() WHERE id_lote=$1',[r.id_lote,n]);
          if(n===Number(r.cajas))await q('DELETE FROM reservas_stock WHERE id_reserva=$1',[r.id_reserva]);
          else await q('UPDATE reservas_stock SET cajas=cajas-$2 WHERE id_reserva=$1',[r.id_reserva,n]);
          resto-=n;
        }
        if(resto>0){
          const asignadas=await q(`SELECT a.id_asignacion,a.id_plan,a.cajas FROM asignaciones_produccion a JOIN plan_produccion p ON p.id_plan=a.id_plan
            WHERE a.id_pedido=$1 AND p.id_producto=$2 AND a.estado='LIBERADA' ORDER BY a.id_asignacion FOR UPDATE OF a`,[id,l.id_producto]);
          for(const a of asignadas){
            if(resto<=0)break;
            const n=Math.min(resto,Number(a.cajas));
            await q('UPDATE plan_produccion SET cajas=cajas-$2 WHERE id_plan=$1',[a.id_plan,n]);
            if(n===Number(a.cajas))await q('DELETE FROM asignaciones_produccion WHERE id_asignacion=$1',[a.id_asignacion]);
            else await q('UPDATE asignaciones_produccion SET cajas=cajas-$2 WHERE id_asignacion=$1',[a.id_asignacion,n]);
            resto-=n;
          }
        }
        if(resto>0)falla(`Inventario insuficiente de ${l.id_producto}: faltan ${resto} cajas de stock liberado o de producción liberada por Calidad.`,409);
      }
    },
    // Deuda vigente del cliente (crédito comprometido): baja cuando se cobra.
    async ajustarDeuda(idCliente,monto){
      await q('UPDATE clientes SET deuda_vigente=GREATEST(0,deuda_vigente+$2) WHERE id_cliente=$1',[idCliente,monto]);
    },
    // Lotes de stock asignados al pedido (de dónde sale cada caja en el picking), con su almacén y estado de calidad.
    async lotesReservados(id){
      return (await q(`SELECT s.id_lote,s.id_producto,s.almacen,s.calidad,s.fecha_vencimiento::text AS fecha_vencimiento,r.cajas FROM reservas_stock r
        JOIN stock_lotes s ON s.id_lote=r.id_lote WHERE r.id_pedido=$1 ORDER BY s.id_producto,s.fecha_vencimiento,s.id_lote`,[id]))
        .map(r=>({id_lote:r.id_lote,id_producto:r.id_producto,almacen:r.almacen,calidad:r.calidad,fecha_vencimiento:r.fecha_vencimiento,cajas:Number(r.cajas)}));
    },
    // Cajas que dependen de producción (orden asignada) y el día en que quedan disponibles.
    // estado: CONDICIONAL (pendiente de Calidad) o LIBERADA (Calidad la liberó y ya puede prepararse y despacharse).
    async produccionAsignada(id){
      return (await q(`SELECT a.id_asignacion,a.id_plan,pl.id_producto,a.cajas,a.estado,pl.fecha_disponibilidad::text AS fecha_disponibilidad
          FROM asignaciones_produccion a JOIN plan_produccion pl ON pl.id_plan=a.id_plan WHERE a.id_pedido=$1 ORDER BY a.id_asignacion`,[id]))
        .map(r=>({id_asignacion:r.id_asignacion,id_plan:r.id_plan,id_producto:r.id_producto,cajas:Number(r.cajas),estado:r.estado,fecha_disponibilidad:r.fecha_disponibilidad}));
    },
    // Calidad (QM) libera las asignaciones de producción indicadas; no cambia ninguna otra tabla comercial.
    async liberarProduccion(id,ids){
      await q(`UPDATE asignaciones_produccion SET estado='LIBERADA' WHERE id_pedido=$1 AND id_asignacion=ANY($2::bigint[])`,[id,ids]);
    }
  };
}

// Cada acción es una sola transacción: o se registra todo (documento, estado y bitácora) o nada.
export async function conRepo(funcion,{lectura=false}={}){
  const cn=await db().connect();
  try{
    await cn.query('BEGIN');
    const r=await funcion(repoPg(cn,{bloquear:!lectura}));
    await cn.query('COMMIT');
    return r;
  }catch(e){try{await cn.query('ROLLBACK');}catch{}throw e;}
  finally{cn.release();}
}
