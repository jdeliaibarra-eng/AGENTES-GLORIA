// Repositorio PostgreSQL del almacén (las tablas se crean con sql/06). Capa delgada: sin reglas de negocio.
// Las fechas se leen como texto (::text) para que no cambien de día por la zona horaria.
import {db} from './db.js';
import {falla} from './http.js';

const COLS={
  ordenes_preparacion:'id,numero,id_pedido,version,clave,estado,lineas,tareas,destino,fecha_prometida::text AS fecha_prometida,fecha::text AS fecha,creado_en',
  confirmaciones_preparacion:'id,id_orden,id_pedido,lineas,registrada_por,fecha::text AS fecha,creado_en',
  faltantes_preparacion:'id,id_orden,id_pedido,lineas,recomendacion,prioridad,plazo::text AS plazo,responsable,estado,opcion,nueva_fecha::text AS nueva_fecha,comentario,decidido_por,creado_en,decidido_en,resuelto_en',
  cargas_autorizadas:'id,numero,id_pedido,id_orden,lineas,estado,fecha::text AS fecha,creado_en',
  recepciones_wms:'id,id_pedido,id_asignacion,id_plan,id_lote,id_producto,cajas,fecha_vencimiento::text AS fecha_vencimiento,estado_calidad,registrada_por,fecha::text AS fecha,creado_en',
  eventos_wms:'id,id_pedido,id_orden,tipo,origen,destino,version,estado,resultado,actor,detalle,clave,fecha_sim::text AS fecha_sim,creado_en',
  // Tablas del TMS (sql/07). Se usan solo desde Transporte; el almacén no las lee.
  ordenes_transporte:'id,numero,id_pedido,id_carga,requisito,clave,version,estado,lineas,cajas,destino,fecha_prometida::text AS fecha_prometida,fecha_vigente::text AS fecha_vigente,id_vehiculo,conductor,ventana,hora_salida,hora_llegada_estimada,id_viaje_origen,fecha::text AS fecha,creado_en',
  constancias_entrega:'id,id_orden,id_pedido,receptor,lineas,observacion,hora,numero_guia,fecha::text AS fecha,completa,a_tiempo,cumple_promesa_vigente,cumple_pedido_original,registrada_por,creado_en',
  reprogramaciones:'id,id_pedido,id_orden,origen,fecha_anterior::text AS fecha_anterior,nueva_fecha::text AS nueva_fecha,motivo,estado,comentario,decidido_por,creado_en,decidido_en,aplicado_en',
  incidentes_ruta:'id,id_pedido,id_orden,tipo,descripcion,demora_min,inoperable,hora,eta_prevista,sin_estimacion,ubicacion,estado,opcion,id_vehiculo_reemplazo,eta_nueva,comentario,decidido_por,creado_en,decidido_en',
  guias_remision:'id,numero,id_orden,id_pedido,id_carga,numero_viaje,numero_carga,numero_orden_preparacion,remitente,destinatario,punto_partida,vehiculo,conductor,fecha_traslado::text AS fecha_traslado,hora_salida,lineas,cajas,estado,creado_en',
  acuses_erp:'id,id_pedido,id_orden,tipo,clave,estado,intentos,detalle,evidencia,resuelto_por,creado_en,ultimo_intento,resuelto_en',
  eventos_tms:'id,id_pedido,id_orden,tipo,origen,destino,version,estado,resultado,actor,detalle,clave,fecha_sim::text AS fecha_sim,creado_en',
  // Tablas de Finanzas (sql/09). Los importes son numeric: se normalizan a número al leerlos.
  facturas_cliente:'id,numero,id_pedido,id_cliente,razon_social,ruc,lineas,subtotal,igv,total,saldo,moneda,forma_pago,condicion,constancias,guias,fecha_emision::text AS fecha_emision,fecha_vencimiento::text AS fecha_vencimiento,estado,emitida_por,creado_en',
  movimientos_banco:'id,referencia,tipo,fecha::text AS fecha,importe,contraparte,ruc,glosa,estado,id_cobro,id_pago,creado_en,aplicado_en',
  cobros:'id,numero,id_factura,id_pedido,id_movimiento,importe,fecha::text AS fecha,aplicado_por,creado_en',
  proveedores:'id_proveedor,razon_social,ruc,estado',
  ordenes_compra:'id,numero,id_proveedor,id_pedido,lineas,total,estado,fecha::text AS fecha,creada_por,creado_en',
  recepciones_compra:'id,numero,id_oc,lineas,observacion,fecha::text AS fecha,recibida_por,creado_en',
  facturas_proveedor:'id,numero,id_proveedor,id_oc,lineas,subtotal,igv,total,saldo,fecha_emision::text AS fecha_emision,fecha_vencimiento::text AS fecha_vencimiento,estado,cotejo,corrige,motivo,revisada_por,registrada_por,creado_en,actualizado_en',
  pagos_proveedor:'id,numero,id_factura,id_movimiento,importe,fecha::text AS fecha,autorizado_por,creado_en',
  eventos_fin:'id,id_pedido,referencia,tipo,origen,destino,estado,resultado,actor,detalle,clave,fecha_sim::text AS fecha_sim,creado_en'
};
const COLUMNA=/^[a-z_]+$/;
const tabla=t=>{if(!Object.hasOwn(COLS,t))throw new Error('Tabla no permitida.');return t;};
const esJson=v=>v!==null&&typeof v==='object'&&!(v instanceof Date);
const NUM=['cajas','version','id_asignacion','capacidad_cajas','demora_min','intentos','subtotal','igv','total','saldo','importe'];
function normalizar(fila){
  if(!fila)return fila;
  const f={...fila};
  for(const k of NUM)if(f[k]!==undefined&&f[k]!==null)f[k]=Number(f[k]);
  for(const k of Object.keys(f))if(f[k] instanceof Date)f[k]=f[k].toISOString();
  return f;
}
const SELECT_LOTE=`SELECT l.id_lote,l.id_producto,l.almacen,l.cajas,l.calidad,l.fecha_vencimiento::text AS fecha_vencimiento,u.id_ubicacion
  FROM stock_lotes l LEFT JOIN ubicaciones_lote u ON u.id_lote=l.id_lote`;

