import test from "node:test";
import assert from "node:assert/strict";
import {ESTACIONES,rangoDiaChile,normalizarEstacion,coberturaSegura,generarPrograma,escrituraAutorizada} from "../worker/gps-piloto.mjs";
import {now,mk} from "./muestras.mjs";
test("Las cinco estaciones reconocen únicamente destinos de su propia oficina",()=>{
 const cases=[
 ["sanfernando","Curicó","CUR","cur"],
 ["santiago","Santa Cruz","SCRZ","scrz"],
 ["curico","San Fernando","SFN","sanf"],
 ["rancagua","Santiago","STSU","stgo"],
 ["santacruz","Rancagua","RNC","rgua"]];
 for(const [office,city,code,destino] of cases){
  const a=normalizarEstacion({rides:[mk("r1",office,city,code)]},office,now);
  assert.equal(a.rows[0].destino,destino);assert.equal(a.rows[0].horaPlan,"08:30");
  assert.equal(a.rows[0].salida.hora,"08:41");assert.equal(a.rows[0].gps,false);
 }
});
test("San Fernando → Curicó · la consulta de las 12:45 conserva la estimación de las 12:52",()=>{
 // Horas publicadas por FlixBus el 23-12-2026, sin identificadores de vehículos.
 const consulta=Date.parse("2026-12-23T15:45:00Z");
 const viaje=mk("prueba-estimacion","sanfernando","Curicó","CUR","2026-12-23T15:35:00Z");
 const salida=viaje.calls[0].departure;
 salida.deviation={deviation_type:"ESTIMATED",deviation_timestamp:"2026-12-23T15:52:23Z",
  deviation_seconds:1043,updated_at:"2026-12-23T15:15:24Z"};
 const leer=()=>normalizarEstacion({rides:[viaje]},"sanfernando",consulta).rows[0];
 const r=leer();
 assert.equal(r.horaPlan,"12:35");
 assert.deepEqual(r.salida,{tipo:"ESTIMATED",hora:"12:52",segundos:1043,actualizado:Date.parse(salida.deviation.updated_at)});
 const programa=generarPrograma([r],[],[],null,consulta);
 assert.equal(programa.visibles[0].salida.hora,"12:52");
 for(const fecha of ["inválida","2026-12-23T15:50:00Z"]){
  salida.deviation.updated_at=fecha;
  assert.equal(leer().salida,null);
 }
 salida.deviation.updated_at="2026-12-23T15:15:24Z";
 salida.deviation.deviation_timestamp="2026-12-24T15:52:23Z";
 assert.equal(leer().salida,null);
 delete salida.deviation;
 const siguiente=generarPrograma([leer()],[],[],programa,consulta+300000);
 assert.equal(siguiente.visibles[0].salida,null);
 assert.equal(siguiente.visibles[0].slotIndex,programa.visibles[0].slotIndex);
});

test("No adivina destinos ni terminales y no toma horarios de otro día",()=>{
 const raw={rides:[mk("bad","santiago","Talca","TAL"),mk("b2","rancagua","Santiago","UNKNOWN"),mk("b3","santiago","Curicó","CUR","2026-11-21T11:30:00Z")]};
 assert.equal(normalizarEstacion(raw,"santiago",now).rows.length,0);
 assert.equal(normalizarEstacion(raw,"rancagua",now).rows.length,0);
});
test("Franja completa del día chileno, incluso cambio horario",()=>{
 for(const instant of ["2026-11-20T12:00:00Z","2026-04-05T12:00:00Z","2026-09-06T12:00:00Z"]){
  const n=Date.parse(instant),[start,end]=rangoDiaChile(n);
  assert.ok(start<n&&n<end);
  const fmt=new Intl.DateTimeFormat("en-CA",{timeZone:"America/Santiago",year:"numeric",month:"2-digit",day:"2-digit"});
  assert.equal(fmt.format(new Date(start)),fmt.format(new Date(n)));
  assert.equal(fmt.format(new Date(end)),fmt.format(new Date(n)));
  assert.notEqual(fmt.format(new Date(start-60000)),fmt.format(new Date(n)));
  assert.notEqual(fmt.format(new Date(end+60000)),fmt.format(new Date(n)));
 }
});
test("Rechaza lista vacía, pérdidas de destinos y primera programación sin respaldo validado",()=>{
 const rows=[{rideId:"a",destino:"cur",horaPlan:"08:30"},{rideId:"b",destino:"stgo",horaPlan:"09:30"}];
 assert.equal(coberturaSegura(rows,[],null),false);
 assert.equal(coberturaSegura([],[],null),false);
 assert.equal(coberturaSegura(rows.slice(0,1),rows,null),false);
});
test("Una revisión de GPS cambia la hora sin perder el índice del turno ya registrado",()=>{
 const row=[{rideId:"abc",destino:"cur",horaPlan:"08:30",tipo:"",terminal:"",salida:null,llegada:null,gps:false}];
 const base=[{destino:"cur",horaPlan:"08:30",slotIndex:42,tipo:"",terminal:""}];
 const first=generarPrograma(row,base,[{...base[0]}],null,now);
 assert.equal(first.visibles[0].slotIndex,42);
 const moved=generarPrograma([{...row[0],horaPlan:"08:45"}],base,[{...base[0]}],first,now+300000);
 assert.equal(moved.visibles[0].slotIndex,42);
 assert.equal(moved.visibles[0].horaPlan,"08:45");
 assert.equal(moved.actualizado,now+300000);
});

