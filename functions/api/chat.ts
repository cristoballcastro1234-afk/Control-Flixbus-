import type { Sesion } from "./auth";
import { json } from "../lib/dia";
import { OFICINAS, SALA_CHAT, type Entorno, type Oficina } from "../lib/oficinas";

type Datos={sesion:Sesion|null;office:Oficina};
type ChatEnv=Entorno & {GPS_CACHE?:KVNamespace};
type Mensaje={
 id:number; usuario:string; oficina:Oficina; momento:number; texto:string;
 tipo:string; bytes:number;
};
const DIA=86400000, MAX_ARCHIVO=15000000, CUPO=250000000, PAGINA=40;
const MAX_MENSAJES=1000;
// Los extremos del índice bastan si aún no caben 1.000 IDs en ese rango.
// Cuando hay huecos, contar solo los mensajes vigentes antes de denegar el envío.
const hayCupo=`NOT EXISTS(SELECT 1 FROM chat_mensajes WHERE usuario=? AND momento>=? LIMIT 1 OFFSET 9)
 AND CASE WHEN (SELECT max(id) FROM chat_mensajes)-(SELECT min(id) FROM chat_mensajes)>=${MAX_MENSAJES-1}
  THEN NOT EXISTS(SELECT 1 FROM chat_mensajes WHERE momento>? LIMIT 1 OFFSET ${MAX_MENSAJES-1})
  ELSE 1 END`;
const PREFIJO="chat-oficinas:v1:";
const campos="id,usuario,oficina,momento,texto,tipo,bytes";
const medios=new Map([
 ["image/jpeg","jpg"],["image/png","png"],["image/webp","webp"],["image/gif","gif"],
 ["video/mp4","mp4"],["video/quicktime","mov"],["video/webm","webm"]
]);

// Solo el chat inicializa sus tablas. No usa las revisiones ni los disparadores de turnos.
let preparado=false;
async function preparar(db:D1Database){
 if(preparado)return;
 await db.batch([
  db.prepare(`CREATE TABLE IF NOT EXISTS chat_mensajes(
   id INTEGER PRIMARY KEY AUTOINCREMENT,usuario TEXT NOT NULL,oficina TEXT NOT NULL,
   clave TEXT NOT NULL,momento INTEGER NOT NULL,texto TEXT NOT NULL,
   archivo TEXT NOT NULL,tipo TEXT NOT NULL,bytes INTEGER NOT NULL,UNIQUE(usuario,clave))`),
  db.prepare("CREATE INDEX IF NOT EXISTS chat_momento ON chat_mensajes(momento)"),
  db.prepare("CREATE INDEX IF NOT EXISTS chat_autor ON chat_mensajes(usuario,momento)"),
  db.prepare("CREATE TABLE IF NOT EXISTS chat_cupo(momento INTEGER NOT NULL,bytes INTEGER NOT NULL)"),
  db.prepare("CREATE INDEX IF NOT EXISTS chat_cupo_fecha ON chat_cupo(momento)")
 ]);
 preparado=true;
}
function presentar(m:Mensaje){
 return {...m,oficina:OFICINAS[m.oficina].nombre};
}
function numero(valor:string|null){
 if(valor===null)return 0;
 if(!/^[1-9]\d{0,14}$/.test(valor))throw new Error("cursor");
 return Number(valor);
}
async function lista(db:D1Database,q:URLSearchParams){
 const antes=numero(q.get("antes")),desde=numero(q.get("desde"));
 if(antes&&desde)return json({error:"Consulta inválida."},400);
 const ahora=Date.now(),corte=ahora-DIA;
 if(!antes&&!desde)await limpiar(db,corte);
 const comparacion=desde?"id > ?":antes?"id < ?":"id > ?";
 const orden=desde?"ASC":"DESC";
 const {results}=await db.prepare(`SELECT ${campos} FROM chat_mensajes
  WHERE ${comparacion} AND momento>? ORDER BY id ${orden} LIMIT ?`)
  .bind(desde||antes,corte,PAGINA+1).all<Mensaje>();
 const pagina=results.slice(0,PAGINA);
 if(!desde)pagina.reverse();
 return json({mensajes:pagina.map(presentar),mas:results.length>PAGINA,ahora});
}
async function limpiar(db:D1Database,corte:number){
 await db.batch([
  db.prepare("DELETE FROM chat_mensajes WHERE momento<=?").bind(corte),
  db.prepare("DELETE FROM chat_cupo WHERE momento<=?").bind(corte)
 ]);
}

