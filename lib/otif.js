// OTIF (On Time In Full): cálculo puro, sin base de datos ni IA. El cumplimiento se mide contra una PROMESA de entrega.
// Una promesa es una lista de partes {fecha,cajas}. Para cada parte se compara lo prometido acumulado hasta esa fecha
// con lo entregado acumulado hasta esa fecha: si falta algo, la parte incumple (incompleta o tarde).
// La promesa original nunca se edita: la renegociada es otra promesa y se mide por separado.
const fechaIso=f=>typeof f==='string'?f.slice(0,10):new Date(f).toISOString().slice(0,10);
const fechaOk=f=>/^\d{4}-\d{2}-\d{2}$/.test(f)&&!Number.isNaN(new Date(f+'T12:00:00Z').getTime());
const sumar=(lista,hasta)=>lista.filter(e=>hasta==null||e.fecha<=hasta).reduce((t,e)=>t+e.cajas,0);

function limpiarPartes(partes,nombre){
  if(!Array.isArray(partes)||!partes.length)throw new Error(`${nombre}: indica al menos una parte.`);
  return partes.map(p=>{
    const cajas=Number(p.cajas),fecha=fechaIso(p.fecha);
    if(!Number.isInteger(cajas)||cajas<=0)throw new Error(`${nombre}: las cajas deben ser un entero positivo.`);
    if(!fechaOk(fecha))throw new Error(`${nombre}: fecha inválida.`);
    return {fecha,cajas};
  }).sort((a,b)=>a.fecha.localeCompare(b.fecha));
}

// promesa: {partes:[{fecha,cajas}]}   entregas: [{fecha,cajas}] realmente recibidas por el cliente
// cierre: fecha hasta la que se observó la operación (por defecto, la última entrega registrada).
// Una parte solo se declara incumplida cuando su fecha ya quedó dentro del período observado; antes está PENDIENTE.
export function otif(promesa,entregas=[],{cierre=null}={}){
  const partes=limpiarPartes(promesa?.partes,'Promesa');
  const reales=(entregas||[]).map(e=>{
    const cajas=Number(e.cajas),fecha=fechaIso(e.fecha);
    if(!Number.isInteger(cajas)||cajas<=0)throw new Error('Entrega: las cajas deben ser un entero positivo.');
    if(!fechaOk(fecha))throw new Error('Entrega: fecha inválida.');
    return {fecha,cajas};
  });
  const corte=cierre?fechaIso(cierre):(reales.length?reales.map(e=>e.fecha).sort().at(-1):null);
  const observadas=corte?reales.filter(e=>e.fecha<=corte):[];
  const totalObservado=sumar(observadas);
  let acumulado=0;
  const detalle=partes.map(p=>{
    acumulado+=p.cajas;
    const aTiempo=sumar(observadas,p.fecha);
    let estado,motivo=null;
    if(aTiempo>=acumulado)estado='CUMPLIDA';
    else if(corte&&corte>=p.fecha){estado='INCUMPLIDA';motivo=totalObservado>=acumulado?'TARDE':'INCOMPLETA';}
    else estado='PENDIENTE';
    return {fecha:p.fecha,cajas:p.cajas,prometidas_acumuladas:acumulado,entregadas_a_tiempo:Math.min(aTiempo,acumulado),estado,motivo};
  });
  const estado=detalle.some(d=>d.estado==='INCUMPLIDA')?'INCUMPLIDO':detalle.some(d=>d.estado==='PENDIENTE')?'PENDIENTE':'CUMPLIDO';
  const primera=detalle[0];
  const fill=Math.round((primera.entregadas_a_tiempo/primera.prometidas_acumuladas)*1000)/10;
  return {estado,fill_rate_primera_pct:fill,partes:detalle};
}

// Atajo para la demo: mide la promesa original (congelada) y la vigente con las mismas entregas.
export function otifDoble(original,vigente,entregas,opciones){
  return {original:otif(original,entregas,opciones),renegociada:otif(vigente,entregas,opciones)};
}
