import test from 'node:test';
import assert from 'node:assert/strict';
import {extraerVentana,validarVentana,mencionaHorario,ventanaPendiente,normalizarHora} from '../lib/ventana-recepcion.js';
import {listaPendientes,siguientePaso,preguntaVentana} from '../lib/negociacion.js';

test('Se entiende el horario que dice el cliente, con o sin am/pm',()=>{
  const casos=[['de 9 a 13',['09:00','13:00']],['de 9:00 a 13:00',['09:00','13:00']],['de 9 a 1 pm',['09:00','13:00']],['entre las 10 y las 14',['10:00','14:00']],
    ['desde las 8:30 hasta las 11',['08:30','11:00']],['9-13',['09:00','13:00']],['de 9am a 12pm',['09:00','12:00']],['de 2 a 5',['14:00','17:00']],['de 10 a 2',['10:00','14:00']],
    ['ese día solo puedo de 10 a 12',['10:00','12:00']],['de 10 a 10:30',['10:00','10:30']]];
  for(const [t,[d,h]] of casos)assert.deepEqual(extraerVentana(t),{desde:d,hasta:h},t);
  for(const t of ['sí','mañana','quiero 50 cajas','el 27 de noviembre'])assert.equal(extraerVentana(t),null,t);
  assert.equal(mencionaHorario('ese día solo puedo de 10 a 12'),true);
  assert.equal(mencionaHorario('de 10 a 20 cajas'),false); // sin palabras de horario no se interpreta como ventana
});

test('Reglas del horario: orden, margen mínimo, primera llegada posible y cierre',()=>{
  assert.deepEqual(validarVentana('9','13'),{desde:'09:00',hasta:'13:00'});
  assert.throws(()=>validarVentana('13:00','09:00'),/posterior/);
  assert.throws(()=>validarVentana('10:00','10:30'),/al menos 60 minutos/);
  assert.throws(()=>validarVentana('06:00','07:30'),/primera llegada posible es 08:00/);
  assert.throws(()=>validarVentana('05:00','09:00'),/antes de las 06:00/);
  assert.throws(()=>validarVentana('18:00','21:00'),/después de las 20:00/);
  assert.throws(()=>validarVentana('25:00','26:00'),/horas válidas/);
  assert.equal(normalizarHora('9.30'),'09:30');
});

test('El horario es un paso pendiente solo si sql/08 está instalado y aún no se confirmó',()=>{
  const base={estado:'EN_NEGOCIACION',entregas:[{cajas:1}],entrega_aceptada:true,forma_pago:'CONTADO',direccion_confirmada:true,direccion:'Av. X',distrito:'Ate',items:[],aprobaciones:[]};
  assert.equal(ventanaPendiente({...base}),false);                       // columna inexistente: el flujo no cambia
  assert.equal(ventanaPendiente({...base,ventana_confirmada:true}),false);
  assert.equal(ventanaPendiente({...base,ventana_confirmada:false}),true);
  assert.equal(ventanaPendiente({...base,estado:'CONFIRMADA',ventana_confirmada:false}),false);
  assert.deepEqual(listaPendientes({...base}),[]);
  assert.deepEqual(listaPendientes({...base,ventana_confirmada:false}),['indicar el horario de recepción']);
  assert.match(siguientePaso({...base,ventana_confirmada:false}),/horario.*pueden recibir/i);
  assert.doesNotMatch(siguientePaso({...base,ventana_confirmada:false}),/Confirmas que/);
  const hab={...base,ventana_confirmada:false,ventana_habitual_desde:'09:00',ventana_habitual_hasta:'13:00'};
  assert.match(preguntaVentana(hab),/Confirmas que ese día pueden recibir el pedido de 09:00 a 13:00/);
  assert.deepEqual(listaPendientes({...base,ventana_confirmada:true}),[]);
});
