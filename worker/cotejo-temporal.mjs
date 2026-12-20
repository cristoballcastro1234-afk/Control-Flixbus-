// Sonda temporal del piloto. Solo se transmite un resumen cifrado de recuentos.
// La clave privada no se instala en Cloudflare ni está en el repositorio.
import {comparar} from "./cotejo.mjs";
const publica="MIIBojANBgkqhkiG9w0BAQEFAAOCAY8AMIIBigKCAYEAy1UbfJmEYSTpZmAkv+rKR1/VhzRqL1/9G6o40spaS4SRWJQZEZW6LD0Sx3wSngaRQVTMH23q7xg1umszsCl9NChjCqPRo16NmX6gEQWF7/leTEl/BLNYml4Xkj4TlmQo7iHkSvXLgEpYWL4DLwIfPqL3jdyDXKji/+bBsy+yJI1sXCODlaYXFWEQwSu/61feAOeoO3OLlGhY6IqfzymU19KQiUaSmX72tBIIPz/Uoqp6ROlAzDcOjJ2lDfY56PB4Regmm7eVd25fkUwFRnubYThYHOK9tc2cP9bBGwQd2Xe1+bxo9mub3WY3TB1qKohydBg0lFXHlrjn/EeRkEqOLkL4zzftZCKOBcikVDhFh0x0Meq7MqKOIn4r1X1arEE7BF9mMU/NDo6JNzJ14uFjVwXV2dGPXspscajhFfrvBlU9q71NfDvWvRVWa0+Dn191lqO28DHNX3x36ows2BSh1HsZuEAJltPUjqzWbZkXXtDLgDw4HKVbtFK9asL4kbkPAgMBAAE=";
export async function verificar(db,oficina,fecha,now,lote,payload){
 if(now<Date.parse("2026-12-20T23:20:00Z")||now>=Date.parse("2026-12-21T00:20:00Z"))return;
 const [p,t]=await db.batch([
  db.prepare(`SELECT datos FROM programacion_oficial JOIN piloto USING(id)
   WHERE id=1 AND fecha=? AND lote=? AND validado=? AND oficina=?`).bind(fecha,lote,now,oficina),
  db.prepare("SELECT destino,slot_index,eliminado FROM turnos WHERE fecha=?").bind(fecha)
 ]);
 if(!p.results[0])return;
 const totales=comparar(payload,oficina,fecha,p.results[0].datos,t.results,now);
 const clave=await crypto.subtle.importKey("spki",Uint8Array.from(atob(publica),c=>c.charCodeAt(0)),{name:"RSA-OAEP",hash:"SHA-256"},false,["encrypt"]);
 const codificar=()=>new TextEncoder().encode(JSON.stringify([oficina,now,fecha,...Object.values(totales)]));
 let plano=codificar();
 if(plano.length>318){
  totales.otros=null;
  plano=codificar();
 }
 const bytes=await crypto.subtle.encrypt({name:"RSA-OAEP"},clave,plano);
 const resumen=btoa(String.fromCharCode(...new Uint8Array(bytes)));
 await db.prepare("UPDATE piloto SET lote=? WHERE id=1 AND lote=? AND oficina=? AND validado=?")
  .bind(lote+"|"+resumen,lote,oficina,now).run();
}
