// Sincronización GPS exclusiva del piloto. Nunca modifica bases/Workers de producción.
// Requiere clave propia en Secret GPS_API_KEY y activación consciente en PILOT_GPS_ENABLED.
// El modo automático exige PILOT_AUTO_HORARIOS=true después de validar datos reales.
// No se guardan coordenadas, placa, nombres de conductores ni historial de días anteriores.


import {ESTACIONES, leerPrograma} from "../shared/programa.mjs";
export {ESTACIONES};
const FMT=new Intl.DateTimeFormat("en-GB",{timeZone:"America/Santiago",year:"numeric",month:"2-digit",day:"2-digit",hour:"2-digit",minute:"2-digit",hourCycle:"h23"});
const SEMANA=new Intl.DateTimeFormat("es-CL",{timeZone:"America/Santiago",weekday:"long"});
function chile(utc){
 if(typeof utc!=="number"&&(typeof utc!=="string"||!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(?::\d{2}(?:\.\d+)?)?(?:Z|[+-]\d{2}:\d{2})$/.test(utc)))return null;
 const ts=typeof utc==="number"?utc:Date.parse(utc);
 if(!Number.isFinite(ts)||Math.abs(ts)>8640000000000000)return null;
 const p=Object.fromEntries(FMT.formatToParts(new Date(ts)).map(x=>[x.type,x.value]));
 return {fecha:p.day+"-"+p.month+"-"+p.year,hora:p.hour+":"+p.minute,dia:p.year+"-"+p.month+"-"+p.day};
}
function inicioUTC(dia){
 const [year,month,day]=dia.split("-").map(Number),start=Date.UTC(year,month-1,day);
 let lo=start-6*3600000,hi=start+8*3600000;
 while(hi-lo>60000){const mid=Math.floor((lo+hi)/120000)*60000;if(chile(mid).dia<dia)lo=mid;else hi=mid}
 return hi;
}
export function rangoDiaChile(now){
 const day=chile(now).dia,next=new Date(Date.parse(day+"T12:00:00Z")+24*3600000).toISOString().slice(0,10);
 return [inicioUTC(day),inicioUTC(next)-1];
}
function canon(s){return String(s||"").normalize("NFD").replace(/[\u0300-\u036f]/g,"").trim().toLowerCase().replace(/\s+/g," ")}
function destinoCiudad(name){
 const city=canon(name);
 return ({"santiago":"stgo","santiago de chile":"stgo","curico":"cur","santa cruz":"scrz","san fernando":"sanf","rancagua":"rgua"})[city]||null;
}
function desvio(call,fecha,now){
 const d=call?.deviation;
 if(!d||!["ACTUAL","ESTIMATED"].includes(d.deviation_type)||!Number.isFinite(d.deviation_seconds))return null;
 const t=chile(d.deviation_timestamp);
 if(!t||t.fecha!==fecha)return null;
 const updated=Date.parse(d.updated_at);
 if(d.updated_at!=null&&(!Number.isFinite(updated)||updated>now+60000||
    (d.deviation_type==="ESTIMATED"&&now-updated>=600000)))return null;
 return {hora:t.hora,tipo:d.deviation_type,segundos:d.deviation_seconds,actualizado:Number.isFinite(updated)?updated:null};
}
export function normalizarEstacion(payload,oficina,now){
 const station=ESTACIONES[oficina];if(!Object.hasOwn(ESTACIONES,oficina))throw Error("Oficina no válida");
 if(!Array.isArray(payload?.rides)||payload.rides.length>1000)throw Error("Respuesta del proveedor no válida");
 for(const meta of [payload,payload.meta,payload.pagination,payload.links]){
  if(meta&&(meta.next||meta.next_page||meta.nextPage||meta.next_cursor||meta.has_more||meta.hasMore||
    meta.partial||meta.truncated||meta.complete===false||meta.total_pages>1||meta.totalPages>1||
    [meta.total,meta.total_count,meta.totalCount].some(n=>n!=null&&Number(n)!==payload.rides.length)))
   throw Error("Respuesta parcial del proveedor");
 }
 const fecha=chile(now).fecha,rows=[];
 for(const ride of payload.rides){
  if(typeof ride?.id!=="string"||!ride.id.trim()||ride.id.length>100||!Array.isArray(ride.calls)||ride.calls.length>300)continue;
  if(ride.calls.some(c=>!Number.isSafeInteger(c?.sequence)||!c.stop)||
     new Set(ride.calls.map(c=>c.sequence)).size!==ride.calls.length)continue;
  const match=ride.calls.filter(x=>x?.stop?.id===station.id);if(match.length!==1)continue;
  const origin=match[0],at=chile(origin.departure?.scheduled);
  if(!at||at.fecha!==fecha||!Number.isFinite(origin.sequence))continue;
  const later=ride.calls.filter(x=>Number.isFinite(x?.sequence)&&x.sequence>origin.sequence).sort((a,b)=>a.sequence-b.sequence);
  const final=later.at(-1)?.stop;if(!final)continue;
  const destino=destinoCiudad(final.city?.name);
  if(!destino||!station.destinos.includes(destino))continue;
  const terminal=destino!=="stgo"?"":final.code==="STSU"?"sur":final.code==="SNTG"?"san-borja":"";
  if(terminal==="sur"&&final.id&&final.id!==ESTACIONES.santiago.id)continue;
  // Sin terminal confirmado no se infiere que un servicio llegue a Terminal Sur.
  if(destino==="stgo"&&!terminal)continue;
  const tipo=destino==="stgo"?(later.some(x=>x.stop?.code==="RNC")?"indirecto":"directo"):"";
  rows.push({rideId:ride.id,destino,horaPlan:at.hora,tipo,terminal,
   llegada:desvio(origin.arrival,fecha,now),salida:desvio(origin.departure,fecha,now),gps:!!ride.location?.coordinates});
 }
 if(new Set(rows.map(x=>x.rideId)).size!==rows.length)throw Error("IDs repetidos del proveedor");
 return {fecha,actualizado:now,rows,omitidas:payload.rides.length-rows.length};
}
export function coberturaSegura(nuevos,base,anterior){
 if(!nuevos.length||nuevos.length>600)return false;
 // Mantener inequívoca la asociación inicial con los respaldos.
 if(new Set(nuevos.map(r=>r.rideId)).size!==nuevos.length||new Set(nuevos.map(r=>r.destino+":"+r.horaPlan)).size!==nuevos.length)return false;
 const old=anterior?.visibles?.length?anterior.visibles:base;
 if(!Array.isArray(old)||!old.length)return true; // primera programación en una oficina nueva
 const present=new Set(nuevos.map(r=>r.destino));
 if(old.some(r=>!present.has(r.destino)))return false; // un destino completo no puede desaparecer súbitamente
 if(nuevos.length<Math.ceil(old.length*.7))return false;
 // Falta una proporción significativa de horarios o los extremos: conservar último estado bueno.
 const min=x=>Number(x.horaPlan.slice(0,2))*60+Number(x.horaPlan.slice(3));
 for(const d of new Set(old.map(r=>r.destino))){
  const was=old.filter(x=>x.destino===d).map(min),next=nuevos.filter(x=>x.destino===d).map(min);
  if(next.length<Math.max(1,Math.ceil(was.length*.65)))return false;
  if(Math.min(...next)>Math.min(...was)+90||Math.max(...next)<Math.max(...was)-90)return false;
 }
 return true;
}
// El índice pertenece a la carrera durante toda la jornada. La primera
// vinculación usa exclusivamente horarios de respaldo sin ambigüedad.
const clave=r=>r.destino+":"+r.slotIndex;
const plan=r=>r.destino+":"+r.horaPlan;
function asignarHorarios(nuevos,base,turnos,prev){
 const reservas=new Map((prev?.reservas||[]).map(r=>[r.rideId,r]));
 const usados=new Set([...reservas.values()].map(clave));
 const ocupados=new Set([...base,...turnos].map(clave));
 const registros=new Map(turnos.map(t=>[clave(t),t]));
 const candidatos=new Map(),siguientes=new Map(),visibles=[];
 for(const h of base){
  if(usados.has(clave(h)))continue;
  const t=registros.get(clave(h));
  if(t&&plan(t)!==plan(h))continue;
  candidatos.set(plan(h),candidatos.has(plan(h))?null:h);
 }
 for(const r of [...nuevos].sort((a,b)=>a.horaPlan.localeCompare(b.horaPlan)||a.rideId.localeCompare(b.rideId))){
  const old=reservas.get(r.rideId);
  if(old&&old.destino!==r.destino)throw Error("Cambio de destino");
  const h=candidatos.get(plan(r));
  if(!old&&h===null)throw Error("Respaldo ambiguo");
  let slotIndex=old?.slotIndex??h?.slotIndex;
  if(slotIndex===undefined){
   slotIndex=siguientes.get(r.destino)??500000000000;
   while(usados.has(r.destino+":"+slotIndex)||ocupados.has(r.destino+":"+slotIndex))slotIndex++;
   siguientes.set(r.destino,slotIndex+1);
  }
  const {rideId,destino,horaPlan,tipo,terminal}=r;
  const slot={rideId,destino,horaPlan,tipo,terminal,slotIndex};
  reservas.set(rideId,slot);
  usados.add(clave(slot));
  visibles.push({...slot,llegada:r.llegada||null,salida:r.salida||null,gps:r.gps===true});
 }
 if(reservas.size>600)throw Error("Demasiados cambios");
 return {visibles,reservas:[...reservas.values()]};
}
export function generarPrograma(nuevos,base,turnos,prev,now){
 if(!coberturaSegura(nuevos,base,prev))throw Error("Cobertura oficial insuficiente");
 const assigned=asignarHorarios(nuevos,base,turnos,prev);
 // Una ausencia solo se confirma en dos lecturas completas sucesivas.
 const intervalo=now-(prev?.validado??prev?.actualizado);
 const prevAusencias=new Set(intervalo>=240000&&intervalo<=420000?prev?.ausencias||[]:[]),present=new Set(nuevos.map(x=>x.rideId)),ausencias=[];
 for(const old of prev?.visibles||[]){
  if(!present.has(old.rideId)&&!prevAusencias.has(old.rideId)){
   if(assigned.visibles.some(r=>r.destino===old.destino&&r.horaPlan===old.horaPlan))throw Error("Horario reasignado ambiguamente");
   assigned.visibles.push({...old,llegada:null,salida:null,gps:false});ausencias.push(old.rideId);
  }
 }
 assigned.visibles.sort((a,b)=>a.horaPlan.localeCompare(b.horaPlan)||a.destino.localeCompare(b.destino)||a.slotIndex-b.slotIndex);
 assigned.ausencias=ausencias;assigned.actualizado=now;
 return assigned;
}
async function consultar(env,id,from,to){
 const url=new URL("https://global.api.flixbus.com/gis/v2/timetable/"+id+"/departures");
 url.searchParams.set("from",new Date(from).toISOString());
 url.searchParams.set("to",new Date(to).toISOString());
 url.searchParams.set("apiKey",env.GPS_API_KEY);
 const res=await fetch(url,{headers:{Accept:"application/json"},redirect:"manual",signal:AbortSignal.timeout(8000)});
 if([401,403,429].includes(res.status)){
  const e=Error("Acceso o cuota");
  e.codigo=res.status;
  const retry=res.headers.get("retry-after");
  const until=retry&&/^\d+$/.test(retry)?Date.now()+Number(retry)*1000:Date.parse(retry);
  e.pausa=Math.max(Date.now()+(res.status===429?3600000:21600000),
    Number.isSafeInteger(until)?until:0);
  throw e;
 }
 if(res.status!==200||res.headers.has("content-range")||/rel="?next/i.test(res.headers.get("link")||"")||
    !/^application\/json\b/i.test(res.headers.get("content-type")||"")||!res.body)throw Error("HTTP incompleto");
 const reader=res.body.getReader(),decoder=new TextDecoder("utf-8",{fatal:true});
 let raw="",bytes=0;
 for(;;){
  const {value,done}=await reader.read();
  if(done)break;
  bytes+=value.byteLength;
  if(bytes>2500000){await reader.cancel();throw Error("Respuesta demasiado grande")}
  raw+=decoder.decode(value,{stream:true});
 }
 return JSON.parse(raw+decoder.decode());
}

