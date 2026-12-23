import { leerCookieSesion, verificarToken, type Sesion } from "./api/auth";
import {baseOficina,oficinaValida,puedeAcceder,notificar,type Oficina,type Entorno} from "./lib/oficinas";
import {prepararCentral,prepararSucursal,operacion,type Operacion} from "./lib/operacion";
import {actualizarSanFernando} from "./lib/sanfernando";
import {json} from "./lib/dia";

type Datos={sesion:Sesion|null;office?:Oficina;officeDb?:Operacion};
const publicas=new Set(["/login","/login.html","/favicon.ico"]);
const operativas=new Set(["/api/turnos","/api/horarios","/api/gps","/api/realtime","/api/chat"]);

export const onRequest: PagesFunction<Entorno, string, Datos> = async (context) => {
 const {request,env,data}=context;
 const url=new URL(request.url), ruta=url.pathname;
 // El repositorio también genera vistas previas en otros proyectos.
 // Rechazarlas antes de usar credenciales, recursos estáticos, D1 o WebSockets.
 const host=url.hostname.toLowerCase().replace(/\.$/,"");
 if(host!=="control-flixbus.pages.dev"&&
    !["localhost","127.0.0.1","[::1]","piloto.test"].includes(host))
  return new Response(null,{status:404,headers:{"Cache-Control":"no-store"}});
 data.sesion=null;
 if(publicas.has(ruta)||(ruta==="/api/salud"&&request.method==="GET"))return context.next();
 const central=env.DB;
 if(!central||!env.SESSION_SECRET||!await prepararCentral(central))
  return json({error:"Base central de la aplicación sin verificar"},503);
 const s=await verificarToken(env.SESSION_SECRET,leerCookieSesion(request));
 if(s){
  const cuenta=await central.prepare(`SELECT rol,oficina FROM usuarios WHERE usuario=? AND activo=1
    AND creado_en||':'||sesion_version=? AND NOT EXISTS(SELECT 1 FROM sesiones_revocadas WHERE sid=?)`)
    .bind(s.usuario,s.cuenta,s.sid).first<{rol:string;oficina:string}>();
  if(cuenta&&oficinaValida(cuenta.oficina)&&["admin","operador"].includes(cuenta.rol))
   data.sesion={...s,...cuenta};
 }
 if(ruta==="/api/auth")return context.next();
 if(!data.sesion)return ruta.startsWith("/api/")?json({error:"No autenticado"},401)
    :Response.redirect(new URL("/login",url).toString(),302);
 if(!operativas.has(ruta))return ruta.startsWith("/api/")?json({error:"Ruta inválida"},404):context.next();

 const {rol,oficina}=data.sesion;
 const o=url.searchParams.get("oficina")??oficina;
 if(url.searchParams.getAll("oficina").length>1||!oficinaValida(oficina)||!oficinaValida(o)||
    !puedeAcceder(rol,oficina,o))return json({error:"Sin acceso a esta oficina"},403);
 if(ruta==="/api/chat"){data.office=o;return context.next()}
 const db=baseOficina(env,o);
 if(!db||(o!=="sanfernando"&&!await prepararSucursal(db,o)))
  return json({error:"Vinculación de oficina sin verificar"},503);
 data.office=o;
 data.officeDb=operacion(db,o);
 if(o==="sanfernando"&&env.GPS_SANFERNANDO&&request.method==="GET"&&(ruta==="/api/turnos"||ruta==="/api/gps")){
  try{await actualizarSanFernando(central,env.GPS_SANFERNANDO)}
  catch{console.warn("San Fernando conserva la última lectura válida")}
 }
 const response=await context.next();
 if(response.ok&&request.method==="POST"&&["/api/turnos","/api/horarios"].includes(ruta))
  context.waitUntil(notificar(env,o));
 return response;
};