test("La escritura exige ambas autorizaciones y se limita a oficinas verificadas",()=>{
 assert.equal(escrituraAutorizada({PILOT_AUTO_HORARIOS:"true"},"curico"),false);
 assert.equal(escrituraAutorizada({PILOT_AUTO_OFICINAS:"curico"},"curico"),false);
 const env={PILOT_AUTO_HORARIOS:"true",PILOT_AUTO_OFICINAS:"curico, rancagua, desconocida"};
 assert.equal(escrituraAutorizada(env,"curico"),true);
 assert.equal(escrituraAutorizada(env,"rancagua"),true);
 assert.equal(escrituraAutorizada(env,"sanfernando"),false);
 assert.equal(escrituraAutorizada(env,"desconocida"),false);
});
test("Rechaza identidades repetidas y permite dos carreras distintas a la misma hora",()=>{
 const a={rideId:"a",destino:"cur",horaPlan:"08:30"};
 assert.equal(coberturaSegura([a,{...a}],[a],null),false);
 assert.equal(coberturaSegura([a,{...a,rideId:"b"}],[a],null),true);
 assert.equal(coberturaSegura([a,{...a,horaPlan:"09:30"}],[a],null),false);
 assert.equal(coberturaSegura([a,{...a,rideId:"b",horaPlan:"09:30"}],[a],null),true);
});

test("Un extra o un índice huérfano jamás se reasigna por coincidencia de hora",()=>{
 const r={rideId:"abc",destino:"cur",horaPlan:"08:30",tipo:"",terminal:""};
 const extras=[{...r,slotIndex:500000000000},{...r,slotIndex:1000000000001}];
 const p=generarPrograma([r],[],extras,null,now);
 assert.equal(p.visibles[0].slotIndex,500000000001);
 assert.throws(()=>generarPrograma([r],extras,[],null,now));
});
test("Dos ausencias consecutivas, interrupción y reaparición conservan reservas",()=>{
 const rows=["08:30","08:45","09:00","09:30"].map((horaPlan,i)=>({rideId:String(i),destino:"cur",horaPlan,tipo:"",terminal:""}));
 const base=rows.map((r,slotIndex)=>({...r,slotIndex}));
 const first=generarPrograma(rows,base,[],null,now);
 const menos=rows.filter(r=>r.rideId!=="1");
 const uno=generarPrograma(menos,base,[],first,now+300000);
 const hueco=generarPrograma(menos,base,[],uno,now+900000);
 assert.equal(hueco.visibles.length,4);
 const dos=generarPrograma(menos,base,[],hueco,now+1200000);
 assert.equal(dos.visibles.length,3);
 assert.equal(dos.reservas.length,4);
 const vuelta=generarPrograma(rows,base,[],dos,now+1500000);
 assert.equal(vuelta.visibles[1].slotIndex,1);
});
test("Rechaza fechas sin zona, paradas repetidas y paginación",()=>{
 const ride=mk("r1","santiago","Santa Cruz","SCRZ");
 const sinZona=mk("r1","santiago","Santa Cruz","SCRZ","2026-11-20T11:30:00");
 assert.equal(normalizarEstacion({rides:[sinZona]},"santiago",now).omitidas,1);
 assert.throws(()=>normalizarEstacion({rides:[ride],pagination:{total:2}},"santiago",now));
 ride.calls.push({...ride.calls[0],sequence:3});
 assert.equal(normalizarEstacion({rides:[ride]},"santiago",now).omitidas,1);
});

