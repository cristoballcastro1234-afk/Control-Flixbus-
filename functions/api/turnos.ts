import {estacionesOficina} from "../lib/estaciones";
import {OFICINAS,destinoValido,type Oficina} from "../lib/oficinas";

import { diaChile, limpiarDias, horaValida, json, cuerpo, origenValido } from "../lib/dia";
import type { Sesion } from "./auth";
import {leerPrograma} from "../../shared/programa.mjs";
import {telemetria} from "./gps";
type Env={REALTIME?:DurableObjectNamespace};
type Contexto = {sesion:Sesion|null;office:Oficina;officeDb:D1Database};
type Turno = {destino:string;slotIndex:number;horaPlan:string;busNum:string;horaLlegada:string;horaReal:string;cancelado:number|boolean;eliminado:number|boolean;tipo:string|null;terminal:string|null;motivo:string;observacion:string;updatedAt:string;updatedBy:string};
type Horario = {destino:string;slotIndex:number;horaPlan:string;tipo:string;terminal:string};
type ProgramaOficial={visibles:(Horario & Parameters<typeof telemetria>[0][number])[];reservas:Horario[];actualizado:number};
const estadoSQL="SELECT revision,limpieza,validado,lote FROM sync_estado JOIN piloto USING(id) WHERE id=1";
type Estado={revision:number;limpieza:string;validado:number;lote:string|null};
function confirmacion(estado:Estado){
 const marca=estado.lote?.match(/^pendiente(10)?:(\d+):[a-f0-9]{64}$/);
 const instante=Number(marca?.[2]),ahora=Date.now();
 const hasta=instante+(marca?.[1]?12:7)*60000;
 return instante<=ahora&&ahora<=hasta
  ?{gpsPendiente:instante,gpsPendienteHasta:hasta}
  :{gpsPendiente:null,gpsPendienteHasta:null};
}
const campos = {busNum:"bus_num",horaLlegada:"hora_llegada",horaReal:"hora_real",cancelado:"cancelado",eliminado:"eliminado",motivo:"motivo",observacion:"observacion"} as const;
type Campo = keyof typeof campos;
const seleccionar = "SELECT destino,slot_index AS slotIndex,hora_plan AS horaPlan,bus_num AS busNum,hora_llegada AS horaLlegada,hora_real AS horaReal,cancelado,eliminado,tipo,terminal,motivo,observacion,updated_at AS updatedAt,updated_by AS updatedBy FROM turnos";
const horarios = "SELECT destino,slot_index AS slotIndex,hora_plan AS horaPlan,tipo,terminal FROM horarios";
function vista(t:Turno,h?:Horario) {return {...t, horaPlan:(h?.horaPlan||t.horaPlan).padStart(5,"0"),cancelado:!!t.cancelado,eliminado:!!t.eliminado,tipo:t.destino==="stgo"?(h?h.tipo||"directo":t.tipo||"directo"):"",terminal:t.destino==="stgo"?(h?h.terminal||"sur":t.terminal||"sur"):"",manual:!h};}
export const onRequestGet:PagesFunction<Env,string,Contexto> = async ({env,data,request}) => {
 if(!data.sesion)return json({error:"No autenticado"},401);
 const dia=diaChile();
 const params=new URL(request.url).searchParams;
 const estado=await data.officeDb.prepare(estadoSQL).first<Estado>();
 if(!estado)return json({error:"Falta configurar la sincronización"},503);
 // Solo el primer acceso de cada día ejecuta la limpieza de respaldo.
 // El Cron independiente permanece activo aun sin visitantes.
 if(estado.limpieza!==dia.fecha){
  await limpiarDias(data.officeDb);
  if(diaChile().fecha!==dia.fecha)return json({error:"Cambió el día operativo. Reintenta."},409);
  await data.officeDb.prepare("UPDATE sync_estado SET limpieza=? WHERE id=1 AND limpieza<>?").bind(dia.fecha,dia.fecha).run();
 }
 if(params.get("accion")==="actividad"){
  const r=await data.officeDb.prepare("SELECT id,destino,slot_index AS slotIndex,usuario,momento,anterior,nuevo FROM actividad_dia WHERE fecha=? ORDER BY id DESC LIMIT 250").bind(dia.fecha).all();
  return json({fecha:dia.fecha,actividad:r.results});
 }
 const meta={...dia,now:Date.now(),usuario:data.sesion.usuario,rol:data.sesion.rol,gpsHabilitado:true,realtime:!!env.REALTIME,estaciones:estacionesOficina(data.office),oficina:data.office,oficinaNombre:OFICINAS[data.office].nombre,destinos:OFICINAS[data.office].destinos,oficinas:Object.entries(OFICINAS).filter(([id])=>data.sesion!.rol==="admin"||id===data.office).map(([id,o])=>({id,nombre:o.nombre}))};
 if(estado.limpieza===dia.fecha && params.get("fecha")===dia.fecha && params.get("revision")===String(estado.revision)){
  return json({...meta,revision:estado.revision,gpsValidado:estado.validado,...confirmacion(estado),sinCambios:true});
 }
 // La revisión y las filas se leen en una misma transacción D1, para no
 // marcar como recibido un cambio que no está incluido en la respuesta.
 const statements=[
 data.officeDb.prepare(estadoSQL),
 // Con programación oficial no escanear el horario permanente en cada cambio.
 data.officeDb.prepare(horarios+" WHERE grupo=? AND NOT EXISTS(SELECT 1 FROM programacion_oficial WHERE id=1 AND fecha=?) ORDER BY hora_plan").bind(dia.grupo,dia.fecha),
 data.officeDb.prepare(seleccionar+" WHERE fecha=?").bind(dia.fecha)
 ];
 const [rev,h,t,o]=await data.officeDb.batch<Estado|Horario|Turno|{datos:string}>([
  ...statements,data.officeDb.prepare("SELECT datos FROM programacion_oficial WHERE id=1 AND fecha=?").bind(dia.fecha)
 ]);
 if(diaChile().fecha!==dia.fecha)return json({error:"Cambió el día operativo. Reintenta."},409);
 const revision=Number((rev.results[0] as {revision:number}|undefined)?.revision);
 if(!Number.isSafeInteger(revision))return json({error:"Revisión inválida"},503);
 let respaldo=h.results as Horario[];
 const ts=t.results as Turno[];
 const gpsValidado=(rev.results[0] as Estado).validado;
 const doc:ProgramaOficial|null=leerPrograma((o.results[0] as {datos:string}|undefined)?.datos,data.office,dia.fecha);
 const oficial=doc&&doc.actualizado<=gpsValidado?doc:null;
 if(!oficial&&o.results.length){
  const [control,base]=await data.officeDb.batch<Estado|Horario>([
   data.officeDb.prepare(estadoSQL),
   data.officeDb.prepare(horarios+" WHERE grupo=? ORDER BY hora_plan").bind(dia.grupo)
  ]);
  if((control.results[0] as Estado).revision!==revision||diaChile().fecha!==dia.fecha)
   return json({error:"Cambió el tablero. Reintenta."},409);
  respaldo=base.results as Horario[];
 }
 const hs=oficial?oficial.visibles.map(r=>({destino:r.destino,slotIndex:r.slotIndex,horaPlan:r.horaPlan,tipo:r.tipo,terminal:r.terminal})):respaldo;
 const porId=new Map(ts.map(r=>[r.destino+":"+r.slotIndex,r]));
 const totales=new Map<string,number>(),orden=new Map<string,number>();
 if(oficial)for(const h of hs){
  const grupo=h.destino+":"+h.horaPlan;
  totales.set(grupo,(totales.get(grupo)||0)+1);
 }
 const oficialesPorSlot=new Map((oficial?.visibles||[]).map(r=>[r.destino+":"+r.slotIndex,r]));
 const rows=hs.map(r=>{
  const grupo=r.destino+":"+r.horaPlan,total=totales.get(grupo)||0;
  const ordenGrupo=(orden.get(grupo)||0)+1;
  if(total>1)orden.set(grupo,ordenGrupo);
  const k=r.destino+":"+r.slotIndex;
  const real=porId.get(k); porId.delete(k);
  const base=vista(real||{...r,busNum:"",horaLlegada:"",horaReal:"",cancelado:false,eliminado:false,motivo:"",observacion:"",updatedAt:"",updatedBy:""},r);
  const canceladoOficial=oficialesPorSlot.get(k)?.canceladoOficial===true;
  return {...base,cancelado:base.cancelado||canceladoOficial,canceladoOficial,...(oficial?{horaPlan:r.horaPlan,oficial:true}:{}),...(total>1?{simultanea:ordenGrupo+"/"+total}:{})};
 });
 // Los registros diarios heredados pueden tener un ID distinto al del horario.
 // Si existe una coincidencia inequívoca por destino y hora, usar sus metadatos
 // pero conservar el ID del registro (y su condición de extra) para no perder datos.
 const porHora=new Map<string,Horario|null>();
 for(const h of hs){
  const k=h.destino+":"+h.horaPlan.padStart(5,"0");
  porHora.set(k,porHora.has(k)?null:h);
 }
 for(const r of porId.values()){
  const h=porHora.get(r.destino+":"+r.horaPlan.padStart(5,"0"));
  const anterior=oficial?.reservas.find(x=>x.destino===r.destino&&x.slotIndex===r.slotIndex);
  rows.push({...vista(r,anterior||h||undefined),manual:true});
 }
 return json({...meta,now:Date.now(),revision,gpsValidado,...confirmacion(rev.results[0] as Estado),gpsRows:oficial?telemetria(oficial.visibles):[],programacionOficial:!!oficial,programados:hs.length,rows});
};
function validar(k:Campo,v:unknown) {
 if(k==="cancelado"||k==="eliminado")return typeof v==="boolean";
 if(typeof v!=="string")return false;
 if(k==="horaLlegada"||k==="horaReal")return v===""||horaValida(v);
 if(k==="busNum")return v.length<=30;
 return v.length<=250;
}
export const onRequestPost:PagesFunction<Env,string,Contexto> = async ({env,data,request}) => {
 if(!data.sesion)return json({error:"No autenticado"},401);
 if(!origenValido(request))return json({error:"Petición no permitida"},403);
 const p=await cuerpo(request); if(!p)return json({error:"Petición inválida"},400);
 const dia=diaChile(); const destino=String(p.destino||"");
 if(p.fecha!==dia.fecha)return json({error:"Cambió el día operativo. Actualiza el tablero."},409);
 if(!destinoValido(data.office,destino))return json({error:"Destino inválido"},400);
 // El Worker programado y el primer GET del día ya se ocupan de la limpieza.
 const quien=data.sesion.usuario;
 if(p.usuario!==undefined&&p.usuario!==quien)return json({error:"Cambió el usuario. Recarga el tablero."},409);
 const ahora=new Date().toISOString();
 if(p.accion==="agregar"){
  if(!horaValida(p.horaPlan))return json({error:"Hora inválida"},400);
  // El identificador de la operación lo mantiene el cliente para que un reintento no duplique el bus.
  const id=typeof p.slotIndex==="number"?p.slotIndex:NaN;
  if(!Number.isSafeInteger(id)||id<1000000000000)return json({error:"Identificador inválido"},400);
  if(diaChile().fecha!==dia.fecha)return json({error:"Cambió el día operativo. Actualiza el tablero."},409);
  const creada=await data.officeDb.prepare(`INSERT INTO turnos(fecha,destino,slot_index,hora_plan,updated_at,updated_by)
    SELECT ?,?,?,?,?,? WHERE NOT EXISTS(SELECT 1 FROM horarios WHERE destino=? AND slot_index=?)
    ON CONFLICT(fecha,destino,slot_index) DO NOTHING`).bind(dia.fecha,destino,id,p.horaPlan,ahora,quien,destino,id).run();
  if(!creada.meta.changes){
   const retry=await data.officeDb.prepare(seleccionar+" WHERE fecha=? AND destino=? AND slot_index=?").bind(dia.fecha,destino,id).first<Turno>();
   if(!retry||retry.horaPlan!==p.horaPlan)return json({error:"El identificador ya está en uso"},409);
  }
  return json({ok:true,slotIndex:id});
 }
 const id=typeof p.slotIndex==="number"?p.slotIndex:NaN;
 if(!Number.isSafeInteger(id)||id<0||p.accion!=="editar")return json({error:"Turno inválido"},400);
 const cambios=p.cambios;
 if(!cambios||typeof cambios!=="object"||Array.isArray(cambios))return json({error:"Cambios inválidos"},400);
 const pares=Object.entries(cambios as Record<string,unknown>);
 if(!pares.length||pares.some(([k,v])=>!Object.prototype.hasOwnProperty.call(campos,k)||!validar(k as Campo,v)))return json({error:"Datos inválidos"},400);
 const [local,doc,registro]=await data.officeDb.batch([
  data.officeDb.prepare(horarios+" WHERE destino=? AND slot_index=? AND grupo=?").bind(destino,id,dia.grupo),
  data.officeDb.prepare("SELECT datos,validado FROM programacion_oficial JOIN piloto USING(id) WHERE id=1 AND fecha=?").bind(dia.fecha),
  data.officeDb.prepare(seleccionar+" WHERE fecha=? AND destino=? AND slot_index=?").bind(dia.fecha,destino,id)
 ]);
 const raw=doc.results[0] as {datos:string;validado:number}|undefined;
 const oficial:ProgramaOficial|null=leerPrograma(raw?.datos,data.office,dia.fecha);
 const h=(oficial&&oficial.actualizado<=Number(raw?.validado)?oficial.reservas.find(r=>r.destino===destino&&r.slotIndex===id):null)
    ||local.results[0] as Horario|undefined;
 const existente=registro.results[0] as Turno|undefined;
 if(!h&&!existente)return json({error:"Ese horario ya no existe"},404);
 const valores=pares.map(([k,v])=>typeof v==="boolean"?Number(v):v);
 const columnas=pares.map(([k])=>campos[k as Campo]);
 const baseCols=["fecha","destino","slot_index","hora_plan","updated_at","updated_by","tipo","terminal"];
 const baseVals=[dia.fecha,destino,id,existente?.horaPlan??h!.horaPlan,ahora,quien,h?.tipo??existente?.tipo??"",h?.terminal??existente?.terminal??""];
 // Solo se actualizan los campos editados: el resto no se sobrescribe.
 const prev=p.anterior as Record<string,unknown>|undefined;
 const limites:(string|number)[]=[];
 if(prev!==undefined){
  if(!prev||typeof prev!=="object"||pares.some(([k])=>!validar(k as Campo,prev[k])))
   return json({error:"Valores anteriores inválidos"},400);
  for(const [k] of pares)limites.push(typeof prev[k]==="boolean"?Number(prev[k]):String(prev[k]));
 }
 // Un reintento tras perder la respuesta no debe atribuir una edición ajena
 // al usuario que reintenta ni incrementar la revisión.
 if(existente&&columnas.every((_,i)=>existente[pares[i][0] as Campo]===valores[i]))
  return json({ok:true,sinCambios:true});
 const condicion=prev?" WHERE "+columnas.map(c=>"("+c+"=? OR "+c+"=excluded."+c+")").join(" AND "):"";
 const sql="INSERT INTO turnos("+baseCols.concat(columnas).join(",")+") VALUES("+baseCols.concat(columnas).map(()=>"?").join(",")+") ON CONFLICT(fecha,destino,slot_index) DO UPDATE SET "+columnas.map(c=>c+"=excluded."+c).concat(["updated_at=excluded.updated_at","updated_by=excluded.updated_by"]).join(",");
 if(diaChile().fecha!==dia.fecha)return json({error:"Cambió el día operativo. Actualiza el tablero."},409);
 const guardado=await data.officeDb.prepare(sql+condicion).bind(...baseVals,...valores,...limites).run();
 if(!guardado.meta.changes)return json({error:"Otro dispositivo cambió este campo. Revisa la actividad antes de reintentar.",conflicto:true},409);
 return json({ok:true});
};
