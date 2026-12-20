import test from "node:test";
import assert from "node:assert/strict";
import {comparar} from "../worker/cotejo.mjs";
import {normalizarEstacion,generarPrograma,ESTACIONES} from "../worker/gps-piloto.mjs";
import {mk,now} from "./muestras.mjs";

const salida=(id,oficina="curico")=>{
 const viaje=mk(id,oficina,"Santiago","STSU");
 Object.assign(viaje.calls[0].stop,{city:{name:"Curicó"},code:"CUR"});
 return viaje;
};
const payload={rides:[salida("uno"),salida("dos")]};
const {rows,fecha}=normalizarEstacion(payload,"curico",now);
const doc={...generarPrograma(rows,[],[],null,now),estacion:ESTACIONES.curico.id,fecha};
const raw=JSON.stringify(doc);
const comprobar=(rides,turnos=[])=>comparar({rides},"curico",fecha,raw,turnos,now);
test("Cotejo por ID de salidas simultáneas, retiros locales y registros aparte",()=>{
 const c=comprobar(payload.rides,[{destino:"stgo",slot_index:doc.visibles[0].slotIndex,eliminado:1},{destino:"stgo",slot_index:1,eliminado:0}]);
 assert.equal(c.coinciden,2);assert.equal(c.simultaneas,1);assert.equal(c.duplicadas,0);
 assert.equal(c.retiradas,1);assert.equal(c.extras,1);assert.equal(c.detalle.STSU,2);
});
test("Cotejo detecta otra parada, omisiones, servicios extra, fechas, duplicados y destinos fuera del catálogo",()=>{
 const c=comprobar([salida("uno"),salida("uno"),salida("dos","santiago"),mk("tres","curico","Otra","XXX"),mk("cuatro","curico","Santiago","STSU","2026-11-20T01:30:00Z")]);
 for(const k of ["coinciden","duplicadas","origen","faltan","sobran","fuera","otroDia"])assert.equal(c[k],1,k);
 assert.throws(()=>comparar(payload,"santiago",fecha,raw,[],now));
});
test("Cotejo distingue cambio de hora o terminal aunque coincidan los totales",()=>{
 const c=comprobar([salida("dos"),mk("uno","curico","Santiago","SNTG","2026-11-20T12:31:00Z")]);
 assert.equal(c.gps,c.tablero);assert.equal(c.coinciden,1);assert.equal(c.terminal,1);assert.equal(c.hora,1);
});
