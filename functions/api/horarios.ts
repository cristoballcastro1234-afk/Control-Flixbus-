import {destinoValido,type Oficina} from "../lib/oficinas";

import { horaValida,json,nuevoSlot,cuerpo,origenValido } from "../lib/dia";
import type {Sesion} from "./auth";
type Env=unknown;
type Datos={sesion:Sesion|null;office:Oficina;officeDb:import("../lib/operacion").Operacion};
export const onRequestGet:PagesFunction<Env,string,Datos>=async({env,data})=>{
 if(data.sesion?.rol!=="admin")return json({error:"Sin permiso"},403);
 const r=await data.officeDb.prepare("SELECT destino,slot_index AS slotIndex,grupo,hora_plan AS horaPlan,tipo,terminal FROM horarios ORDER BY grupo,destino,hora_plan").all();
 return json(r.results);
};
export const onRequestPost:PagesFunction<Env,string,Datos>=async({env,data,request})=>{
 if(data.sesion?.rol!=="admin")return json({error:"Sin permiso"},403);
 if(!origenValido(request))return json({error:"Petición no permitida"},403);
 const p=await cuerpo(request);if(!p)return json({error:"Petición inválida"},400);
 const destino=String(p.destino||"");const id=typeof p.slotIndex==="number"?p.slotIndex:NaN;
 if(!destinoValido(data.office,destino))return json({error:"Destino inválido"},400);
 if(p.accion==="eliminar"){
  if(!Number.isSafeInteger(id)||id<0)return json({error:"Horario inválido"},400);
  await data.officeDb.prepare("DELETE FROM horarios WHERE destino=? AND slot_index=?").bind(destino,id).run();
  return json({ok:true});
 }
 if(typeof p.grupo!=="string"||!["semana","domingo"].includes(p.grupo)||(p.accion!=="importar"&&!horaValida(p.horaPlan)))return json({error:"Horario inválido"},400);
 const tipo=String(p.tipo||(destino==="stgo"?"directo":"")),terminal=String(p.terminal||(destino==="stgo"?(data.office==="santiago"?"san-borja":"sur"):""));
 if(data.office==="santiago"&&destino==="stgo"&&terminal!=="san-borja")
  return json({error:"La salida desde Terminal Sur tiene como destino San Borja."},400);
 if(!["","directo","indirecto"].includes(tipo)||!["","sur","san-borja"].includes(terminal)||(destino!=="stgo"&&(tipo||terminal)))return json({error:"Ruta o terminal inválido"},400);
 if(p.accion==="importar"){
  const horas=p.horas;
  if(p.oficina!==data.office||!Array.isArray(horas)||!horas.length||horas.length>600||
     horas.some(h=>!horaValida(h))||new Set(horas).size!==horas.length)
   return json({error:"Revisa la oficina y las horas. Usa HH:MM sin duplicados."},400);
  if(destino==="stgo"&&(!p.tipo||!p.terminal))return json({error:"Selecciona servicio y terminal"},400);
  // La operación es aditiva. Si una hora ya existe, no se inserta ninguna.
  const insert=await data.officeDb.prepare(`WITH nuevas AS (SELECT key,value FROM json_each(?))
   INSERT INTO horarios(destino,slot_index,grupo,hora_plan,tipo,terminal)
   SELECT ?,?+key,?,value,?,? FROM nuevas
   WHERE NOT EXISTS (SELECT 1 FROM horarios h JOIN nuevas n ON h.hora_plan=n.value
    WHERE h.grupo=? AND h.destino=?)
   AND (SELECT count(*) FROM horarios WHERE grupo=?)+?<=600`)
   .bind(JSON.stringify(horas),destino,nuevoSlot(),p.grupo,tipo,terminal,p.grupo,destino,p.grupo,horas.length).run();
  if(!insert.meta.changes)return json({error:"Hay horas existentes o se superan 600 servicios por grupo. No se agregó ninguna salida."},409);
  return json({ok:true,agregados:horas.length});
 }
 if(p.accion==="editar"){
  if(!Number.isSafeInteger(id)||id<0)return json({error:"Horario inválido"},400);
  const r=await data.officeDb.prepare("UPDATE horarios SET grupo=?,hora_plan=?,tipo=?,terminal=? WHERE destino=? AND slot_index=?").bind(p.grupo,p.horaPlan,tipo,terminal,destino,id).run();
  if(!r.meta.changes)return json({error:"Horario no encontrado"},404);
 }else if(p.accion==="agregar"){
  await data.officeDb.prepare("INSERT INTO horarios(destino,slot_index,grupo,hora_plan,tipo,terminal) VALUES(?,?,?,?,?,?)").bind(destino,nuevoSlot(),p.grupo,p.horaPlan,tipo,terminal).run();
 }else return json({error:"Acción inválida"},400);
 return json({ok:true});
};