function incluye(lista,oficina){
 return Object.hasOwn(ESTACIONES,oficina)&&String(lista||"").split(",").some(o=>o.trim()===oficina);
}
export function escrituraAutorizada(env,oficina){
 return env.PILOT_AUTO_HORARIOS==="true"&&incluye(env.PILOT_AUTO_OFICINAS,oficina);
}

// El lote pendiente solo contiene una huella de la programación del día.
// Cambiar una estimación o el orden de la respuesta no reinicia la comprobación.
async function huellaDiaria(programa){
 const salidas=programa.visibles.map(({rideId,destino,horaPlan,tipo,terminal})=>
  [rideId,destino,horaPlan,tipo,terminal]);
 const contenido=JSON.stringify([programa.estacion,programa.fecha,salidas]);
 const bytes=await crypto.subtle.digest("SHA-256",new TextEncoder().encode(contenido));
 return Array.from(new Uint8Array(bytes),n=>n.toString(16).padStart(2,"0")).join("");
}

async function sincronizarOficina(env,oficina,db,now,from,to){
 const station=ESTACIONES[oficina];
 const identity=await db.prepare("SELECT oficina,estacion,validado,lote FROM piloto WHERE id=1").first();
 if(identity?.oficina!==oficina||identity.estacion!==station.id)throw Error("Binding incorrecto");
 if(identity.validado>=now)return;
 const dato=normalizarEstacion(await consultar(env,station.id,from,to),oficina,now);
 const grupo=SEMANA.format(now)==="domingo"?"domingo":"semana";
 const [b,t,p,v]=await db.batch([
  db.prepare("SELECT destino,slot_index AS slotIndex,hora_plan AS horaPlan,tipo,terminal FROM horarios WHERE grupo=?").bind(grupo),
  db.prepare("SELECT destino,slot_index AS slotIndex,hora_plan AS horaPlan FROM turnos WHERE fecha=?").bind(dato.fecha),
  db.prepare("SELECT datos FROM programacion_oficial WHERE id=1 AND fecha=?").bind(dato.fecha),
  db.prepare("SELECT revision FROM sync_estado WHERE id=1")
 ]);
 const counts=Object.fromEntries(station.destinos.map(d=>[d,dato.rows.filter(r=>r.destino===d).length]));
 console.log("GPS piloto",oficina,{reconocidas:dato.rows.length,omitidas:dato.omitidas,respaldo:b.results.length,counts});
 // Sin contrato confirmado no deducir bajas a partir de servicios no interpretados.
 if(dato.omitidas||!coberturaSegura(dato.rows,[],null))
  throw Error("Cobertura no comprobada");
 const raw=p.results[0]?.datos;
 const prev=leerPrograma(raw,oficina,dato.fecha);
 if(p.results.length&&(!prev||prev.actualizado>identity.validado))throw Error("Documento no válido");
 // Una vez publicado el día, contrastar con la última lectura oficial.
 // Un horario de contingencia antiguo no debe gobernar los cambios del GPS.
 if(prev)prev.validado=identity.validado;
 const nuevo=generarPrograma(dato.rows,b.results,t.results,prev,now);
 nuevo.estacion=station.id;
 nuevo.fecha=dato.fecha;
 if(!escrituraAutorizada(env,oficina)){
  console.log("GPS piloto: validado sin publicar",oficina,{fecha:dato.fecha,primera:nuevo.visibles[0].horaPlan,
   ultima:nuevo.visibles.at(-1).horaPlan});
  return;
 }
 if(chile(Date.now()).fecha!==dato.fecha)return;

 // La primera carga sin referencia local, o con menos salidas por destino,
 // requiere dos ciclos distintos y concordantes de una estación verificada.
 const confirmar=!prev&&(!b.results.length||
   station.destinos.some(d=>counts[d]<b.results.filter(r=>r.destino===d).length));
 if(confirmar){
  const huella=await huellaDiaria(nuevo);
  const [estado,instante,anterior]=String(identity.lote||"").split(":");
  const demora=now-Number(instante);
  if(estado==="pendiente"&&demora<240000)return;
  if(estado!=="pendiente"||demora>420000||anterior!==huella||!Number.isFinite(demora)){
   const pendiente=await db.prepare(`UPDATE piloto SET lote=? WHERE id=1 AND oficina=? AND estacion=?
    AND validado=? AND lote IS ? AND (SELECT revision FROM sync_estado WHERE id=1)=?`)
    .bind("pendiente:"+now+":"+huella,oficina,station.id,identity.validado,identity.lote,v.results[0].revision).run();
   if(pendiente.meta.changes)console.log("GPS piloto: esperando segunda lectura",oficina);
   return;
  }
 }

 // La marca de frescura avanza sin invalidar el tablero en cada ciclo.
 // D1 ejecuta ambas sentencias en una transacción. Solo el lote ganador
 // puede publicar, y solo si no hubo ediciones desde la lectura inicial.
 const lote=crypto.randomUUID();
 const datos=JSON.stringify({...nuevo,actualizado:prev?.actualizado??now});
 const cambios=datos!==raw;
 const statements=[db.prepare(`UPDATE piloto SET validado=?,lote=? WHERE id=1 AND oficina=?
   AND estacion=? AND validado=? AND lote IS ? AND (SELECT revision FROM sync_estado WHERE id=1)=?`)
  .bind(now,lote,oficina,station.id,identity.validado,identity.lote,v.results[0].revision)];
 if(cambios)statements.push(db.prepare(`INSERT INTO programacion_oficial(id,fecha,datos)
   SELECT 1,?,? FROM piloto WHERE id=1 AND lote=?
   ON CONFLICT(id) DO UPDATE SET fecha=excluded.fecha,datos=excluded.datos`)
  .bind(dato.fecha,JSON.stringify(nuevo),lote));
 const [marca,publicacion]=await db.batch(statements);
 if(!marca.meta.changes){console.warn("GPS piloto: lectura superada",oficina);return}
 if(publicacion?.meta.changes&&env.REALTIME){
  try{await env.REALTIME.get(env.REALTIME.idFromName(oficina)).fetch("https://interno/notificar",{method:"POST"})}
  catch{console.warn("Aviso WebSocket no disponible",oficina)}
 }
}

