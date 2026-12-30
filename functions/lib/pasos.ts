import {ESTACIONES,leerPrograma} from "../../shared/programa.mjs";
import {horaValida} from "./dia";
import {OFICINAS,baseOficina,notificar,oficinaValida,type Entorno,type Oficina} from "./oficinas";
import {operacion,type Operacion} from "./operacion";

type Viaje={rideId:string;destino:string;tipo:string;terminal:string;horaPlan:string;slotIndex:number;
 via?:Oficina[];hasta?:Oficina|null;horaFinal?:string|null;gps?:boolean;canceladoGPS?:boolean};
export type DiaOficial={visibles:Viaje[];ausencias:string[];actualizado:number};
type Registro={destino:string;slotIndex:number;horaReal:string;busNum:string;horaLlegada:string};
type Paso={oficina:string;programada:string;real:string|null;minutos:number|null;
 busNum:string;horaLlegada:string|null};
type Reporte={viaje:Viaje;paso:Paso};
type Llegada={programada:string|null;pasos:Paso[];dePaso:boolean;destino:string};
type Fuente={o:Oficina;db:Operacion;revision:number};
const minutos=(h:string)=>Number(h.slice(0,2))*60+Number(h.slice(3));
const clave=(r:Registro|Viaje)=>r.destino+":"+r.slotIndex;
const destinos:Record<Oficina,string>={santiago:"stgo",sanfernando:"sanf",curico:"cur",santacruz:"scrz",rancagua:"rgua"};

export function paradas(r:Viaje){
 return Array.isArray(r.via)?r.via.filter(oficinaValida).map(o=>
  o==="rancagua"?"Terminal de Rancagua":OFICINAS[o].nombre):[];
}
function esFinal(r:Viaje,o:Oficina){
 return r.hasta===o&&destinos[o]===r.destino&&(o!=="santiago"||r.terminal==="sur");
}
// Los dos programas se validan por UUID y fecha local antes de comparar.
// La ruta de origen debe pasar por la oficina receptora. En documentos del
// formato anterior se exige igualmente el mismo viaje, terminal y sentido.
function mismoTramo(antes:Viaje,local:Viaje,o:Oficina){
 return !antes.canceladoGPS&&!local.canceladoGPS&&antes.rideId===local.rideId&&antes.destino===local.destino&&antes.terminal===local.terminal&&
  antes.horaPlan<local.horaPlan&&(antes.via===undefined||Array.isArray(antes.via)&&antes.via.includes(o));
}
export function hayEnlace(desde:DiaOficial,hacia:DiaOficial,o:Oficina){
 const ausentes=new Set([...desde.ausencias,...hacia.ausencias]);
 const viajes=new Map(hacia.visibles.map(r=>[r.rideId,r]));
 return desde.visibles.some(r=>{
  const local=viajes.get(r.rideId);
  return !ausentes.has(r.rideId)&&local&&mismoTramo(r,local,o);
 });
}

// Una marca opaca por sesión. La consulta periódica normal lee únicamente
// las revisiones, sin descargar los registros de las otras cuatro oficinas.
export async function estadoPasos(env:Entorno,oficina:Oficina,fecha:string,sid:string){
 const otras=(Object.keys(OFICINAS) as Oficina[]).filter(o=>o!==oficina);
 const datos=await Promise.all(otras.map(async o=>{
  const base=baseOficina(env,o);
  if(!base)return null;
  const db=operacion(base,o);
  try{
   const fila=await db.prepare(`SELECT revision FROM sync_estado JOIN piloto USING(id)
    WHERE id=1 AND oficina=? AND estacion=?`).bind(o,ESTACIONES[o].id).first<{revision:number}>();
   if(fila&&Number.isSafeInteger(fila.revision))return {o,db,revision:fila.revision};
  }catch{/* Una oficina caída no impide guardar en las demás. */}
  return null;
 }));
 const fuentes=datos.filter((x):x is Fuente=>!!x);
 const bytes=new TextEncoder().encode(JSON.stringify(["pasos",sid,fecha,oficina,datos.map(f=>f?.revision)]));
 const hash=await crypto.subtle.digest("SHA-256",bytes);
 const marca=Array.from(new Uint8Array(hash).slice(0,16),x=>x.toString(16).padStart(2,"0")).join("");
 return {fuentes,marca};
}

