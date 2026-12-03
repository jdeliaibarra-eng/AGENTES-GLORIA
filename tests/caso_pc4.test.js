import test from 'node:test';
import assert from 'node:assert/strict';
import {ejecutarEnEscenarioPC3} from '../lib/escenario.js';
import {iniciarCasoPC4,ID_PEDIDO_PC4,ID_COTIZACION_PC4} from '../lib/caso-pc4.js';

// Conexión simulada: registra lo que se escribe, sin Supabase.
function conexion({yaExiste=false}={}){
  const log=[];
  return {log,async query(sql,args=[]){
    const s=sql.replace(/\s+/g,' ').trim();log.push({sql:s,args});
    if(s.startsWith('SELECT id_pedido FROM pedidos'))return {rows:yaExiste?[{id_pedido:ID_PEDIDO_PC4}]:[]};
    if(s.startsWith('SELECT * FROM clientes'))return {rows:[{id_cliente:'CLI-LA-001',linea_credito:30000,deuda_vigente:0,plazo_credito_dias:30}]};
    if(s.startsWith('SELECT id_direccion'))return {rows:[{id_direccion:'DIR-LA-001'}]};
    if(s.startsWith('SELECT id_producto,precio'))return {rows:[{id_producto:'PRD-001',precio:60},{id_producto:'PRD-002',precio:58},{id_producto:'PRD-003',precio:62}]};
    if(s.includes('FROM stock_lotes l WHERE'))return {rows:[{id_lote:'LOT-'+args[0],libres:500}]};
    if(s.includes('FROM plan_produccion p WHERE'))return {rows:[{id_plan:'PPPI-EVA-01',libres:20}]};
    return {rows:[]};
  }};
}
const insertos=(cn,tabla)=>cn.log.filter(x=>x.sql.startsWith(`INSERT INTO ${tabla}`));

test('Caso PC4: precarga un pedido confirmado de 360 cajas con la promesa completa del lunes',async()=>{
  const cn=conexion();
  const r=await ejecutarEnEscenarioPC3(true,()=>iniciarCasoPC4({cn}),'2026-12-11'); // día de la parada: viernes
  assert.deepEqual(r,{id_pedido:ID_PEDIDO_PC4,id_cotizacion:ID_COTIZACION_PC4,ya_iniciado:false});
  assert.equal(cn.log[0].sql,'BEGIN');assert.equal(cn.log.at(-1).sql,'COMMIT');
  const cot=insertos(cn,'cotizaciones')[0].args;
  assert.equal(cot[5],25629.6); // 180×60 + 60×58 + 120×62 = S/ 21,720 + IGV
  const entregas=JSON.parse(insertos(cn,'pedidos')[0].args[4]);
  assert.equal(entregas.reduce((t,e)=>t+e.cajas,0),360);
  assert.ok(entregas.every(e=>e.fecha==='2026-12-14')); // todo prometido el lunes
  assert.deepEqual(entregas.filter(e=>e.origen==='PRODUCCION'),[{cajas:20,id_producto:'PRD-002',origen:'PRODUCCION',fecha:'2026-12-14'}]);
  const reservas=insertos(cn,'reservas_stock').map(x=>x.args[2]);
  assert.equal(reservas.reduce((t,n)=>t+n,0),340); // stock físico liberado
  assert.equal(insertos(cn,'asignaciones_produccion')[0].sql.includes(',20)'),true); // las 20 cajas dependen de OP-EVA-1711
  assert.ok(cn.log.some(x=>x.sql.startsWith('UPDATE clientes SET deuda_vigente=deuda_vigente+')&&x.args[1]===25629.6));
});

test('Caso PC4: es idempotente y solo existe dentro del escenario',async()=>{
  const cn=conexion({yaExiste:true});
  const r=await ejecutarEnEscenarioPC3(true,()=>iniciarCasoPC4({cn}),'2026-12-11');
  assert.equal(r.ya_iniciado,true);assert.equal(insertos(cn,'pedidos').length,0); // no duplica el pedido
  await assert.rejects(()=>iniciarCasoPC4({cn:conexion()}),/Caso PC4/);
});
