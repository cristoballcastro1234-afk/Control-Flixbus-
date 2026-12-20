import type {Oficina} from "./oficinas";
import {OFICINAS} from "./oficinas";
import {ESTACIONES} from "../../shared/programa.mjs";

export function estacionesOficina(o:Oficina) {
 return [{nombre:o==="santiago"?"Santiago · Terminal Sur":OFICINAS[o].nombre,id:ESTACIONES[o].id}];
}
export async function identidadValida(db:D1Database,o:Oficina){
 try {
  return !!await db.prepare("SELECT 1 FROM piloto WHERE id=1 AND oficina=? AND estacion=?")
   .bind(o,ESTACIONES[o].id).first();
 } catch {return false}
}
