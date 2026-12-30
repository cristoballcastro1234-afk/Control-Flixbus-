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
 // Date.parse normaliza fechas imposibles como 31 de febrero.
 if(typeof utc==="string"){
  const y=Number(utc.slice(0,4)),m=Number(utc.slice(5,7)),d=Number(utc.slice(8,10));
  if(!d||!m||m>12||d>new Date(Date.UTC(y,m,0)).getUTCDate()||Number(utc.slice(11,13))>23)return null;
 }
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
 return ({"santiago":"stgo","santiago de chile":"stgo","curico":"cur","santa cruz":"scrz","san fernando":"sanf","rancagua":"rgua","valdivia":"valdivia","puerto montt":"pmontt"})[city]||null;
}
// La lista contiene únicamente las paradas posteriores a la oficina actual.
// San Borja no comparte identidad con Terminal Sur.
const porId=new Map(Object.entries(ESTACIONES).map(([o,s])=>[s.id,o]));
const ciudades={sanfernando:"sanf",santiago:"stgo",curico:"cur",rancagua:"rgua",santacruz:"scrz"};
function recorrido(later,oficina,destino,terminal,fecha){
 const via=[];
 for(const {stop} of later.slice(0,-1)){
  const o=porId.get(stop.id);
  if(o&&o!==oficina&&!via.includes(o))via.push(o);
 }
 const fin=later.at(-1),oficinaFinal=porId.get(fin.stop.id);
 const hasta=oficinaFinal&&oficinaFinal!==oficina&&ciudades[oficinaFinal]===destino&&
  (destino!=="stgo"||terminal==="sur")?oficinaFinal:null;
 const llegada=hasta&&chile(fin.arrival?.scheduled);
 const horaFinal=llegada?.fecha===fecha?llegada.hora:null;
 return {via,hasta,horaFinal};
}
function desvio(call,fecha,now){
 const d=call?.deviation;
 if(!d||!["ACTUAL","ESTIMATED"].includes(d.deviation_type)||!Number.isFinite(d.deviation_seconds))return null;
 const t=chile(d.deviation_timestamp);
 if(!t||t.fecha!==fecha)return null;
 const updated=Date.parse(d.updated_at);
 // updated_at indica cuándo FlixBus calculó la hora. Si la vuelve a incluir
 // en esta respuesta, sigue siendo su estimación aunque no la haya cambiado.
 // El tablero verifica la antigüedad de la consulta validada de la estación.
 if(d.updated_at!=null&&(!Number.isFinite(updated)||updated>now+60000))return null;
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
 const {fecha,dia}=chile(now),rows=[];
 let fueraDeRed=0,otroDia=0;
 const descartes=new Set();
 function descartar(motivo){descartes.add(motivo)}
 for(const ride of payload.rides){
  if(typeof ride?.id!=="string"||!ride.id.trim()||ride.id.length>100||!Array.isArray(ride.calls)||ride.calls.length>300){descartar("carrera");continue}
  if(ride.calls.some(c=>!Number.isSafeInteger(c?.sequence)||!c.stop)||
     new Set(ride.calls.map(c=>c.sequence)).size!==ride.calls.length){descartar("secuencia");continue}
  const match=ride.calls.filter(x=>x?.stop?.id===station.id);if(match.length!==1){descartar("estacion");continue}
  const origin=match[0],at=chile(origin.departure?.scheduled);
  if(oficina==="santiago"&&origin.stop.code&&origin.stop.code!=="STSU"){descartar("estacion");continue}
  if(!at){descartar("hora");continue}
  // Los recorridos nocturnos pueden traer una parada del día contiguo.
  // Filtrar por la salida local de la estación, nunca por la fecha UTC del viaje.
  if(at.fecha!==fecha){
   if(Math.abs(Date.parse(at.dia)-Date.parse(dia))===86400000)otroDia++;
   else descartar("fecha");
   continue;
  }
  const later=ride.calls.filter(x=>Number.isFinite(x?.sequence)&&x.sequence>origin.sequence).sort((a,b)=>a.sequence-b.sequence);
  const final=later.at(-1)?.stop;if(!final){descartar("sin_salida");continue}
  const destino=destinoCiudad(final.city?.name);
  // Un terminal también anuncia viajes a otras ciudades. Solo excluir
  // destinos finales explícitos, nunca paradas inválidas ni otra estación.
  if(!destino||!station.destinos.includes(destino)||(oficina==="santiago"&&destino==="stgo"&&final.code!=="SNTG")){
   if(typeof final.city?.name==="string"&&final.city.name.trim()&&typeof final.code==="string"&&final.code.trim())fueraDeRed++;
   else descartar("destino");
   continue;
  }
  const terminal=destino!=="stgo"?"":final.code==="STSU"?"sur":final.code==="SNTG"?"san-borja":"";
  if(terminal==="sur"&&final.id&&final.id!==ESTACIONES.santiago.id){descartar("terminal_incompatible");continue}
  // Sin terminal confirmado no se infiere que un servicio llegue a Terminal Sur.
  if(destino==="stgo"&&!terminal){descartar("terminal");continue}
  // Programado es una salida incluso si no hay posición ni estimaciones.
  const ruta=recorrido(later,oficina,destino,terminal,fecha);
  const indirecto=ruta.via.some(o=>o==="sanfernando"||o==="rancagua")||
   later.slice(0,-1).some(x=>!x.stop.id&&x.stop.code==="RNC");
  const tipo=destino==="stgo"?(indirecto?"indirecto":"directo"):"";
  // En el listado de salidas, status corresponde a la estación consultada.
  // La cancelación de otra parada, una ausencia o la falta de señal no cuentan.
  const canceladoGPS=ride.status?.deviation?.deviation_class==="CANCELLED"||
   origin.departure?.deviation?.deviation_class==="CANCELLED";
  rows.push({rideId:ride.id,destino,horaPlan:at.hora,tipo,terminal,...ruta,
   ...(canceladoGPS?{canceladoGPS:true,llegada:null,salida:null,gps:false}:
    {llegada:desvio(origin.arrival,fecha,now),salida:desvio(origin.departure,fecha,now),gps:!!ride.location?.coordinates})});
 }
 if(new Set(rows.map(x=>x.rideId)).size!==rows.length)throw Error("IDs repetidos del proveedor");
 return {fecha,actualizado:now,rows,fueraDeRed,otroDia,descartes:[...descartes],omitidas:payload.rides.length-rows.length-fueraDeRed-otroDia};
}
// La identidad de una salida es la carrera del proveedor. Su hora puede
// cambiar o coincidir con la de otro servicio del mismo destino.
export function motivoCobertura(nuevos,base,anterior){
 if(!nuevos.length)return "sin_salidas";
 if(nuevos.length>600)return "exceso_salidas";
 if(nuevos.some(r=>typeof r.rideId!=="string"||!r.rideId.trim())||
    new Set(nuevos.map(r=>r.rideId)).size!==nuevos.length)return "identidad_ambigua";
 // Una cancelación ya confirmada puede dejar de figurar en el listado.
 // Su ausencia no debe frenar la actualización del resto de la estación.
 const old=anterior?.visibles?.length?anterior.visibles.filter(r=>!r.canceladoGPS):base;
 // Sin referencia solo se puede preparar una candidata para contrastar.
 if(!old?.length)return null;
 const present=new Set(nuevos.map(r=>r.destino));
 if(old.some(r=>!present.has(r.destino)))return "destino_ausente";
 if(nuevos.length<Math.ceil(old.length*.7))return "caida_total";
 const min=x=>Number(x.horaPlan.slice(0,2))*60+Number(x.horaPlan.slice(3));
 for(const d of new Set(old.map(r=>r.destino))){
  const was=old.filter(x=>x.destino===d).map(min),next=nuevos.filter(x=>x.destino===d).map(min);
  if(next.length<Math.max(1,Math.ceil(was.length*.65)))return "caida_por_destino";
  if(Math.min(...next)>Math.min(...was)+90||Math.max(...next)<Math.max(...was)-90)return "extremos_del_dia";
 }
 return null;
}
export function coberturaSegura(nuevos,base,anterior){
 return !!(anterior?.visibles?.length||base?.length)&&motivoCobertura(nuevos,base,anterior)===null;
}
// El índice pertenece a la carrera durante toda la jornada. La primera
// vinculación usa exclusivamente horarios de respaldo sin ambigüedad.
const clave=r=>r.destino+":"+r.slotIndex;
const plan=r=>r.destino+":"+r.horaPlan;
function simultaneos(rows){
 const vistos=new Set(),repetidos=new Set();
 for(const r of rows){
  const k=plan(r);
  if(vistos.has(k))repetidos.add(k);
  vistos.add(k);
 }
 return repetidos;
}
function asignarHorarios(nuevos,base,turnos,prev){
 const reservas=new Map((prev?.reservas||[]).map(r=>[r.rideId,r]));
 const usados=new Set([...reservas.values()].map(clave));
 const ocupados=new Set([...base,...turnos].map(clave));
 const registros=new Map(turnos.map(t=>[clave(t),t]));
 const candidatos=new Map(),siguientes=new Map(),visibles=[];
 const comunes=simultaneos(nuevos);
 for(const h of base){
  // No elegir arbitrariamente qué carrera recibe las anotaciones del
  // respaldo. El registro ambiguo se conserva por separado en el tablero.
  if(usados.has(clave(h))||comunes.has(plan(h)))continue;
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
  visibles.push({...slot,via:r.via??[],hasta:r.hasta??null,horaFinal:r.horaFinal??null,llegada:r.llegada||null,salida:r.salida||null,gps:r.gps===true,
   ...(r.canceladoGPS===true?{canceladoGPS:true}:{})});
 }
 if(reservas.size>600)throw Error("Demasiados cambios");
 return {visibles,reservas:[...reservas.values()]};
}
export function generarPrograma(nuevos,base,turnos,prev,now,minutos=5){
 // El respaldo identifica las fichas locales. Solo el programa de esta
 // misma jornada sirve para rechazar una caída de cobertura ya publicada.
 if(motivoCobertura(nuevos,[],prev))throw Error("Cobertura oficial insuficiente");
 const assigned=asignarHorarios(nuevos,base,turnos,prev);
 // Una ausencia solo se confirma en dos lecturas completas sucesivas.
 const intervalo=now-(prev?.validado??prev?.actualizado);
 const consecutiva=(prev?.minutos??5)===minutos&&intervalo>=(minutos-1)*60000&&intervalo<=(minutos+2)*60000;
 const prevAusencias=new Set(consecutiva?prev?.ausencias||[]:[]),present=new Set(nuevos.map(x=>x.rideId)),ausencias=[];
 const conocidas=new Set(prev?.reservas.map(r=>r.rideId)||[]);
 const reasignadas=new Set(assigned.visibles.filter(r=>!conocidas.has(r.rideId)).map(plan));
 for(const old of prev?.visibles||[]){
  // Una baja ya confirmada sigue visible aunque el proveedor deje de listarla.
  // Si el mismo viaje reaparece activo, prevalece su nueva ficha oficial.
  if(!present.has(old.rideId)&&(old.canceladoGPS===true||!prevAusencias.has(old.rideId))){
   if(!old.canceladoGPS&&reasignadas.has(plan(old)))
    throw Error("Horario reasignado ambiguamente");
   assigned.visibles.push({...old,llegada:null,salida:null,gps:false});ausencias.push(old.rideId);
  }
 }
 assigned.visibles.sort((a,b)=>a.horaPlan.localeCompare(b.horaPlan)||a.destino.localeCompare(b.destino)||a.slotIndex-b.slotIndex);
 assigned.ausencias=ausencias;assigned.actualizado=now;assigned.minutos=minutos;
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
 const salidas=programa.visibles.map(({rideId,destino,horaPlan,tipo,terminal,via,hasta,horaFinal,canceladoGPS})=>
  [rideId,destino,horaPlan,tipo,terminal,via,hasta,horaFinal,canceladoGPS===true]);
 const contenido=JSON.stringify([programa.estacion,programa.fecha,salidas]);
 const bytes=await crypto.subtle.digest("SHA-256",new TextEncoder().encode(contenido));
 return Array.from(new Uint8Array(bytes),n=>n.toString(16).padStart(2,"0")).join("");
}

