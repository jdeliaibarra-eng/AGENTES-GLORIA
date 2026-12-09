// Ventana de recepción: el horario en que el cliente puede recibir el pedido el día de la entrega.
// SUPUESTO PROPIO (las PPT no lo fijan): rango válido, duración mínima y formato. Se declara en TRANSPORTE.md.
export const REGLAS_VENTANA={apertura:'06:00',primeraLlegada:'08:00',cierre:'20:00',minutosMinimos:60};

const aMin=h=>{const [a,b]=String(h).split(':').map(Number);return a*60+b;};
const aHora=m=>`${String(Math.floor(m/60)).padStart(2,'0')}:${String(m%60).padStart(2,'0')}`;
const sinTildes=t=>String(t||'').toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g,'');

/** Normaliza una hora «9», «9:30», «09:30» o «9.30» a HH:MM; null si no es una hora. */
export function normalizarHora(valor){
  const m=String(valor??'').trim().match(/^(\d{1,2})(?:[:.h](\d{2}))?$/);
  if(!m)return null;
  const h=Number(m[1]),mi=Number(m[2]??0);
  if(h>23||mi>59)return null;
  return `${String(h).padStart(2,'0')}:${String(mi).padStart(2,'0')}`;
}

/** Reglas de negocio de la ventana; devuelve {desde,hasta} normalizadas o lanza Error con el motivo para el cliente. */
export function validarVentana(desde,hasta){
  const d=normalizarHora(desde),h=normalizarHora(hasta);
  if(!d||!h)throw new Error('Indica el horario con horas válidas, por ejemplo de 9:00 a 13:00.');
  if(aMin(d)<aMin(REGLAS_VENTANA.apertura))throw new Error(`No programamos entregas antes de las ${REGLAS_VENTANA.apertura}.`);
  if(aMin(h)<=aMin(d))throw new Error('La hora final debe ser posterior a la hora inicial.');
  if(aMin(h)-aMin(d)<REGLAS_VENTANA.minutosMinimos)throw new Error(`Necesitamos al menos ${REGLAS_VENTANA.minutosMinimos} minutos de margen para entregar.`);
  if(aMin(h)<aMin(REGLAS_VENTANA.primeraLlegada))throw new Error(`La primera llegada posible es ${REGLAS_VENTANA.primeraLlegada}; elige un horario que termine después.`);
  if(aMin(h)>aMin(REGLAS_VENTANA.cierre))throw new Error(`No programamos entregas después de las ${REGLAS_VENTANA.cierre}.`);
  return {desde:d,hasta:h};
}

const NUM='(\\d{1,2})(?:[:.h](\\d{2}))?\\s*(am|pm|a\\.?m\\.?|p\\.?m\\.?)?';
const PATRONES=[
  new RegExp(`(?:de|desde)\\s+(?:las?\\s+)?${NUM}\\s*(?:a|hasta|-)\\s*(?:las?\\s+)?${NUM}`),
  new RegExp(`entre\\s+(?:las?\\s+)?${NUM}\\s*(?:y|a|-)\\s*(?:las?\\s+)?${NUM}`),
  new RegExp(`(?:^|\\s)${NUM}\\s*(?:-|–|a)\\s*${NUM}(?:\\s*(?:h|hs|horas))?(?:\\s|$|\\.|,)`)
];

function aMinutosConMeridiano(h,m,mer){
  let hora=Number(h);const min=Number(m||0);
  const pm=mer&&/^p/.test(mer),am=mer&&/^a/.test(mer);
  if(pm&&hora<12)hora+=12;
  if(am&&hora===12)hora=0;
  return {hora,min,explicito:!!mer};
}

/**
 * Lee un rango horario de un mensaje: «de 9 a 1 pm», «entre las 10 y las 14», «9:00-13:00».
 * Sin am/pm se asume horario de oficina: una hora menor a 7 se toma como tarde (2 → 14:00) y,
 * si el final queda antes del inicio, se lleva a la tarde (de 9 a 1 → 9:00–13:00).
 */
export function extraerVentana(texto){
  const t=sinTildes(texto);
  for(const p of PATRONES){
    const m=t.match(p);
    if(!m)continue;
    const a=aMinutosConMeridiano(m[1],m[2],m[3]),b=aMinutosConMeridiano(m[4],m[5],m[6]);
    // Si solo el final trae am/pm, esa marca también orienta al inicio («de 9 a 1 pm» → 9 am).
    let hi=a.hora,hf=b.hora;
    if(!a.explicito&&hi<7)hi+=12;
    if(!b.explicito&&hf*60+b.min<=hi*60+a.min&&hf<12)hf+=12;
    const desde=`${String(hi).padStart(2,'0')}:${String(a.min).padStart(2,'0')}`,hasta=`${String(hf).padStart(2,'0')}:${String(b.min).padStart(2,'0')}`;
    if(normalizarHora(desde)&&normalizarHora(hasta))return {desde,hasta};
  }
  return null;
}

/** ¿El mensaje habla del horario de recepción aunque no sea la pregunta actual? */
export const mencionaHorario=texto=>/\b(?:horario|hora|horas|recib\w*|atend\w*|disponib\w*|puedo|podemos|solo|solamente)\b/.test(sinTildes(texto))&&!!extraerVentana(texto);

export const textoVentana=(desde,hasta)=>`${desde} a ${hasta}`;
export const ventanaDe=q=>q&&q.ventana_desde&&q.ventana_hasta?{desde:q.ventana_desde,hasta:q.ventana_hasta}:null;
/** El flujo exige la ventana solo si la columna existe (sql/08 instalado) y aún no está confirmada. */
export const ventanaPendiente=q=>!!q&&q.estado!=='CONFIRMADA'&&q.ventana_confirmada===false;
export {aMin,aHora};