import {prepararRespaldo} from "../pilot/respaldo.mjs";
import {DatabaseSync} from "node:sqlite";
import {readFileSync} from "node:fs";
test("La importación offline solo inicializa un grupo vacío de la oficina correcta",()=>{
 const db=new DatabaseSync(":memory:");
 try{
  db.exec(readFileSync("pilot/nueva-oficina.sql","utf8"));
  db.exec(readFileSync("pilot/identidad/santiago.sql","utf8"));
  const payload={rides:[mk("privado","santiago","Santa Cruz","SCRZ")]};
  const sql=prepararRespaldo("santiago","2026-11-20",payload);
  assert.ok(!sql.includes("privado"));
  assert.throws(()=>prepararRespaldo("curico","2026-11-20",payload));
  assert.throws(()=>prepararRespaldo("santiago","2026-11-21",payload));
  db.exec(sql);db.exec(sql);
  assert.equal(db.prepare("SELECT count(*) AS n FROM horarios").get().n,1);
  assert.equal(db.prepare("SELECT hora_plan FROM horarios").get().hora_plan,"08:30");
  const otro=prepararRespaldo("curico","2026-11-20",{rides:[mk("r1","curico","San Fernando","SFN")]});
  db.exec("DELETE FROM horarios");db.exec(otro);
  assert.equal(db.prepare("SELECT count(*) AS n FROM horarios").get().n,0);
 }finally{db.close()}
});

import {oficinaProgramada} from "../worker/gps-piloto.mjs";
test("Cron escalonado reparte cada ventana entre las cinco estaciones, también con horario de invierno",()=>{
 for(const start of ["2026-11-20T03:00:00Z","2026-06-01T04:00:00Z"]){
  const inicio=Date.parse(start),adelanto=new Map(),conteo={};
  const turno=(ts,delay=0,cron="* * * * *")=>oficinaProgramada({scheduledTime:ts,cron},ts+delay);
  for(let minuto=0;minuto<1440;minuto++){
   const ts=inicio+minuto*60000,o=turno(ts,10000);
   const paso=minuto<10||(minuto>=300&&minuto<1300)?1:2;
   if(minuto%paso){assert.equal(o,null);continue}
   assert.equal(o,["sanfernando","santiago","curico","rancagua","santacruz"][(minuto/paso)%5]);
   if(adelanto.has(o))assert.ok(ts-adelanto.get(o)>=300000&&ts-adelanto.get(o)<=600000);
   adelanto.set(o,ts);
   conteo[o]=(conteo[o]||0)+1;
  }
  assert.deepEqual(conteo,{sanfernando:245,santiago:245,curico:245,rancagua:245,santacruz:245});
  assert.equal(turno(inicio,0,"*/5 * * * *"),null);
  assert.equal(turno(inicio,61000),null);
  assert.equal(turno(inicio,-1),null);
 }
});

import {leerPrograma} from "../shared/programa.mjs";
import {motivoCobertura} from "../worker/gps-piloto.mjs";
test("Curicó · dos carreras simultáneas conservan índices y no absorben un registro previo ambiguo",()=>{
 const rides=["uno","dos"].map(id=>mk(id,"curico","San Fernando","SFN"));
 const {rows,fecha}=normalizarEstacion({rides},"curico",now);
 const base=[{destino:"sanf",horaPlan:"08:30",slotIndex:4}];
 const primero=generarPrograma(rows,base,base,null,now);
 const doc={...primero,fecha,estacion:ESTACIONES.curico.id};
 const validado=leerPrograma(JSON.stringify(doc),"curico",fecha);
 assert.equal(validado.visibles.length,2);
 assert.equal(new Set(validado.visibles.map(r=>r.slotIndex)).size,2);
 assert.ok(validado.visibles.every(r=>r.slotIndex!==4));
 const corrupto=structuredClone(doc);
 corrupto.reservas[0].slotIndex=corrupto.reservas[1].slotIndex;
 assert.equal(leerPrograma(JSON.stringify(corrupto),"curico",fecha),null);
 const siguiente=generarPrograma([{...rows[1],horaPlan:"08:50"},rows[0]],base,base,validado,now+300000);
 for(const r of siguiente.visibles)
  assert.equal(r.slotIndex,primero.visibles.find(t=>t.rideId===r.rideId).slotIndex);
 assert.throws(()=>prepararRespaldo("curico","2026-11-20",{rides}),/simultáneos/);
 assert.equal(motivoCobertura([],base,null),"sin_salidas");
 assert.equal(motivoCobertura(rows,[{...base[0],destino:"stgo"}],null),"destino_ausente");
 assert.equal(motivoCobertura(rows,[{...base[0],horaPlan:"05:30"}],null),"extremos_del_dia");
});

