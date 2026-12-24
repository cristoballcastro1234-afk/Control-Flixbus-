import test from "node:test";
import assert from "node:assert/strict";
import {normalizarEstacion,generarPrograma} from "../worker/gps-piloto.mjs";
import {ESTACIONES} from "../shared/programa.mjs";
const now=Date.parse("2026-12-24T11:45:00Z");
function viaje(status){
 return {id:"viaje-cancelado",...(status===undefined?{}:{status}),calls:[
 {sequence:1,stop:{id:ESTACIONES.sanfernando.id},departure:{scheduled:"2026-12-24T10:45:00Z"}},
 {sequence:2,stop:{city:{name:"Santiago"},code:"STSU",id:ESTACIONES.santiago.id},arrival:{scheduled:"2026-12-24T13:34:00Z"}}
 ]};
}
const base=[{destino:"stgo",horaPlan:"07:45",slotIndex:1,tipo:"directo",terminal:"sur"}];
test("cancelación explícita se conserva al generar el programa",()=>{
 const rows=normalizarEstacion({rides:[viaje("CANCELLED")]},"sanfernando",now).rows;
 assert.equal(rows[0].canceladoOficial,true);
 const programa=generarPrograma(rows,base,[],null,now);
 assert.equal(programa.visibles[0].canceladoOficial,true);
});
test("un servicio programado no se cancela por falta de GPS",()=>{
 const rows=normalizarEstacion({rides:[viaje()]},"sanfernando",now).rows;
 assert.equal(rows[0].canceladoOficial,false);
});
test("la reversión explícita del estado vuelve a mostrar servicio activo",()=>{
 const first=generarPrograma(normalizarEstacion({rides:[viaje("CANCELLED")]},"sanfernando",now).rows,base,[],null,now);
 const later=normalizarEstacion({rides:[viaje("SCHEDULED")]},"sanfernando",now+300000).rows;
 const next=generarPrograma(later,base,[],first,now+300000);
 assert.equal(next.visibles[0].canceladoOficial,false);
});
