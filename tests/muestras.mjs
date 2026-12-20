// Muestras de prueba preexistentes. No corresponden a una consulta real.
import {ESTACIONES} from "../shared/programa.mjs";
export const now=Date.parse("2026-11-20T11:44:00Z");
const s=ESTACIONES;
export const mk=(id,office,city,code,hora="2026-11-20T11:30:00Z")=>({id,calls:[
 {sequence:1,stop:{id:s[office].id},departure:{scheduled:hora,deviation:{deviation_type:"ESTIMATED",deviation_timestamp:"2026-11-20T11:41:00Z",deviation_seconds:660}}},
 {sequence:2,stop:{city:{name:city},code}}]});