test("El modo opcional de diez minutos respeta turnos, horarios de Chile y límites de peticiones",()=>{
 for(const inicio of ["2026-06-01T04:00:00Z","2026-11-20T03:00:00Z"]){
  const prev=new Map(),totales={},base=Date.parse(inicio);
  for(let m=0;m<1440;m++){
   const ts=base+m*60000;
   const turno=(minutos,cron)=>oficinaProgramada({scheduledTime:ts,cron},ts+15000,minutos);
   assert.equal(turno(10,"* * * * *"),null);
   assert.equal(turno(5,"*/2 * * * *"),null);
   assert.equal(turno(0,"* * * * *"),null);
   const o=turno(10,"*/2 * * * *");
   if(m%2===1){assert.equal(o,null);continue}
   assert.ok(Object.hasOwn(ESTACIONES,o));
   if(prev.has(o))assert.equal(ts-prev.get(o),600000);
   prev.set(o,ts);totales[o]=(totales[o]||0)+1;
  }
  assert.deepEqual(totales,{sanfernando:144,santiago:144,curico:144,rancagua:144,santacruz:144});
 }
});

test("Una baja exige dos ciclos válidos del mismo modo, sin confundir una consulta fallida con una baja",()=>{
 const rows=["08:30","08:45","09:00","09:30"].map((horaPlan,i)=>({rideId:String(i),destino:"cur",horaPlan,tipo:"",terminal:""}));
 const menos=rows.slice(1);
 const inicial=generarPrograma(rows,[],[],null,now,10);
 const pendiente=generarPrograma(menos,[],[],inicial,now+600000,10);
 assert.equal(pendiente.visibles.length,4);
 const prueba=(minutos,espera)=>generarPrograma(menos,[],[],pendiente,now+600000+espera*60000,minutos).visibles.length;
 assert.equal(prueba(10,10),3);
 assert.equal(prueba(10,20),4);
 assert.equal(prueba(5,5),4);
 assert.equal(prueba(10,5),4);
});

test("Una ruta ajena al catálogo no se confunde con una salida inválida ni con una estación cruzada",()=>{
 const bien=mk("a","santiago","Santa Cruz","SCRZ");
 const ajena=mk("b","santiago","Talca","TAL");
 const cruzada=mk("c","curico","Santiago","STSU");
 const incompleta=mk("d","santiago","","");
 const dato=normalizarEstacion({rides:[bien,ajena,cruzada,incompleta]},"santiago",now);
 assert.equal(dato.fueraDeRed,1);
 assert.equal(dato.omitidas,2);
 assert.deepEqual(dato.rows.map(r=>r.rideId),["a"]);
});

test("Curicó · filtra las dos medianoches locales y conserva las salidas válidas aunque cambie el día UTC",()=>{
 const salida=(id,ts)=>mk(id,"curico","San Fernando","SFN",ts);
 const rides=[salida("ayer","2026-11-20T02:59:59Z"),salida("inicio","2026-11-20T03:00:00Z"),
  salida("fin","2026-11-21T02:59:59Z"),salida("mañana","2026-11-21T03:00:00Z")];
 const d=normalizarEstacion({rides},"curico",now);
 assert.deepEqual(d.rows.map(x=>[x.rideId,x.horaPlan]),[["inicio","00:00"],["fin","23:59"]]);
 assert.equal(d.otroDia,2);
 assert.equal(d.omitidas,0);
 const invalidas=[salida("mal","2026-11-31T01:30:00Z"),salida("lejos","2026-11-23T11:30:00Z"),mk("otra","santiago","San Fernando","SFN")];
 const mal=normalizarEstacion({rides:[...rides,...invalidas]},"curico",now);
 assert.deepEqual(mal.descartes,["hora","fecha","estacion"]);
 assert.equal(mal.omitidas,3);
 assert.equal(mal.otroDia,2);
});

test("Curicó conserva también las salidas hacia Valdivia y Puerto Montt",()=>{
 const datos=normalizarEstacion({rides:[mk("v","curico","Valdivia","V"),mk("p","curico","Puerto Montt","P")]},"curico",now);
 assert.deepEqual(datos.rows.map(x=>x.destino),["valdivia","pmontt"]);
 assert.equal(datos.fueraDeRed,0);
});
test("Santiago reconoce la salida de Terminal Sur hacia San Borja sin importar salidas desde San Borja",()=>{
 const ida=mk("ida","santiago","Santiago","SNTG");
 ida.calls[0].stop.code="STSU";
 const ajena=mk("otro","santiago","Curicó","CUR");
 ajena.calls[0].stop.code="SNTG";
 const datos=normalizarEstacion({rides:[ida,ajena]},"santiago",now);
 assert.deepEqual(datos.rows.map(x=>[x.rideId,x.destino,x.terminal]),[["ida","stgo","san-borja"]]);
 assert.equal(datos.omitidas,1);
});