export function repoPg(cn,{bloquear=true}={}){
  const q=async(sql,vals=[])=>(await cn.query(sql,vals)).rows;
  const lock=bloquear?'FOR UPDATE':'';
  return {
    async pedido(id){
      const [p]=await q(`SELECT p.id_pedido,p.id_cotizacion,p.id_cliente,p.estado,p.entregas FROM pedidos p WHERE p.id_pedido=$1 ${lock}`,[id]);
      if(!p)return null;
      const lineas=(await q('SELECT d.id_producto,d.cantidad AS cajas FROM cotizacion_detalle d WHERE d.id_cotizacion=$1 ORDER BY d.id_detalle',[p.id_cotizacion]))
        .map(l=>({id_producto:l.id_producto,cajas:Number(l.cajas)}));
      const [cl]=await q(`SELECT c.razon_social,c.ruc,d.direccion,d.distrito,to_jsonb(z)->>'ventana_desde' AS ventana_desde,to_jsonb(z)->>'ventana_hasta' AS ventana_hasta FROM clientes c
        LEFT JOIN cotizaciones z ON z.id_cotizacion=$2 LEFT JOIN direcciones_entrega d ON d.id_direccion=z.id_direccion WHERE c.id_cliente=$1`,[p.id_cliente,p.id_cotizacion]);
      const {ventana_desde:vd,ventana_hasta:vh,...cliente}=cl||{};
      // Horario en que el cliente dijo que puede recibir (lo captura el Agente Comercial); null si no lo informó.
      return {id_pedido:p.id_pedido,id_cliente:p.id_cliente,estado:p.estado,entregas:p.entregas||[],lineas,cliente:cl?cliente:null,ventana:vd&&vh?{desde:vd,hasta:vh}:null};
    },
    async datos(id){
      const leer=async t=>(await q(`SELECT ${COLS[tabla(t)]} FROM ${t} WHERE id_pedido=$1 ORDER BY creado_en,id`,[id])).map(normalizar);
      return {ordenes:await leer('ordenes_preparacion'),confirmaciones:await leer('confirmaciones_preparacion'),faltantes:await leer('faltantes_preparacion'),
        cargas:await leer('cargas_autorizadas'),recepciones:await leer('recepciones_wms'),eventos:await leer('eventos_wms')};
    },
    // Stock reservado al pedido, agregado por lote (un lote puede tener varias filas de reserva).
    async reservas(id){
      return (await q(`SELECT s.id_lote,s.id_producto,s.almacen,s.calidad,s.fecha_vencimiento::text AS fecha_vencimiento,SUM(r.cajas)::int AS cajas
        FROM reservas_stock r JOIN stock_lotes s ON s.id_lote=r.id_lote WHERE r.id_pedido=$1
        GROUP BY s.id_lote,s.id_producto,s.almacen,s.calidad,s.fecha_vencimiento ORDER BY s.id_producto,s.fecha_vencimiento,s.id_lote`,[id]))
        .map(normalizar);
    },
    // Cajas del pedido que dependen de producción: CONDICIONAL (aún no recibidas) o RECIBIDA (en inspección).
    async produccion(id){
      return (await q(`SELECT a.id_asignacion,a.id_plan,pl.id_producto,pr.tipo,a.cajas,a.estado,pl.fecha_disponibilidad::text AS fecha_disponibilidad
        FROM asignaciones_produccion a JOIN plan_produccion pl ON pl.id_plan=a.id_plan JOIN productos pr ON pr.id_producto=pl.id_producto
        WHERE a.id_pedido=$1 ORDER BY a.id_asignacion`,[id])).map(normalizar);
    },
    async inventario(){
      const lotes=(await q(`${SELECT_LOTE} ORDER BY l.id_producto,l.fecha_vencimiento,l.id_lote`)).map(normalizar);
      const ubicaciones=(await q('SELECT id_ubicacion,almacen,capacidad_cajas FROM ubicaciones ORDER BY id_ubicacion')).map(u=>({...u,capacidad_cajas:Number(u.capacidad_cajas)}));
      return {lotes,ubicaciones};
    },
    async lote(id){const [l]=await q(`${SELECT_LOTE} WHERE l.id_lote=$1 ${bloquear?'FOR UPDATE OF l':''}`,[id]);return normalizar(l)||null;},
    async orden(id){const [o]=await q(`SELECT ${COLS.ordenes_preparacion} FROM ordenes_preparacion WHERE id=$1 ${lock}`,[id]);return normalizar(o)||null;},
    async faltante(id){const [f]=await q(`SELECT ${COLS.faltantes_preparacion} FROM faltantes_preparacion WHERE id=$1 ${lock}`,[id]);return normalizar(f)||null;},
    async recepcionDeLote(id){const [r]=await q(`SELECT ${COLS.recepciones_wms} FROM recepciones_wms WHERE id_lote=$1`,[id]);return normalizar(r)||null;},
    async eventoPorClave(clave){const [e]=await q(`SELECT ${COLS.eventos_wms} FROM eventos_wms WHERE clave=$1`,[clave]);return normalizar(e)||null;},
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
    // Salida física: baja el stock del lote y la reserva del pedido en la misma cantidad (la disponibilidad de los demás no cambia).
    async descontarStock({id_pedido,id_lote,cajas}){
      const r=await q('UPDATE stock_lotes SET cajas=cajas-$2,actualizado_en=now() WHERE id_lote=$1 AND cajas>=$2 RETURNING id_lote',[id_lote,cajas]);
      if(!r.length)falla(`El lote ${id_lote} no tiene ${cajas} cajas físicas para la salida.`,409);
      let resto=cajas;
      for(const f of await q('SELECT id_reserva,cajas FROM reservas_stock WHERE id_pedido=$1 AND id_lote=$2 AND cajas>0 ORDER BY id_reserva FOR UPDATE',[id_pedido,id_lote])){
        if(resto<=0)break;
        const x=Math.min(resto,Number(f.cajas));
        // La tabla exige cajas>0: una reserva que se agota se elimina en vez de quedar en cero.
        if(x===Number(f.cajas))await q('DELETE FROM reservas_stock WHERE id_reserva=$1',[f.id_reserva]);
        else await q('UPDATE reservas_stock SET cajas=cajas-$2 WHERE id_reserva=$1',[f.id_reserva,x]);
        resto-=x;
      }
      if(resto>0)falla(`El pedido no tiene ${cajas} cajas reservadas en el lote ${id_lote}.`,409);
    },
    async flota(){return (await q('SELECT id_vehiculo,placa,tipo,capacidad_cajas,conductor,estado FROM vehiculos ORDER BY id_vehiculo')).map(normalizar);},
    async viajes(id){return (await q(`SELECT ${COLS.ordenes_transporte} FROM ordenes_transporte WHERE id_pedido=$1 ORDER BY creado_en,numero`,[id])).map(normalizar);},
    async viajesActivos(){return (await q(`SELECT ${COLS.ordenes_transporte} FROM ordenes_transporte WHERE estado IN ('PLANIFICADO','EN_RUTA','EN_DESTINO','ENTREGA_FALLIDA')`)).map(normalizar);},
    async viaje(id){const [o]=await q(`SELECT ${COLS.ordenes_transporte} FROM ordenes_transporte WHERE id=$1 ${lock}`,[id]);return normalizar(o)||null;},
    async constancias(id){return (await q(`SELECT ${COLS.constancias_entrega} FROM constancias_entrega WHERE id_pedido=$1 ORDER BY creado_en`,[id])).map(normalizar);},
    async reprogramaciones(id){return (await q(`SELECT ${COLS.reprogramaciones} FROM reprogramaciones WHERE id_pedido=$1 ORDER BY creado_en,id`,[id])).map(normalizar);},
    async reprogramacion(id){const [r]=await q(`SELECT ${COLS.reprogramaciones} FROM reprogramaciones WHERE id=$1 ${lock}`,[id]);return normalizar(r)||null;},
    async incidentes(id){return (await q(`SELECT ${COLS.incidentes_ruta} FROM incidentes_ruta WHERE id_pedido=$1 ORDER BY creado_en,id`,[id])).map(normalizar);},
    async incidente(id){const [r]=await q(`SELECT ${COLS.incidentes_ruta} FROM incidentes_ruta WHERE id=$1 ${lock}`,[id]);return normalizar(r)||null;},
    async marcarVehiculo(id,estado){await q('UPDATE vehiculos SET estado=$2 WHERE id_vehiculo=$1',[id,estado]);},
    async guias(id){return (await q(`SELECT ${COLS.guias_remision} FROM guias_remision WHERE id_pedido=$1 ORDER BY creado_en,numero`,[id])).map(normalizar);},
    async guia(id){const [g]=await q(`SELECT ${COLS.guias_remision} FROM guias_remision WHERE id=$1 ${lock}`,[id]);return normalizar(g)||null;},
    async siguienteNumeroGuia(){const [r]=await q('SELECT COUNT(*)::int+1 AS n FROM guias_remision');return Number(r.n);},
    async acuses(id){return (await q(`SELECT ${COLS.acuses_erp} FROM acuses_erp WHERE id_pedido=$1 ORDER BY creado_en,id`,[id])).map(normalizar);},
    async acuse(id){const [r]=await q(`SELECT ${COLS.acuses_erp} FROM acuses_erp WHERE id=$1 ${lock}`,[id]);return normalizar(r)||null;},
    async simulacion(clave,porDefecto){const [r]=await q('SELECT valor FROM simulacion_tms WHERE clave=$1',[clave]);return r?r.valor:porDefecto;},
    async setSimulacion(clave,valor){await q('INSERT INTO simulacion_tms(clave,valor) VALUES($1,$2) ON CONFLICT (clave) DO UPDATE SET valor=EXCLUDED.valor',[clave,valor]);},
    async eventosTms(id){return (await q(`SELECT ${COLS.eventos_tms} FROM eventos_tms WHERE id_pedido=$1 ORDER BY creado_en,id`,[id])).map(normalizar);},
    async eventoTmsPorClave(clave){const [e]=await q(`SELECT ${COLS.eventos_tms} FROM eventos_tms WHERE clave=$1`,[clave]);return normalizar(e)||null;},
    // Finanzas (sql/09): lectura y alta genéricas; las reglas viven en lib/finanzas.js.
    async listar(t,orden='creado_en,id'){return (await q(`SELECT ${COLS[tabla(t)]} FROM ${t} ORDER BY ${orden}`)).map(normalizar);},
    async uno(t,id,col='id'){if(!/^(id|id_proveedor)$/.test(col))throw new Error('Columna no permitida.');const [r]=await q(`SELECT ${COLS[tabla(t)]} FROM ${t} WHERE ${col}=$1 ${lock}`,[id]);return normalizar(r)||null;},
    async siguienteNumero(t){const [r]=await q(`SELECT COUNT(*)::int+1 AS n FROM ${tabla(t)}`);return Number(r.n);},
    async eventoFinPorClave(clave){const [e]=await q(`SELECT ${COLS.eventos_fin} FROM eventos_fin WHERE clave=$1`,[clave]);return normalizar(e)||null;},
    async pedidosConEntrega(){return (await q('SELECT DISTINCT id_pedido FROM constancias_entrega')).map(r=>r.id_pedido);},
    // Lo que Finanzas necesita para facturar un pedido: líneas con su precio y descuento, la forma de pago y el cliente.
    async facturacion(id){
      const [p]=await q('SELECT p.id_pedido,p.total,p.forma_pago,p.id_cotizacion,p.id_cliente FROM pedidos p WHERE p.id_pedido=$1',[id]);
      if(!p)return null;
      const lineas=(await q(`SELECT d.id_producto,pr.nombre,d.cantidad AS cajas,d.precio_unitario,d.descuento_pct FROM cotizacion_detalle d
        JOIN productos pr ON pr.id_producto=d.id_producto WHERE d.id_cotizacion=$1 ORDER BY d.id_detalle`,[p.id_cotizacion]))
        .map(l=>({id_producto:l.id_producto,nombre:l.nombre,cajas:Number(l.cajas),precio_unitario:Number(l.precio_unitario),descuento_pct:Number(l.descuento_pct)}));
      const [c]=await q('SELECT id_cliente,razon_social,ruc,plazo_credito_dias FROM clientes WHERE id_cliente=$1',[p.id_cliente]);
      return {id_pedido:p.id_pedido,total:Number(p.total),forma_pago:p.forma_pago,lineas,cliente:{id_cliente:c.id_cliente,razon_social:c.razon_social,ruc:c.ruc},plazo_dias:Number(c.plazo_credito_dias)};
    },
    async crearLote(l){
      await q('INSERT INTO stock_lotes(id_lote,id_producto,almacen,cajas,calidad,fecha_vencimiento) VALUES($1,$2,$3,$4,$5,$6::date)',[l.id_lote,l.id_producto,l.almacen,l.cajas,l.calidad,l.fecha_vencimiento]);
    },
    async cambiarCalidadLote(id,calidad){await q('UPDATE stock_lotes SET calidad=$2,actualizado_en=now() WHERE id_lote=$1',[id,calidad]);},
    async marcarAsignacion(id,estado){await q('UPDATE asignaciones_produccion SET estado=$2 WHERE id_asignacion=$1',[id,estado]);},
    // La producción liberada deja de ser plan y pasa a ser stock reservado al pedido (la disponibilidad de los demás no cambia).
    async convertirAsignacionEnReserva({id_asignacion,id_pedido,id_lote,id_plan,cajas}){
      const r=await q('UPDATE plan_produccion SET cajas=cajas-$2 WHERE id_plan=$1 AND cajas>=$2 RETURNING id_plan',[id_plan,cajas]);
      if(!r.length)falla('El plan de producción no tiene cajas suficientes para convertir la asignación.',409);
      await q('DELETE FROM asignaciones_produccion WHERE id_asignacion=$1',[id_asignacion]);
      await q('INSERT INTO reservas_stock(id_pedido,id_lote,cajas) VALUES($1,$2,$3)',[id_pedido,id_lote,cajas]);
    },
    async ubicar(id_lote,id_ubicacion,por){
      await q(`INSERT INTO ubicaciones_lote(id_lote,id_ubicacion,ubicado_por) VALUES($1,$2,$3)
        ON CONFLICT (id_lote) DO UPDATE SET id_ubicacion=EXCLUDED.id_ubicacion,ubicado_por=EXCLUDED.ubicado_por,creado_en=clock_timestamp()`,[id_lote,id_ubicacion,por]);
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
  }catch(e){
    try{await cn.query('ROLLBACK');}catch{}
    if(e?.code==='23505')falla('Esa operación ya fue registrada (evento duplicado).',409);
    throw e;
  }
  finally{cn.release();}
}
