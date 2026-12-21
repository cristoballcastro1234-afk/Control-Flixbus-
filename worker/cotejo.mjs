// Segunda lectura independiente del normalizador. Cuenta toda salida local,
// aun a destinos no configurados, sin conservar datos de vehículos ni personas.
import {ESTACIONES,leerPrograma} from "../shared/programa.mjs";
const fechaCL=new Intl.DateTimeFormat("sv-SE",{timeZone:"America/Santiago",year:"numeric",month:"2-digit",day:"2-digit",hour:"2-digit",minute:"2-digit",hourCycle:"h23"});
const ciudad=s=>String(s||"").normalize("NFD").replace(/[\u0300-\u036f]/g,"").toLowerCase().trim().replace(/\s+/g," ");
const codigos=new Map([["san fernando","sanf"],["curico","cur"],["santiago","stgo"],["santiago de chile","stgo"],["rancagua","rgua"],["santa cruz","scrz"],["valdivia","valdivia"],["puerto montt","pmontt"]]);
const origenes={sanfernando:"sanf",santiago:"stgo",curico:"cur",rancagua:"rgua",santacruz:"scrz"};

export function comparar(payload,oficina,fecha,raw,turnos,now){
 const estacion=ESTACIONES[oficina],dia=fecha.split("-").reverse().join("-");
 const doc=leerPrograma(raw,oficina,fecha);
 if(!doc||doc.actualizado>now||!Array.isArray(payload?.rides))throw Error("Sin documento cotejable");
 const mapa=new Map(doc.visibles.map(r=>[r.rideId,r]));
 const vistos=new Set(),repeticiones=new Set();
 const c={gps:0,tablero:doc.visibles.length,coinciden:0,faltan:0,sobran:0,hora:0,destino:0,terminal:0,
  tipo:0,origen:0,sinCiudad:0,duplicadas:0,simultaneas:0,otroDia:0,fuera:0,invalidas:0,retiradas:0,extras:0};
 const otros=new Map(),detalle=new Map(),codOrigen=new Set();
 for(const viaje of payload.rides){
  const paradas=viaje.calls.filter(p=>p?.stop?.id===estacion.id);
  if(paradas.length!==1){c.origen++;continue}
  const parada=paradas[0],ts=parada.departure?.scheduled;
  const instante=new Date(ts);
  if(ts==null||!Number.isFinite(instante.getTime())){c.invalidas++;continue}
  const local=fechaCL.format(instante);
  if(local.slice(0,10)!==dia){c.otroDia++;continue}
  const hora=local.slice(-5);
  const fin=viaje.calls.reduce((a,b)=>a.sequence>b.sequence?a:b);
  if(fin.sequence<=parada.sequence||!viaje.id){c.invalidas++;continue}
  c.gps++;
  if(vistos.has(viaje.id)){c.duplicadas++;continue}
  vistos.add(viaje.id);
  codOrigen.add(String(parada.stop.code||"").slice(0,10));
  const cod=codigos.get(ciudad(parada.stop.city?.name));
  if(!cod)c.sinCiudad++;
  if((cod&&cod!==origenes[oficina])||(oficina==="santiago"&&parada.stop.code!=="STSU"))c.origen++;
  const d=codigos.get(ciudad(fin.stop.city?.name));
  if(!d||!estacion.destinos.includes(d)){
   c.fuera++;
   const nombre=ciudad(fin.stop.city?.name).slice(0,35)+" "+String(fin.stop.code).slice(0,12);
   otros.set(nombre,1+(otros.get(nombre)||0));
  }else{
   const k=d==="stgo"?fin.stop.code:d;
   detalle.set(k,1+(detalle.get(k)||0));
  }
  const grupo=hora+":"+ciudad(fin.stop.city?.name);
  if(repeticiones.has(grupo))c.simultaneas++;
  repeticiones.add(grupo);
  const r=mapa.get(viaje.id);
  if(!r){c.faltan++;continue}
  mapa.delete(viaje.id);

  const terminal=d!=="stgo"?"":fin.stop.code==="STSU"?"sur":fin.stop.code==="SNTG"?"san-borja":null;
  const tipo=d!=="stgo"?"":viaje.calls.some(p=>p.sequence>parada.sequence&&p.sequence<fin.sequence&&
   ([ESTACIONES.rancagua.id,ESTACIONES.sanfernando.id].includes(p.stop?.id)||(!p.stop?.id&&p.stop?.code==="RNC")))?"indirecto":"directo";
  if(r.horaPlan!==hora)c.hora++;
  if(r.destino!==d)c.destino++;
  if(r.terminal!==terminal)c.terminal++;
  if(r.tipo!==tipo)c.tipo++;
  if(r.horaPlan===hora&&r.destino===d&&r.terminal===terminal&&r.tipo===tipo)c.coinciden++;
 }
 c.sobran=mapa.size;
 const claves=new Set(doc.visibles.map(r=>r.destino+":"+r.slotIndex));
 for(const t of turnos){
  if(!claves.has(t.destino+":"+t.slot_index))c.extras++;
  else if(t.eliminado)c.retiradas++;
 }
 return {...c,codigos:[...codOrigen],detalle:Object.fromEntries(detalle),otros:Object.fromEntries(otros)};
}
