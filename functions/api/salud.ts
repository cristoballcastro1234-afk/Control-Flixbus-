import {hayEnlace,type DiaOficial} from "../lib/pasos";
import {diaChile} from "../lib/dia";
import {ESTACIONES,leerPrograma} from "../../shared/programa.mjs";

type Oficina=keyof typeof ESTACIONES;
type Env={DB:D1Database;SESSION_SECRET:string;REALTIME?:DurableObjectNamespace}&Record<`GPS_${Uppercase<Oficina>}`,D1Database>;

// Diagnóstico de lectura. No devuelve horarios, datos de cuentas ni actividad.
export const onRequestGet:PagesFunction<Env>=async({request,env,waitUntil})=>{
 const url=new URL(request.url);
 if(url.hostname!=="control-flixbus.pages.dev"||url.search)return new Response(null,{status:404});
 const cache=caches.default,key=new Request(url.origin+"/api/salud");
 const stored=await cache.match(key);
 if(stored)return stored;
 const ahora=Date.now(),{fecha}=diaChile();
 const programas:Partial<Record<Oficina,DiaOficial>>={};
 const estaciones=await Promise.all((Object.keys(ESTACIONES) as Oficina[]).map(async o=>{
  try{
   const db=env[`GPS_${o.toUpperCase()}` as keyof Pick<Env,`GPS_${Uppercase<Oficina>}`>];
   const fila=await db.prepare(`SELECT validado,datos FROM piloto p LEFT JOIN programacion_oficial a
    ON a.id=p.id AND a.fecha=? WHERE p.id=1 AND oficina=? AND estacion=?`)
    .bind(fecha,o,ESTACIONES[o].id).first<{validado:number;datos:string|null}>();
   if(!fila)return 0;
   const doc=fila.datos&&leerPrograma(fila.datos,o,fecha);
   if(!doc||doc.actualizado>fila.validado||fila.validado>ahora)return 1;
   programas[o]=doc;
   return ahora-fila.validado<720000?3:2;
  }catch{return 0}
 }));
 let central=false,version=0;
 try{
  const fila=await env.DB.prepare(`SELECT
   EXISTS(SELECT 1 FROM usuarios WHERE activo=1 AND rol='admin' AND sesion_version>=0 LIMIT 1) AS admin,
   EXISTS(SELECT 1 FROM pragma_table_info('usuarios') WHERE name='oficina') AS oficina,
   EXISTS(SELECT 1 FROM sqlite_schema WHERE type='table' AND name='control_v3') AS identidad
   FROM sync_estado WHERE id=1 AND revision IS NOT NULL`).first<{admin:number;oficina:number;identidad:number}>();
  central=!!fila?.admin;
  version=fila?.oficina&&fila.identidad?3:fila&&!fila.oficina&&!fila.identidad?2:0;
 }catch{}
 const bases=estaciones.filter(Boolean).length;
 const ok=central&&!!version&&bases===5&&!!env.SESSION_SECRET&&!!env.REALTIME;
 // Solo indica si los programas oficiales del día permiten vincular viajes.
 const enlaceCurico=!!(programas.curico&&programas.sanfernando&&hayEnlace(programas.curico,programas.sanfernando,"sanfernando"));
 const desdeSantiago=(o:"sanfernando"|"rancagua")=>!!(programas.santiago&&programas[o]&&
  hayEnlace(programas.santiago,programas[o],o));
 const enlacesSantiago={sanfernando:desdeSantiago("sanfernando"),rancagua:desdeSantiago("rancagua")};
 const dias=Object.values(programas);
 const recorridos=dias.filter(p=>p.visibles.every(r=>Array.isArray(r.via))).length;
 const conProgramadosSinGPS=dias.filter(p=>p.visibles.some(r=>!r.canceladoGPS&&r.gps===false&&!p.ausencias.includes(r.rideId))).length;
 const conCancelacionesGPS=dias.filter(p=>p.visibles.some(r=>r.canceladoGPS)).length;
 const conParadas=dias.filter(p=>p.visibles.some(r=>r.via?.length)).length;
 const conDestinoEnRed=dias.filter(p=>p.visibles.some(r=>r.hasta)).length;
 const response=Response.json({ok,central,version,bases,enlaceCurico,enlacesSantiago,recorridos,conParadas,conDestinoEnRed,conProgramadosSinGPS,realtimeVinculado:!!env.REALTIME,
  conCancelacionesGPS,horariosHoy:estaciones.filter(x=>x>=2).length,recientes:estaciones.filter(x=>x===3).length},
  {status:ok?200:503,headers:{"Cache-Control":"public, max-age=60","X-Content-Type-Options":"nosniff"}});
 waitUntil(cache.put(key,response.clone()).catch(()=>{}));
 return response;
};
