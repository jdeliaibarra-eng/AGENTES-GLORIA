// Precarga del caso PC4 (botón «Iniciar caso PC4»): un pedido YA CONFIRMADO de La Alameda por 360 cajas, prometido
// completo para el primer día de entrega del caso, con el mismo stock de la PC3. Así la demo arranca en el almacén y no
// repite la negociación de la PC3. Los datos son sintéticos; las fechas salen del reloj del escenario (días hábiles, sin feriados).
// La parte de 20 cajas de evaporada está asignada a la orden OP-EVA-1711, cuya disponibilidad la retrasó la parada de la cerradora.
import {db} from './db.js';
import {falla} from './http.js';
import {esEscenarioPC3,primeraEntregaPC3} from './escenario.js';
import {fechaLimaHoy,sumarDias} from './rules.js';
import {montoDocumento} from './postpedido.js';

export const ID_COTIZACION_PC4='4c0a1a1a-0000-4000-8000-000000000360';
export const ID_PEDIDO_PC4='4c0a1a1a-0000-4000-8000-000000036000';
const CLIENTE='CLI-LA-001';
export const LINEAS_PC4=[{id:'PRD-001',cajas:180},{id:'PRD-002',cajas:60},{id:'PRD-003',cajas:120}];

// cn: conexión transaccional (se inyecta en las pruebas; en producción se abre una).
export async function iniciarCasoPC4({cn=null}={}){
  if(!esEscenarioPC3())falla('El caso PC4 solo se inicia desde «Caso PC4 · 360 cajas».');
  const propia=!cn;
  const conexion=cn||await db().connect();
  try{
    await conexion.query('BEGIN');
    const ya=(await conexion.query('SELECT id_pedido FROM pedidos WHERE id_pedido=$1',[ID_PEDIDO_PC4])).rows[0];
    if(ya){await conexion.query('COMMIT');return {id_pedido:ID_PEDIDO_PC4,id_cotizacion:ID_COTIZACION_PC4,ya_iniciado:true};}

    const cliente=(await conexion.query('SELECT * FROM clientes WHERE id_cliente=$1 FOR UPDATE',[CLIENTE])).rows[0];
    if(!cliente)falla('No existe el cliente del caso (La Alameda).',404);
    const direccion=(await conexion.query('SELECT id_direccion FROM direcciones_entrega WHERE id_cliente=$1 ORDER BY principal DESC LIMIT 1',[CLIENTE])).rows[0];
    const productos=(await conexion.query('SELECT id_producto,precio FROM productos WHERE id_producto=ANY($1::text[])',[LINEAS_PC4.map(l=>l.id)])).rows;
    const precio=id=>Number(productos.find(p=>p.id_producto===id)?.precio);
    if(LINEAS_PC4.some(l=>!(precio(l.id)>0)))falla('Faltan productos del caso en el catálogo.',404);
    const monto=montoDocumento(LINEAS_PC4.map(l=>({id_producto:l.id,cajas:l.cajas,precio_unitario:precio(l.id),descuento_pct:0})));
    if(Number(cliente.linea_credito)-Number(cliente.deuda_vigente)<monto.total)falla('El cliente del caso no tiene crédito suficiente para este pedido.');

    const hoy=fechaLimaHoy(),lunes=primeraEntregaPC3();
    // Reparto de la promesa: todo el pedido el mismo día; 40 de evaporada salen de stock y 20 de la producción asignada.
    const entregas=[
      {cajas:180,id_producto:'PRD-001',origen:'STOCK',fecha:lunes},
      {cajas:40,id_producto:'PRD-002',origen:'STOCK',fecha:lunes},
      {cajas:20,id_producto:'PRD-002',origen:'PRODUCCION',fecha:lunes},
      {cajas:120,id_producto:'PRD-003',origen:'STOCK',fecha:lunes}
    ];
    await conexion.query(`INSERT INTO cotizaciones(id_cotizacion,id_cliente,id_direccion,direccion_confirmada,id_producto,cantidad,version,descuento_pct,subtotal,igv,total,forma_pago,entregas,entrega_aceptada,estado,fecha_emision)
      VALUES($1,$2,$3,true,'PRD-001',360,1,0,$4,$5,$6,'CREDITO',$7::jsonb,true,'CONFIRMADA',$8)`,
      [ID_COTIZACION_PC4,CLIENTE,direccion?.id_direccion||null,monto.subtotal,monto.igv,monto.total,JSON.stringify(entregas),hoy]);
    for(const l of monto.lineas)await conexion.query('INSERT INTO cotizacion_detalle(id_cotizacion,id_producto,cantidad,precio_unitario,descuento_pct,subtotal) VALUES($1,$2,$3,$4,0,$5)',[ID_COTIZACION_PC4,l.id_producto,l.cajas,l.precio_unitario,l.subtotal]);
    await conexion.query('INSERT INTO historial_cotizaciones(id_cotizacion,version,motivo,instantanea) VALUES($1,1,$2,$3::jsonb)',
      [ID_COTIZACION_PC4,'Cotización confirmada con entrega completa (caso PC4 precargado)',JSON.stringify({total:monto.total,lineas:monto.lineas,entregas})]);
    await conexion.query(`INSERT INTO pedidos(id_pedido,id_cotizacion,id_cliente,estado,total,entregas,forma_pago) VALUES($1,$2,$3,'PROGRAMADO_CONDICIONAL',$4,$5::jsonb,'CREDITO')`,
      [ID_PEDIDO_PC4,ID_COTIZACION_PC4,CLIENTE,monto.total,JSON.stringify(entregas)]);
    for(const [i,e] of entregas.entries())await conexion.query('INSERT INTO entregas(id_pedido,id_producto,numero_parte,cajas,fecha_propuesta,origen,estado) VALUES($1,$2,$3,$4,$5,$6,$7)',
      [ID_PEDIDO_PC4,e.id_producto,i+1,e.cajas,e.fecha,e.origen,e.origen==='PRODUCCION'?'PROGRAMADA_CONDICIONAL':'PROPUESTA_DESPACHO']);
    await conexion.query('INSERT INTO pagos(id_pedido,tipo,monto,fecha_vencimiento) VALUES($1,$2,$3,$4)',[ID_PEDIDO_PC4,'CREDITO',monto.total,sumarDias(hoy,Number(cliente.plazo_credito_dias||30))]);
    await conexion.query('UPDATE clientes SET deuda_vigente=deuda_vigente+$2 WHERE id_cliente=$1',[CLIENTE,monto.total]);

    // Stock físico liberado reservado al pedido (FIFO por vencimiento) y 20 cajas de la orden de producción.
    const hoyIso=hoy;
    for(const e of entregas.filter(x=>x.origen==='STOCK')){
      let resto=e.cajas;
      const lotes=(await conexion.query(`SELECT l.id_lote,l.cajas-COALESCE((SELECT SUM(r.cajas) FROM reservas_stock r WHERE r.id_lote=l.id_lote),0) AS libres
        FROM stock_lotes l WHERE l.id_producto=$1 AND l.calidad='LIBERADO' AND l.fecha_vencimiento>$2::date ORDER BY l.fecha_vencimiento FOR UPDATE`,[e.id_producto,hoyIso])).rows;
      for(const l of lotes){
        const n=Math.min(resto,Number(l.libres));
        if(n>0){await conexion.query('INSERT INTO reservas_stock(id_pedido,id_lote,cajas) VALUES($1,$2,$3)',[ID_PEDIDO_PC4,l.id_lote,n]);resto-=n;}
        if(!resto)break;
      }
      if(resto)falla(`No hay stock liberado suficiente de ${e.id_producto} para el caso.`);
    }
    const plan=(await conexion.query(`SELECT p.id_plan,p.cajas-COALESCE((SELECT SUM(a.cajas) FROM asignaciones_produccion a WHERE a.id_plan=p.id_plan),0) AS libres
      FROM plan_produccion p WHERE p.id_producto='PRD-002' AND p.estado='PROGRAMADO' ORDER BY p.fecha_disponibilidad FOR UPDATE`)).rows.find(p=>Number(p.libres)>=20);
    if(!plan)falla('No hay producción programada de evaporada para las 20 cajas del caso.');
    await conexion.query('INSERT INTO asignaciones_produccion(id_pedido,id_plan,cajas) VALUES($1,$2,20)',[ID_PEDIDO_PC4,plan.id_plan]);
    await conexion.query('COMMIT');
    return {id_pedido:ID_PEDIDO_PC4,id_cotizacion:ID_COTIZACION_PC4,ya_iniciado:false};
  }catch(e){try{await conexion.query('ROLLBACK');}catch{}throw e;}
  finally{if(propia)conexion.release();}
}
