import {diaChile,json} from "../lib/dia";
import {leerPrograma} from "../../shared/programa.mjs";
import type {Sesion} from "./auth";
import type {Oficina} from "../lib/oficinas";

type Desvio={tipo:string;hora:string;segundos:number;actualizado:number|null};
type Servicio={destino:string;slotIndex:number;horaPlan:string;llegada:Desvio|null;salida:Desvio|null;gps:boolean;canceladoGPS?:boolean};
function publicar(d:Desvio|null){
 return d?{tipo:d.tipo,hora:d.hora,segundos:d.segundos,actualizado:d.actualizado}:null;
}
export function telemetria(visibles:Servicio[]){
 return visibles.map(r=>({destino:r.destino,slotIndex:r.slotIndex,horaPlan:r.horaPlan,
  llegada:publicar(r.llegada),salida:publicar(r.salida),gps:r.gps,...(r.canceladoGPS?{canceladoGPS:true}:{})}));
}

type Datos={sesion:Sesion|null;officeDb:import("../lib/operacion").Operacion;office:Oficina};
export const onRequestGet:PagesFunction<unknown,string,Datos>=async({data})=>{
 if(!data.sesion)return json({error:"No autenticado"},401);
 const fecha=diaChile().fecha;
 const sinDatos={habilitado:true,disponible:false};
 try{
  const r=await data.officeDb.prepare(`SELECT datos,validado FROM programacion_oficial
   JOIN piloto USING(id) WHERE id=1 AND fecha=?`).bind(fecha).first<{datos:string;validado:number}>();
  if(!r||Date.now()-r.validado>=600000||r.validado>Date.now())return json(sinDatos);
  const d=leerPrograma(r.datos,data.office,fecha);
  if(!d||d.actualizado>r.validado||diaChile().fecha!==fecha)return json(sinDatos);
  return json({habilitado:true,disponible:true,fecha,actualizado:r.validado,rows:telemetria(d.visibles)});
 }catch{return json(sinDatos)}
};
