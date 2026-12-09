import test from 'node:test';
import assert from 'node:assert/strict';
import {ubicarDestino,rutaPorCalles} from '../lib/ruta.js';

const resp=(cuerpo,ok=true,status=200)=>async()=>({ok,status,json:async()=>cuerpo});

test('Ubica el destino por dirección y, si no aparece, por distrito',async()=>{
  const consultas=[];
  const fetchFn=async(url)=>{consultas.push(decodeURIComponent(url));return {ok:true,json:async()=>consultas.length===1?[]:[{lat:'-12.0433',lon:'-76.9733'}]};};
  const d=await ubicarDestino({direccion:'Av. Ejemplo 2450',distrito:'Ate'},{fetchFn});
  assert.equal(d.nivel,'DISTRITO');assert.equal(d.lat,-12.0433);assert.equal(d.lng,-76.9733);
  assert.match(consultas[0],/Av\. Ejemplo 2450, Ate, Lima, Perú/);assert.match(consultas[1],/q=Ate, Lima, Perú/);
  const d2=await ubicarDestino({direccion:'Av. Real 1',distrito:'Ate'},{fetchFn:resp([{lat:'-12.05',lon:'-76.95'}])});
  assert.equal(d2.nivel,'DIRECCION');
});

test('Sin resultados, error de red o datos inválidos: null, sin lanzar errores',async()=>{
  assert.equal(await ubicarDestino({direccion:'x',distrito:'y'},{fetchFn:resp([])}),null);
  assert.equal(await ubicarDestino({direccion:'x',distrito:'y'},{fetchFn:async()=>{throw new Error('red');}}),null);
  assert.equal(await ubicarDestino({direccion:'x',distrito:'y'},{fetchFn:resp([{lat:'abc',lon:'1'}])}),null);
  assert.equal(await ubicarDestino({direccion:'x',distrito:'y'},{fetchFn:resp({},false,503)}),null);
  assert.equal(await ubicarDestino({},{fetchFn:resp([{lat:'1',lon:'1'}])}),null); // sin dirección ni distrito no se inventa un lugar
});

test('Ruta por calles: minutos y km desde la respuesta de OSRM (lon,lat)',async()=>{
  let url='';
  const r=await rutaPorCalles({lat:-12.279,lng:-76.87},{lat:-12.04,lng:-76.97},{fetchFn:async(u)=>{url=u;return {ok:true,json:async()=>({code:'Ok',routes:[{duration:2430,distance:31240}]})};}});
  assert.deepEqual(r,{minutos:41,km:31.2});
  assert.match(url,/driving\/-76\.87,-12\.279;-76\.97,-12\.04\?overview=false/);
});

test('Ruta por calles: respuestas raras devuelven null',async()=>{
  const a={lat:0,lng:0},b={lat:1,lng:1};
  for(const cuerpo of [{code:'NoRoute',routes:[]},{code:'Ok',routes:[]},{code:'Ok',routes:[{duration:'x',distance:1}]},null])
    assert.equal(await rutaPorCalles(a,b,{fetchFn:resp(cuerpo)}),null);
  assert.equal(await rutaPorCalles(a,b,{fetchFn:async()=>{throw new Error('timeout');}}),null);
});
