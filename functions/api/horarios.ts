import {destinoValido,type Oficina} from "../lib/oficinas";

import { horaValida,json,nuevoSlot,cuerpo,origenValido } from "../lib/dia";
import type {Sesion} from "./auth";
type Env=unknown;
type Datos={sesion:Sesion|null;office:Oficina;officeDb:D1Database};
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
 if(typeof p.grupo!=="string"||!["semana","domingo"].includes(p.grupo)||!horaValida(p.horaPlan))return json({error:"Horario inválido"},400);
 const tipo=String(p.tipo||(destino==="stgo"?"directo":"")),terminal=String(p.terminal||(destino==="stgo"?"sur":""));
 if(!["","directo","indirecto"].includes(tipo)||!["","sur","san-borja"].includes(terminal)||(destino!=="stgo"&&(tipo||terminal)))return json({error:"Ruta o terminal inválido"},400);
 if(p.accion==="editar"){
  if(!Number.isSafeInteger(id)||id<0)return json({error:"Horario inválido"},400);
  const r=await data.officeDb.prepare("UPDATE horarios SET grupo=?,hora_plan=?,tipo=?,terminal=? WHERE destino=? AND slot_index=?").bind(p.grupo,p.horaPlan,tipo,terminal,destino,id).run();
  if(!r.meta.changes)return json({error:"Horario no encontrado"},404);
 }else if(p.accion==="agregar"){
  await data.officeDb.prepare("INSERT INTO horarios(destino,slot_index,grupo,hora_plan,tipo,terminal) VALUES(?,?,?,?,?,?)").bind(destino,nuevoSlot(),p.grupo,p.horaPlan,tipo,terminal).run();
 }else return json({error:"Acción inválida"},400);
 return json({ok:true});
};
