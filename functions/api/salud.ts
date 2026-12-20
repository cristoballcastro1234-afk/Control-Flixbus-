import {baseOficina, OFICINAS, type Oficina, type PilotoEnv} from "../lib/oficinas";
import {diaChile} from "../lib/dia";
import {ESTACIONES} from "../../shared/programa.mjs";

// Comprobación de despliegue de solo lectura. Devolver únicamente cantidades
// agregadas, sin horarios, nombres, identificadores ni datos de usuarios.
export const onRequestGet: PagesFunction<PilotoEnv> = async ({env,request,waitUntil})=>{
 const url=new URL(request.url);
 if(url.search)return new Response(null,{status:400});
 const key=new Request(url.origin+"/api/salud");
 const cache=caches.default;
 const cached=await cache.match(key);
 if(cached)return cached;
 const {fecha}=diaChile();
 const ahora=Date.now();
 const cotejos:string[]=[];
 const estados=await Promise.all((Object.keys(OFICINAS) as Oficina[]).map(async o=>{
  const db=baseOficina(env,o);
  if(!db)return "error";
  try{
   const fila=await db.prepare(`SELECT p.validado,p.lote,EXISTS(
    SELECT 1 FROM programacion_oficial WHERE id=1 AND fecha=?
   ) AS hoy FROM piloto p JOIN sync_estado s ON p.id=s.id
    WHERE p.id=1 AND p.oficina=? AND p.estacion=? AND s.revision IS NOT NULL`)
    .bind(fecha,o,ESTACIONES[o].id).first<{validado:number;lote:string|null;hoy:number}>();
   if(!fila)return "error";
   if(o==="sanfernando")await db.prepare("SELECT oficina,sesion_version FROM usuarios WHERE 0 UNION ALL SELECT sid,exp FROM sesiones_revocadas WHERE 0").all();
   const sello=fila.lote?.match(/^[a-f0-9-]{36}\|([A-Za-z0-9+/]{512})$/);
   if(sello&&fila.hoy&&ahora-fila.validado<600000&&ahora<Date.parse("2026-12-21T00:20:00Z"))cotejos.push(sello[1]);
   if(fila.hoy&&fila.validado>0&&fila.validado<=ahora)
    return ahora-fila.validado<720000?"reciente":"anterior";
   const marca=fila.lote?.match(/^pendiente(10)?:(\d+):[a-f0-9]{64}$/);
   if(marca&&ahora-Number(marca[2])<=(marca[1]?12:7)*60000)return "confirmando";
   const [tipo,dia,motivo]=String(fila.lote||"").split(":");
   if(tipo==="revision"&&dia===fecha&&["carrera","secuencia","estacion","hora","fecha","sin_salida","destino",
     "terminal_incompatible","terminal","vacio","parcial","duplicado","tamano","http","respaldo","documento",
     "formato","proceso","sin_salidas","exceso_salidas","identidad_ambigua","destino_ausente","caida_total",
     "caida_por_destino","extremos_del_dia"].includes(motivo))return "revision_"+motivo;
   return "esperando";
  }catch{return "error"}
 }));
 const n=(v:string)=>estados.filter(e=>e===v).length;
 const ok=!n("error")&&!!env.REALTIME&&!!env.SESSION_SECRET;
 const incidencias=estados.filter(e=>e.startsWith("revision_"));
 const res=Response.json({ok,...(cotejos.length?{cotejos}:{}),...(incidencias.length?{incidencias}:{}),bases:estados.length-n("error"),realtimeVinculado:!!env.REALTIME,
  horariosHoy:n("reciente")+n("anterior"),recientes:n("reciente"),confirmando:n("confirmando")},
  {status:ok?200:503,headers:{"Cache-Control":"public, max-age=60","X-Content-Type-Options":"nosniff"}});
 if(ok)waitUntil(cache.put(key,res.clone()).catch(()=>{}));
 return res;
};