test("Programado conserva una sola salida sin GPS y mantiene las paradas intermedias en orden",()=>{
 const viaje=mk("prueba","santacruz","Santiago","STSU");
 delete viaje.calls[0].departure.deviation;
 viaje.calls[1].sequence=4;
 viaje.calls[1].stop.id=ESTACIONES.santiago.id;
 viaje.calls.push({sequence:3,stop:{id:ESTACIONES.rancagua.id}},{sequence:2,stop:{id:ESTACIONES.sanfernando.id}});
 const {rows}=normalizarEstacion({rides:[viaje]},"santacruz",now);
 const {visibles}=generarPrograma(rows,[],[],null,now);
 assert.equal(visibles.length,1);
 assert.deepEqual(visibles[0].via,["sanfernando","rancagua"]);
 assert.equal(visibles[0].hasta,"santiago");
 assert.equal(visibles[0].tipo,"indirecto");
 assert.equal(visibles[0].gps,false);
 assert.equal(visibles[0].salida,null);
 viaje.calls[1].stop={city:{name:"Santiago"},code:"SNTG"};
 assert.equal(normalizarEstacion({rides:[viaje]},"santacruz",now).rows[0].hasta,null);
});

test("Curicó · una cancelación explícita no afecta otra salida a la misma hora ni confunde los programados",()=>{
 // Casos simulados, con el campo que usa el listado de salidas de FlixBus.
 const cancelada=mk("cancelada","curico","Santiago","STSU");
 const activa=mk("activa","curico","Santiago","SNTG");
 const otra=mk("otra","curico","Santiago","STSU");
 const desviacion={deviation_class:"CANCELLED"};
 cancelada.status={deviation:desviacion};
 delete activa.calls[0].departure.deviation;
 activa.calls[1].arrival={deviation:desviacion};
 otra.calls[0].arrival={deviation:desviacion};
 const leer=()=>normalizarEstacion({rides:[cancelada,activa,otra]},"curico",now);
 const {rows,fecha}=leer();
 const p=generarPrograma(rows,[],[],null,now);
 const doc={...p,fecha,estacion:ESTACIONES.curico.id};
 const visibles=leerPrograma(JSON.stringify(doc),"curico",fecha).visibles;
 assert.deepEqual(visibles.filter(r=>r.canceladoGPS).map(r=>r.rideId),["cancelada"]);
 assert.equal(visibles.find(r=>r.canceladoGPS).salida,null);
 assert.equal(new Set(visibles.map(r=>r.slotIndex)).size,3);
 assert.equal(visibles.find(r=>r.rideId==="activa").gps,false);
 delete cancelada.status;
 cancelada.calls[0].departure.deviation=desviacion;
 assert.equal(leer().rows[0].canceladoGPS,true);
 cancelada.calls[0].departure.deviation={deviation_class:"LATE"};
 const vuelta=generarPrograma(leer().rows,[],[],p,now+300000);
 assert.ok(vuelta.visibles.every(r=>!r.canceladoGPS));
 assert.equal(vuelta.visibles.find(r=>r.rideId==="cancelada").slotIndex,visibles.find(r=>r.canceladoGPS).slotIndex);
 doc.visibles[0].canceladoGPS="false";
 assert.equal(leerPrograma(JSON.stringify(doc),"curico",fecha),null);
});

test("Cada estación toma únicamente la cancelación de su salida y conserva la baja explícita si deja de aparecer",()=>{
 for(const [o,ciudad,codigo] of [["santiago","Curicó","CUR"],["rancagua","Curicó","CUR"],
  ["sanfernando","Santiago","STSU"],["santacruz","Santiago","STSU"],["curico","Santiago","STSU"]]){
  const a=mk("a",o,ciudad,codigo),b=mk("b",o,ciudad,codigo,"2026-11-20T12:30:00Z");
  a.calls[0].departure.deviation={deviation_class:"CANCELLED"};
  const {rows}=normalizarEstacion({rides:[a,b]},o,now);
  const previo=generarPrograma(rows,[],[],null,now);
  const primera=generarPrograma(rows.slice(1),[],[],previo,now+300000);
  const segunda=generarPrograma(rows.slice(1),[],[],primera,now+600000);
  assert.equal(segunda.visibles.find(r=>r.rideId==="a").canceladoGPS,true);
  assert.ok(!segunda.visibles.find(r=>r.rideId==="b").canceladoGPS);
  assert.throws(()=>generarPrograma([],[],[],segunda,now+900000));
 }
});
