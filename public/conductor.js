// Modo conductor: el celular reporta su posición (Geolocation del navegador) al TMS. Sin librerías ni claves.
const UUID=/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const q=new URLSearchParams(location.search);
const sesion=q.get('s'),pedido=q.get('p'),viaje=q.get('v'),escenario=q.get('sc')==='pc3'?'pc3':'normal';
const $=id=>document.getElementById(id);
const ENVIO_MS=30000;
// Ruta de prueba (aprox. Panamericana Sur, Lurín → Surco). Solo para la demo.
const RUTA_DEMO=[[-12.2790,-76.8700],[-12.2680,-76.8820],[-12.2560,-76.8960],[-12.2430,-76.9070],[-12.2300,-76.9170],[-12.2170,-76.9280],[-12.2050,-76.9380],[-12.1900,-76.9550],[-12.1750,-76.9720],[-12.1600,-76.9900],[-12.1450,-77.0050],[-12.1320,-77.0120]];

const est={watch:null,timer:null,ultima:null,envio:0,omitidas:0,wake:null,sim:null};
const estado=(t,c='c-esp')=>{const e=$('estado');e.textContent=t;e.className='c-estado '+c;};
const hora=()=>new Date().toLocaleTimeString('es-PE',{hour:'2-digit',minute:'2-digit',second:'2-digit'});

if(!UUID.test(sesion||'')||!UUID.test(pedido||'')||!UUID.test(viaje||'')){
  $('iniciar').disabled=true;$('simular').disabled=true;
  $('aviso').textContent='Enlace inválido. Pide al jefe de transporte que te comparta de nuevo el enlace del viaje.';
}else $('viaje').textContent='Viaje '+viaje.slice(0,8);

async function enviar(lat,lng,precision,simulado){
  try{
    const r=await fetch('/api/transporte',{method:'POST',cache:'no-store',headers:{'Content-Type':'application/json','X-Demo-Session':sesion,'X-Demo-Scenario':escenario},
      body:JSON.stringify({accion:'reportar_posicion',id_pedido:pedido,id_orden:viaje,lat,lng,precision_m:precision,simulado:simulado===true})});
    const d=await r.json().catch(()=>({}));
    if(!r.ok||d.ok===false){
      const msg=d.error||d.mensaje||`Error ${r.status}`;
      if(r.status===409){detener();estado('El viaje ya no está en ruta: seguimiento detenido.','c-mal');return;}
      throw new Error(msg);
    }
    if(d.resultado?.omitida){est.omitidas++;$('omi').textContent=est.omitidas;}
    else{est.envio++;$('env').textContent=est.envio;}
    $('ult').textContent=hora();$('pre').textContent=precision!=null?`±${Math.round(precision)} m`:'—';
    $('aviso').textContent='';
    if(est.watch!==null||est.sim)estado(simulado?'Simulando recorrido…':'Seguimiento activo','c-ok');
  }catch(e){
    // Sin conexión o error del servidor: se sigue intentando en el próximo ciclo.
    $('aviso').textContent='No se pudo enviar la posición ('+e.message+'). Reintentando…';
  }
}

async function pantallaEncendida(){try{est.wake=await navigator.wakeLock?.request('screen');}catch{/* no soportado: se avisa en pantalla */}}

function iniciar(){
  if(!('geolocation' in navigator)){estado('Este navegador no tiene geolocalización.','c-mal');return;}
  detenerSim();
  estado('Pidiendo permiso de ubicación…');
  $('iniciar').hidden=true;$('detener').hidden=false;
  est.watch=navigator.geolocation.watchPosition(p=>{
    est.ultima={lat:p.coords.latitude,lng:p.coords.longitude,pre:p.coords.accuracy};
    if(!est.timer){
      enviar(est.ultima.lat,est.ultima.lng,est.ultima.pre,false);
      est.timer=setInterval(()=>{if(est.ultima)enviar(est.ultima.lat,est.ultima.lng,est.ultima.pre,false);},ENVIO_MS);
    }
  },err=>{
    const m={1:'Permiso de ubicación denegado. Actívalo en el navegador y vuelve a intentar.',2:'No se pudo obtener la posición (sin señal GPS).',3:'La ubicación tardó demasiado; reintentando.'}[err.code]||err.message;
    estado(m,'c-mal');
    if(err.code===1)detener(true);
  },{enableHighAccuracy:true,maximumAge:10000,timeout:30000});
  pantallaEncendida();
}

function detenerSim(){if(est.sim){clearInterval(est.sim);est.sim=null;}}
function detener(sinMensaje){
  if(est.watch!==null){navigator.geolocation.clearWatch(est.watch);est.watch=null;}
  if(est.timer){clearInterval(est.timer);est.timer=null;}
  detenerSim();est.ultima=null;
  try{est.wake?.release();}catch{}
  $('iniciar').hidden=false;$('detener').hidden=true;
  if(!sinMensaje)estado('Seguimiento detenido.');
}

function simular(){
  detener(true);
  let i=0;
  $('iniciar').hidden=true;$('detener').hidden=false;
  estado('Simulando recorrido…','c-ok');
  const paso=()=>{
    if(i>=RUTA_DEMO.length){detener(true);estado('Recorrido de prueba terminado.');return;}
    const [la,lo]=RUTA_DEMO[i++];enviar(la,lo,15,true);
  };
  paso();est.sim=setInterval(paso,6000);
}

$('iniciar').addEventListener('click',iniciar);
$('detener').addEventListener('click',()=>detener());
$('simular').addEventListener('click',simular);
document.addEventListener('visibilitychange',()=>{if(document.visibilityState==='visible'&&(est.watch!==null)&&!est.wake)pantallaEncendida();});