export default {
 async fetch(){return new Response("Not Found",{status:404})},
 async scheduled(event,env){
  if(env.PILOT_GPS_ENABLED!=="true"||!env.GPS_API_KEY?.trim()||!env.PILOT_DB)return;
  const now=Date.now(),loc=chile(now);
  if(event?.scheduledTime&&now-event.scheduledTime>=300000)return;
  if(loc.hora<"05:30"||loc.hora>"21:40")return;
  const bases={sanfernando:env.PILOT_DB,santiago:env.PILOT_SANTIAGO,curico:env.PILOT_CURICO,
   rancagua:env.PILOT_RANCAGUA,santacruz:env.PILOT_SANTACRUZ};
  const oficinas=Object.keys(bases).filter(o=>incluye(env.PILOT_GPS_OFICINAS,o));
  if(!oficinas.length)return;
  // Una autorización parcial nunca habilita peticiones a las demás estaciones.
  try{
   const control=await env.PILOT_DB.prepare(`SELECT pausado_hasta,
    EXISTS(SELECT 1 FROM sqlite_schema WHERE type='table' AND name='gps_control') AS legado
    FROM piloto WHERE id=1 AND oficina='sanfernando' AND estacion=?`).bind(ESTACIONES.sanfernando.id).first();
   if(!control)throw Error("Identidad central incorrecta");
   // Mantener una pausa en curso al actualizar desde el Worker anterior.
   if(control.pausado_hasta>now||(control.legado&&
      await env.PILOT_DB.prepare("SELECT pausado_hasta FROM gps_control WHERE id=1").first("pausado_hasta")>now)){
    console.log("GPS piloto: en pausa de proveedor");
    return;
   }
  }catch{
   console.warn("GPS piloto: revisar identidad y control de pausa en la D1 central");
   return;
  }
  const [from,to]=rangoDiaChile(now);
  for(const oficina of oficinas){
   try{await sincronizarOficina(env,oficina,bases[oficina],now,from,to)}
   catch(e){
    // No registrar mensajes de fetch, URLs, respuestas, excepciones SQL o claves.
    if(e?.pausa){
     await env.PILOT_DB.prepare("UPDATE piloto SET pausado_hasta=max(pausado_hasta,?) WHERE id=1").bind(e.pausa).run();
     console.warn("GPS piloto: pausa de proveedor",oficina,e.codigo);
     return;
    }
    const causas=["Binding incorrecto","Respuesta parcial del proveedor","Respuesta del proveedor no válida",
     "HTTP incompleto","Respuesta demasiado grande","Cobertura no comprobada","Documento no válido",
     "Cobertura oficial insuficiente","Cambio de destino","Respaldo ambiguo","Horario reasignado ambiguamente",
     "IDs repetidos del proveedor","Demasiados cambios"];
    console.warn("GPS piloto: ciclo descartado, se conserva respaldo",oficina,
     causas.includes(e?.message)?e.message:"Error al consultar o procesar la respuesta");
   }
  }
 }
};