// Solo un código de diagnóstico por jornada sin programa. El marcador
// nunca sustituye una confirmación pendiente, una publicación o datos de turnos.
async function diagnostico(env,oficina,now,codigo){
 if(!escrituraAutorizada(env,oficina))return;
 const db={sanfernando:env.PILOT_DB,santiago:env.PILOT_SANTIAGO,curico:env.PILOT_CURICO,
  rancagua:env.PILOT_RANCAGUA,santacruz:env.PILOT_SANTACRUZ}[oficina];
 const fecha=chile(now).fecha;
 const marca="revision:"+fecha+":"+codigo;
 try{
  await db.prepare(`UPDATE piloto SET lote=? WHERE id=1 AND oficina=? AND estacion=?
   AND (lote IS NULL OR (lote LIKE 'revision:%' AND lote<>?)) AND validado<?
   AND NOT EXISTS(SELECT 1 FROM programacion_oficial WHERE id=1 AND fecha=?)`)
   .bind(marca,oficina,ESTACIONES[oficina].id,marca,now,fecha).run();
 }catch{console.warn("GPS piloto: diagnóstico no disponible",oficina)}
}

async function sincronizarOficina(env,oficina,db,now,from,to,minutos){
 const station=ESTACIONES[oficina];
 const identity=await db.prepare("SELECT oficina,estacion,validado,lote FROM piloto WHERE id=1").first();
 if(identity?.oficina!==oficina||identity.estacion!==station.id)throw Error("Binding incorrecto");
 if(identity.validado>=now)return;
 const payload=await consultar(env,station.id,from,to);
 const dato=normalizarEstacion(payload,oficina,now);
 const counts=Object.fromEntries(station.destinos.map(d=>[d,dato.rows.filter(r=>r.destino===d).length]));
 const comunes=simultaneos(dato.rows);
 const resumen={reconocidas:dato.rows.length,canceladas:dato.rows.filter(r=>r.canceladoGPS).length,omitidas:dato.omitidas,fueraDeRed:dato.fueraDeRed,otroDia:dato.otroDia,gruposSimultaneos:comunes.size,counts};
 // Descartar respuestas incompletas antes de leer la programación o los turnos.
 if(dato.omitidas||!dato.rows.length){
  console.warn("GPS piloto: cobertura no comprobada",oficina,resumen,dato.descartes);
  await diagnostico(env,oficina,now,dato.descartes[0]||"vacio");
  return;
 }
 const {revision,datos:raw}=await db.prepare(`SELECT s.revision,p.datos FROM sync_estado s
   LEFT JOIN programacion_oficial p ON p.id=s.id AND p.fecha=? WHERE s.id=1`).bind(dato.fecha).first();
 const prev=leerPrograma(raw,oficina,dato.fecha);
 if(raw!==null&&(!prev||prev.actualizado>identity.validado))throw Error("Documento no válido");
 // Una reserva ya validada fija el índice durante todo el día. Solo para
 // carreras nuevas se necesitan índices de respaldo y registros ocupados.
 const ids=new Set(prev?.reservas.map(r=>r.rideId)||[]);
 const requiereIndices=dato.rows.some(r=>!ids.has(r.rideId));
 let base=[],turnos=[];
 if(requiereIndices){
  const grupo=SEMANA.format(now)==="domingo"?"domingo":"semana";
  const [b,t]=await db.batch([
   db.prepare("SELECT destino,slot_index AS slotIndex,hora_plan AS horaPlan,tipo,terminal FROM horarios WHERE grupo=?").bind(grupo),
   db.prepare("SELECT destino,slot_index AS slotIndex,hora_plan AS horaPlan FROM turnos WHERE fecha=?").bind(dato.fecha)
  ]);
  base=b.results;turnos=t.results;
 }
 console.log("GPS piloto",oficina,{...resumen,respaldo:requiereIndices?base.length:null});
 // Una vez publicado el día, contrastar con la última lectura oficial.
 // Un horario de contingencia antiguo no debe gobernar los cambios del GPS.
 if(prev)prev.validado=identity.validado;
 const motivo=motivoCobertura(dato.rows,[],prev);
 if(motivo){
  console.warn("GPS piloto: cobertura insuficiente",oficina,motivo,prev?"oficial":"respaldo");
  await diagnostico(env,oficina,now,motivo);
  return;
 }
 const nuevo=generarPrograma(dato.rows,base,turnos,prev,now,minutos);
 nuevo.estacion=station.id;
 nuevo.fecha=dato.fecha;
 if(!escrituraAutorizada(env,oficina)){
  console.log("GPS piloto: validado sin publicar",oficina,{fecha:dato.fecha,primera:nuevo.visibles[0].horaPlan,
   ultima:nuevo.visibles.at(-1).horaPlan});
  return;
 }
 if(chile(Date.now()).fecha!==dato.fecha)return;

 // Al abrir el día, una diferencia frente al respaldo (p. ej. un feriado)
 // exige dos lecturas completas e iguales en vez de bloquear la jornada.
 const previos=new Map(prev?.visibles.map(r=>[r.rideId,plan(r)])||[]);
 const nuevaCoincidencia=comunes.size>0&&dato.rows.some(r=>comunes.has(plan(r))&&previos.get(r.rideId)!==plan(r));
 const confirmar=nuevaCoincidencia||(!prev&&(!coberturaSegura(dato.rows,base,prev)||
   station.destinos.some(d=>counts[d]<base.filter(r=>r.destino===d).length)));
 if(confirmar){
  const huella=await huellaDiaria(nuevo);
  const [estado,instante,anterior]=String(identity.lote||"").split(":");
  const demora=now-Number(instante);
  const marca=minutos===10?"pendiente10":"pendiente";
  if(estado===marca&&demora<(minutos-1)*60000)return;
  if(estado!==marca||demora>(minutos+2)*60000||anterior!==huella||!Number.isFinite(demora)){
   const pendiente=await db.prepare(`UPDATE piloto SET lote=? WHERE id=1 AND oficina=? AND estacion=?
    AND validado=? AND lote IS ? AND (SELECT revision FROM sync_estado WHERE id=1)=?`)
    .bind(marca+":"+now+":"+huella,oficina,station.id,identity.validado,identity.lote,revision).run();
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
  .bind(now,lote,oficina,station.id,identity.validado,identity.lote,revision)];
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

// Orden fijo. Deshabilitar una oficina no debe adelantar a las demás ni
// aumentar el número de peticiones por terminal. Ignorar el cron anterior
// durante la propagación del cambio de configuración.
const turnosGPS=["sanfernando","santiago","curico","rancagua","santacruz"];
// No se interrumpe la consulta nocturna. Al cambiar de fecha se reservan
// dos vueltas rápidas para confirmar el programa del día que empieza.
function frecuencia(hora,minutos){
 if(minutos===10)return 10;
 return hora<"00:10"||(hora>="05:00"&&hora<"21:40")?5:10;
}
export function oficinaProgramada(event,now,minutos=5){
 if(minutos!==5&&minutos!==10)return null;
 const cron=minutos===5?"* * * * *":"*/2 * * * *";
 const ts=event?.scheduledTime;
 if(event?.cron!==cron||!Number.isSafeInteger(ts)||ts>now||now-ts>=60000)return null;
 const local=chile(ts);
 if(!local||local.fecha!==chile(now)?.fecha)return null;
 const paso=frecuencia(local.hora,minutos)/turnosGPS.length;
 const minuto=Math.floor(ts/60000);
 if(minuto%paso!==0)return null;
 return turnosGPS[(minuto/paso)%turnosGPS.length];
}

export default {
 async fetch(){return new Response("Not Found",{status:404})},
 async scheduled(event,env){
  if(env.PILOT_GPS_ENABLED!=="true"||!env.GPS_API_KEY?.trim()||!env.PILOT_DB)return;
  const minutos=Number(env.PILOT_GPS_MINUTOS??5);
  const now=Date.now(),oficina=oficinaProgramada(event,now,minutos);
  if(!oficina||!incluye(env.PILOT_GPS_OFICINAS,oficina))return;
  const bases={sanfernando:env.PILOT_DB,santiago:env.PILOT_SANTIAGO,curico:env.PILOT_CURICO,
   rancagua:env.PILOT_RANCAGUA,santacruz:env.PILOT_SANTACRUZ};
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
  try{await sincronizarOficina(env,oficina,bases[oficina],now,from,to,frecuencia(chile(event.scheduledTime).hora,minutos))}
  catch(e){
   // No registrar mensajes de fetch, URLs, respuestas, excepciones SQL o claves.
   if(e?.pausa){
    await env.PILOT_DB.prepare("UPDATE piloto SET pausado_hasta=max(pausado_hasta,?) WHERE id=1").bind(e.pausa).run();
    console.warn("GPS piloto: pausa de proveedor",oficina,e.codigo);
    return;
   }
   const incidencia=new Map([["Respuesta parcial del proveedor","parcial"],["IDs repetidos del proveedor","duplicado"],
    ["Respuesta demasiado grande","tamano"],["HTTP incompleto","http"],["Respaldo ambiguo","respaldo"],
    ["Documento no válido","documento"],["Respuesta del proveedor no válida","formato"]]);
   if(e?.message!=="Binding incorrecto")await diagnostico(env,oficina,now,incidencia.get(e?.message)||"proceso");
   const causas=["Binding incorrecto","Respuesta parcial del proveedor","Respuesta del proveedor no válida",
    "HTTP incompleto","Respuesta demasiado grande","Cobertura no comprobada","Documento no válido",
    "Cobertura oficial insuficiente","Cambio de destino","Respaldo ambiguo","Horario reasignado ambiguamente",
    "IDs repetidos del proveedor","Demasiados cambios"];
   console.warn("GPS piloto: ciclo descartado, se conserva respaldo",oficina,
    causas.includes(e?.message)?e.message:"Error al consultar o procesar la respuesta");
  }
 }
};
