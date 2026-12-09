// Ruta y tiempo de viaje con servicios gratuitos de OpenStreetMap: Nominatim (ubicar el destino) y OSRM (ruta por calles).
// Son servicios públicos de demostración: se usan poco (una consulta por minuto y viaje) y cualquier falla se tolera:
// sin ruta no hay estimación, pero el seguimiento sigue funcionando.
const UA='AgenteGloria-UNI-GE703/1.0 (demo academica)';
const TIEMPO_MS=3500;

async function pedirJson(url,{fetchFn=fetch,headers={}}={}){
  const ctl=new AbortController();const reloj=setTimeout(()=>ctl.abort(),TIEMPO_MS);
  try{
    const r=await fetchFn(url,{headers:{'User-Agent':UA,Accept:'application/json',...headers},signal:ctl.signal});
    if(!r.ok)throw new Error('HTTP '+r.status);
    return await r.json();
  }finally{clearTimeout(reloj);}
}

/** Ubica el destino: primero la dirección completa; si no aparece (direcciones sintéticas), el distrito. Devuelve null si no hay resultado. */
export async function ubicarDestino({direccion,distrito,ciudad='Lima'},{fetchFn}={}){
  const intentos=[[`${direccion||''}, ${distrito||''}, ${ciudad}, Perú`,'DIRECCION'],[`${distrito||''}, ${ciudad}, Perú`,'DISTRITO']].filter(([q])=>!/^[ ,]/.test(q));
  for(const [q,nivel] of intentos){
    try{
      const r=await pedirJson(`https://nominatim.openstreetmap.org/search?format=jsonv2&limit=1&countrycodes=pe&q=${encodeURIComponent(q)}`,{fetchFn});
      const x=Array.isArray(r)?r[0]:null;const lat=Number(x?.lat),lng=Number(x?.lon);
      if(x&&Number.isFinite(lat)&&Number.isFinite(lng))return {lat,lng,consulta:q,nivel};
    }catch{/* se prueba el siguiente nivel */}
  }
  return null;
}

/** Tiempo y distancia por calles entre dos puntos (OSRM, sin tráfico). Devuelve null si el servicio no responde. */
export async function rutaPorCalles(a,b,{fetchFn}={}){
  try{
    const r=await pedirJson(`https://router.project-osrm.org/route/v1/driving/${a.lng},${a.lat};${b.lng},${b.lat}?overview=false`,{fetchFn});
    const x=r?.code==='Ok'?r.routes?.[0]:null;
    if(!x||!Number.isFinite(x.duration)||!Number.isFinite(x.distance))return null;
    return {minutos:Math.max(0,Math.round(x.duration/60)),km:Math.round(x.distance/100)/10};
  }catch{return null;}
}