type Documento={validado:number;datos:string;revision:number};
// Solo se reutilizan marcaciones de servicios oficiales, nunca objetos D1,
// notas, usuarios o promesas entre peticiones. Una entrada por oficina.
const cache=new Map<Oficina,{fecha:string;revision:number;salidas:Reporte[]}>();
async function despachos({o,db,revision}:Fuente,fecha:string):Promise<Reporte[]>{
 const anterior=cache.get(o);
 if(anterior?.fecha===fecha&&anterior.revision===revision)return anterior.salidas;
 if(anterior&&anterior.fecha!==fecha)cache.delete(o);
 const [programa,turnos]=await db.batch<Documento|Registro>([
  db.prepare(`SELECT validado,datos,revision FROM piloto JOIN programacion_oficial USING(id)
   JOIN sync_estado USING(id) WHERE id=1 AND oficina=? AND estacion=? AND fecha=?`)
   .bind(o,ESTACIONES[o].id,fecha),
  db.prepare(`SELECT destino,slot_index AS slotIndex,hora_real AS horaReal,
    hora_llegada AS horaLlegada,bus_num AS busNum FROM turnos
   WHERE fecha=? AND eliminado=0 AND cancelado=0
   AND (hora_real<>'' OR hora_llegada<>'' OR bus_num<>'')`).bind(fecha)
 ]);
 const doc=programa.results[0] as Documento|undefined;
 if(!doc||!Number.isSafeInteger(doc.validado)||doc.validado>Date.now())return [];
 const dia:DiaOficial|null=leerPrograma(doc.datos,o,fecha);
 if(!dia||dia.actualizado>doc.validado)return [];
 const registros=new Map((turnos.results as Registro[]).map(r=>[clave(r),r]));
 const ausentes=new Set(dia.ausencias),salidas:Reporte[]=[];
 for(const r of dia.visibles){
  const t=registros.get(clave(r));
  if(!t||r.canceladoGPS||ausentes.has(r.rideId))continue;
  const real=horaValida(t.horaReal)?t.horaReal:null;
  const horaLlegada=horaValida(t.horaLlegada)?t.horaLlegada:null;
  const busNum=typeof t.busNum==="string"?t.busNum.trim().slice(0,30):"";
  if(!real&&!horaLlegada&&!busNum)continue;
  const {rideId,destino,slotIndex,terminal,tipo,horaPlan,via,hasta,horaFinal}=r;
  salidas.push({viaje:{rideId,destino,slotIndex,terminal,tipo,horaPlan,via,hasta,horaFinal},
   paso:{oficina:OFICINAS[o].nombre,programada:horaPlan,real,horaLlegada,busNum,
    minutos:real?minutos(real)-minutos(horaPlan):null}});
 }
 cache.set(o,{fecha,revision:doc.revision,salidas});
 return salidas;
}

export async function obtenerPasos(estado:Awaited<ReturnType<typeof estadoPasos>>,fecha:string,o:Oficina,local:DiaOficial|null,detalle:boolean){
 const propias=new Map(local?.visibles.map(r=>[r.rideId,r]));
 const ausentes=new Set(local?.ausencias);
 const pasos:Record<string,Paso[]>={},finales=new Map<string,Llegada>();
 const fuentes=await Promise.allSettled(estado.fuentes.map(f=>despachos(f,fecha)));
 let paso=estado.marca;
 for(const [i,fuente] of fuentes.entries()){
  if(fuente.status==="rejected"){
   // Una sucursal sin primer acceso todavía no tiene tabla operativa.
   // Ante errores transitorios, forzar una nueva lectura en el próximo ciclo.
   if(String(fuente.reason).includes("no such table: v3_turnos")){
    const {o,revision}=estado.fuentes[i];
    cache.set(o,{fecha,revision,salidas:[]});
   }else paso="";
   continue;
  }
  for(const {viaje:r,paso:aviso} of fuente.value){
   if(ausentes.has(r.rideId)||(!detalle&&!aviso.real))continue;
   const aqui=propias.get(r.rideId);
   if(aqui){
    if(mismoTramo(r,aqui,o))(pasos[clave(aqui)]??=[]).push(aviso);
   }else if(esFinal(r,o)||(detalle&&Array.isArray(r.via)&&r.via.includes(o))){
    // El UUID de la parada consta en la ruta oficial. Si aún no hay una
    // fila local de la misma carrera, mostrar el aviso sin crear otra salida.
    const dePaso=!esFinal(r,o);
    const destino=r.destino==="stgo"?(r.terminal==="sur"?"Terminal Sur":"San Borja"):
     (OFICINAS[estado.fuentes[i].o].destinos as Record<string,string>)[r.destino];
    const llegada=finales.get(r.rideId)??{dePaso,destino,
     programada:!dePaso&&horaValida(r.horaFinal)?r.horaFinal:null,pasos:[] as Paso[]};
    llegada.pasos.push(aviso);
    finales.set(r.rideId,llegada);
   }
  }
 }
 const llegadas=[...finales.values()].filter(v=>v.pasos.some(p=>p.real));
 for(const lista of [...Object.values(pasos),...llegadas.map(l=>l.pasos)])
  lista.sort((a,b)=>a.programada.localeCompare(b.programada));
 llegadas.sort((a,b)=>(a.programada??a.pasos[0].programada).localeCompare(b.programada??b.pasos[0].programada));
 return {paso,pasos,llegadas,avisosParciales:!paso||fuentes.length<4};
}

// El socket indica que hay cambios. La API autenticada resuelve los avisos
// autorizados, también al corregir, anular o quitar una salida.
export async function avisarPaso(env:Entorno,origen:Oficina,dia:DiaOficial,destino:string,id:number){
 if(!env.REALTIME)return;
 const r=dia.visibles.find(r=>r.destino===destino&&r.slotIndex===id);
 if(!r||dia.ausencias.includes(r.rideId))return;
 const siguientes=new Set(Array.isArray(r.via)?r.via.filter(oficinaValida):[]);
 if(oficinaValida(r.hasta)&&esFinal(r,r.hasta))siguientes.add(r.hasta);
 siguientes.delete(origen);
 await Promise.all([...siguientes].map(o=>notificar(env,o)));
}