// No confiar en el nombre o la extensión. Nunca se aceptan HTML, SVG ni enlaces de terceros.
async function formato(f:File){
 const b=new Uint8Array(await f.slice(0,256).arrayBuffer());
 const s=String.fromCharCode(...b);
 if(b.length<12)return "";
 if(b[0]===255&&b[1]===216&&b[2]===255)return "image/jpeg";
 if(s.startsWith("\x89PNG\r\n\x1a\n"))return "image/png";
 if(s.startsWith("RIFF")&&s.slice(8,12)==="WEBP")return "image/webp";
 if(/^GIF8[79]a/.test(s))return "image/gif";
 if(s.startsWith("\x1a\x45\xdf\xa3")&&s.includes("webm"))return "video/webm";
 if(s.slice(4,8)==="ftyp"){
  const marca=s.slice(8,12);
  if(marca==="qt  ")return "video/quicktime";
  if(/^(isom|iso[2-9]|mp4[12]|M4V |avc1|MSNV|dash|3gp[456])$/.test(marca))return "video/mp4";
 }
 return "";
}
async function abrirArchivo(db:D1Database,kv:KVNamespace|undefined,id:number){
 const m=await db.prepare("SELECT archivo,tipo FROM chat_mensajes WHERE id=? AND momento>?")
  .bind(id,Date.now()-DIA).first<{archivo:string;tipo:string}>();
 if(!m?.archivo||!medios.has(m.tipo))return json({error:"Este archivo ya no está disponible."},404);
 const cuerpo=await kv?.get(PREFIJO+m.archivo,{type:"stream",cacheTtl:30});
 if(!cuerpo)return json({error:"El archivo aún no está disponible. Inténtalo en un minuto."},503);
 return new Response(cuerpo,{headers:{
  "Content-Type":m.tipo,"Cache-Control":"private, no-store","X-Content-Type-Options":"nosniff",
  "Content-Security-Policy":"default-src 'none'; sandbox","Cross-Origin-Resource-Policy":"same-origin",
  "Content-Disposition":'attachment; filename="aviso-'+id+'.'+medios.get(m.tipo)+'"'
 }});
}
async function limite(db:D1Database,usuario:string,ahora:number){
 const rapido=await db.prepare("SELECT 1 FROM chat_mensajes WHERE usuario=? AND momento>=? LIMIT 1 OFFSET 9")
  .bind(usuario,ahora-60000).first();
 return json({error:rapido?"Puedes enviar hasta 10 mensajes por minuto. Espera un momento.":
  "Las cinco oficinas alcanzaron los 1.000 mensajes en 24 horas. Se libera espacio cuando vence el mensaje más antiguo."},429);
}
async function enviar(db:D1Database,kv:KVNamespace|undefined,req:Request,usuario:string,oficina:Oficina){
 const tam=Number(req.headers.get("Content-Length"));
 if(!Number.isSafeInteger(tam)||tam<=0||tam>MAX_ARCHIVO+32000)return json({error:"El envío supera el límite de 15 MB."},413);
 if(!req.headers.get("Content-Type")?.startsWith("multipart/form-data;"))return json({error:"Formato inválido."},415);
 const form=await req.formData().catch(()=>null);
 const clave=form?.get("clave"),texto=form?.get("texto");
 const f:unknown=form?.get("archivo");
 if(!form||typeof clave!=="string"||!/^[-a-f0-9]{36}$/.test(clave)||typeof texto!=="string"||
    texto.length>1200||(!texto.trim()&&!f)||form.getAll("archivo").length>1||
    (f!=null&&(!(f instanceof File)||!f.size||f.size>MAX_ARCHIVO))){
  return json({error:"Escribe un mensaje o adjunta una foto o un video de hasta 15 MB."},400);
 }
 const ahora=Date.now(),corte=ahora-DIA;
 await limpiar(db,corte);
 const previo=()=>db.prepare("SELECT id FROM chat_mensajes WHERE usuario=? AND clave=?").bind(usuario,clave).first<number>("id");
 const limites=[usuario,ahora-60000,corte] as const;
 // Para archivos, verificar el cupo junto con la clave del reintento antes de reservar espacio o escribir en KV.
 const anterior=await db.prepare(`SELECT (SELECT id FROM chat_mensajes WHERE usuario=? AND clave=?) AS id,
  ${f instanceof File?hayCupo:"1"} AS disponible`)
  .bind(usuario,clave,...(f instanceof File?limites:[])).first<{id:number|null;disponible:number}>();
 if(anterior?.id)return json({id:anterior.id});
 if(!anterior?.disponible)return limite(db,usuario,ahora);
 let archivo="",tipo="",bytes=0;
 if(f instanceof File){
  if(!kv)return json({error:"Adjuntos no disponibles. Puedes enviar solo texto."},503);
  tipo=await formato(f);
  if(!tipo)return json({error:"Usa una foto JPG, PNG, GIF o WebP, o un video MP4, MOV o WebM."},415);
  // Una única sentencia reserva el espacio aun con envíos simultáneos.
  // Los intentos fallidos también cuentan para proteger el cupo de KV.
  bytes=f.size;
  const reserva=await db.prepare(`INSERT INTO chat_cupo(momento,bytes)
   SELECT ?,? FROM (SELECT count(*) AS total,coalesce(sum(bytes),0) AS usados FROM chat_cupo)
   WHERE total<160 AND usados+?<=?`).bind(ahora,bytes,bytes,CUPO).run();
  if(!reserva.meta.changes)return json({error:"Se alcanzó el cupo de adjuntos. Puedes seguir enviando texto."},429);
  archivo=crypto.randomUUID();
  try{
   await kv.put(PREFIJO+archivo,f.stream(),{expiration:Math.ceil((ahora+DIA)/1000)});
  }catch{return json({error:"No se pudo guardar el adjunto. Reintenta o envía solo texto."},503)}
 }
 // El archivo queda privado hasta publicar el mensaje. El ID se asigna al terminar la carga.
 // Comprobar de nuevo dentro del INSERT. Dos envíos simultáneos no pueden tomar el último cupo.
 const id=await db.prepare(`INSERT INTO chat_mensajes(usuario,oficina,clave,momento,texto,archivo,tipo,bytes)
  SELECT ?,?,?,?,?,?,?,? WHERE ${hayCupo}
  ON CONFLICT(usuario,clave) DO NOTHING RETURNING id`)
  .bind(usuario,oficina,clave,ahora,texto.trim(),archivo,tipo,bytes,...limites).first<number>("id");
 if(id)return json({id},201);
 const repetido=await previo();
 return repetido?json({id:repetido}):limite(db,usuario,ahora);
}
export const onRequest:PagesFunction<ChatEnv,string,Datos>=async ctx=>{
 const {request:req,data,env}=ctx,db=env.DB,s=data.sesion;
 if(!s||!db||!data.office)return json({error:"Sesión requerida."},401);
 const url=new URL(req.url),q=url.searchParams,origen=req.headers.get("Origin");
 const socket=req.headers.get("Upgrade")?.toLowerCase()==="websocket";
 if((origen||socket||req.method==="POST")&&origen!==url.origin)return json({error:"Origen no permitido."},403);
 if(req.headers.get("Sec-Fetch-Site")==="cross-site")return json({error:"Acceso no permitido."},403);
 const hub=env.REALTIME;
 if(socket&&req.method==="GET"){
  if(!hub)return json({error:"Avisos no disponibles."},503);
  return hub.get(hub.idFromName(SALA_CHAT)).fetch("https://interno/conectar",{headers:{
   Upgrade:"websocket","X-Sid":s.sid,"X-User":s.usuario,"X-Exp":String(s.exp)
  }});
 }
 if(!["GET","POST"].includes(req.method))return json({error:"Método no permitido."},405);
 if(req.headers.get("X-Chat-Usuario")!==s.usuario)return json({error:"Cambió tu sesión. Vuelve a abrir la página."},403);
 try{
  await preparar(db);
  if(req.method==="GET"){
   if(q.has("archivo"))return await abrirArchivo(db,env.GPS_CACHE,numero(q.get("archivo")));
   return await lista(db,q);
  }
  const r=await enviar(db,env.GPS_CACHE,req,s.usuario,data.office);
  if(r.status===201&&hub){
   ctx.waitUntil(hub.get(hub.idFromName(SALA_CHAT)).fetch("https://interno/notificar",{method:"POST"}).catch(()=>{}));
  }
  return r;
 }catch(e){
  if(e instanceof Error&&e.message==="cursor")return json({error:"Consulta inválida."},400);
  return json({error:"Chat no disponible en este momento. Intenta de nuevo."},503);
 }
};
