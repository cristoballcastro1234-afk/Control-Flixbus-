import {ESTACIONES,leerPrograma} from "../../shared/programa.mjs";
import {horaValida} from "./dia";
import {notificar,type Entorno} from "./oficinas";

type Viaje={rideId:string;destino:string;tipo:string;terminal:string;horaPlan:string;slotIndex:number};
export type DiaOficial={visibles:Viaje[];ausencias:string[];actualizado:number};
type Registro={slotIndex:number;horaReal:string};
export type Paso={programada:string;real:string;minutos:number};

const minutos=(hora:string)=>Number(hora.slice(0,2))*60+Number(hora.slice(3));

// Ambos programas ya se validaron contra la fecha chilena y el UUID
// de la parada. No aproximar por hora, número de máquina o posición de fila.
export function tramos(curico:DiaOficial,sanfernando:DiaOficial){
 const ausentes=new Set([...curico.ausencias,...sanfernando.ausencias]);
 const desde=new Map(curico.visibles.filter(r=>r.destino==="stgo").map(r=>[r.rideId,r]));
 const pares=new Map<number,Viaje>();
 for(const sf of sanfernando.visibles){
  const cur=desde.get(sf.rideId);
  if(!cur||ausentes.has(sf.rideId)||sf.destino!=="stgo"||
     !cur.terminal||cur.terminal!==sf.terminal||cur.horaPlan>=sf.horaPlan)continue;
  pares.set(sf.slotIndex,cur);
 }
 return pares;
}

// En una actualización sin cambios locales también se comprueba Curicó.
// El navegador solo recibe una marca opaca, sin el contador de la otra oficina.
export async function marcaPaso(db:D1Database|undefined,sid:string){
 if(!db)return "";
 try{
  const fila=await db.prepare(`SELECT revision FROM sync_estado JOIN piloto USING(id)
   WHERE id=1 AND oficina='curico' AND estacion=?
   AND EXISTS(SELECT 1 FROM sqlite_schema WHERE type='table' AND name='v3_turnos')`)
   .bind(ESTACIONES.curico.id).first<{revision:number}>();
  if(!fila||!Number.isSafeInteger(fila.revision))return "";
  const bytes=new TextEncoder().encode(JSON.stringify(["paso",sid,fila.revision]));
  const hash=await crypto.subtle.digest("SHA-256",bytes);
  return Array.from(new Uint8Array(hash).slice(0,16),x=>x.toString(16).padStart(2,"0")).join("");
 }catch{return ""}
}

function fuente(db:D1Database,oficina:"curico"|"sanfernando",fecha:string){
 return db.prepare(`SELECT validado,datos FROM piloto JOIN programacion_oficial USING(id)
  WHERE id=1 AND oficina=? AND estacion=? AND fecha=?`).bind(oficina,ESTACIONES[oficina].id,fecha);
}
type Documento={validado:number;datos:string};
function leer(fila:Documento|undefined|null,oficina:"curico"|"sanfernando",fecha:string):DiaOficial|null{
 if(!fila||!Number.isSafeInteger(fila.validado)||fila.validado>Date.now())return null;
 const doc=leerPrograma(fila.datos,oficina,fecha);
 return doc&&doc.actualizado<=fila.validado?doc:null;
}

export async function salidasCurico(db:D1Database,fecha:string,sf:DiaOficial){
 const avisos=new Map<number,Paso>();
 // La operación y el horario de origen se leen juntos. Solo las horas
 // de salidas efectivas, sin datos de personal, notas ni fichas completas.
 const [programa,turnos]=await db.batch<Documento|Registro>([
  fuente(db,"curico",fecha),
  db.prepare(`SELECT slot_index AS slotIndex,hora_real AS horaReal FROM v3_turnos
   WHERE fecha=? AND destino='stgo' AND eliminado=0 AND cancelado=0 AND hora_real<>''`).bind(fecha)
 ]);
 const cur=leer(programa.results[0] as Documento|undefined,"curico",fecha);
 if(!cur)return avisos;
 const registros=new Map((turnos.results as Registro[]).map(t=>[t.slotIndex,t.horaReal]));
 for(const [slot,viaje] of tramos(cur,sf)){
  const real=registros.get(viaje.slotIndex);
  if(!horaValida(real))continue;
  const programada=viaje.horaPlan;
  avisos.set(slot,{programada,real,minutos:minutos(real)-minutos(programada)});
 }
 return avisos;
}

// El WebSocket solo comunica "cambio" al grupo autorizado. Se vuelve a
// consultar el estado incluso para correcciones, borrados y cancelaciones.
export async function avisarPaso(env:Entorno,fecha:string,cur:DiaOficial,slotIndex:number){
 if(!env.REALTIME||!env.GPS_SANFERNANDO)return;
 try{
  const fila=await fuente(env.GPS_SANFERNANDO,"sanfernando",fecha).first<Documento>();
  const sf=leer(fila,"sanfernando",fecha);
  if(sf&&[...tramos(cur,sf).values()].some(r=>r.slotIndex===slotIndex))
   await notificar(env,"sanfernando");
 }catch{console.warn("Aviso de paso pendiente de actualización periódica")}
}
