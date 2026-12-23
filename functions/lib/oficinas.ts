export const OFICINAS = {
 sanfernando:{nombre:"San Fernando",destinos:{stgo:"Santiago",cur:"Curicó",scrz:"Santa Cruz"}},
 santiago:{nombre:"Santiago · Terminal Sur",destinos:{sanf:"San Fernando",cur:"Curicó",rgua:"Rancagua",scrz:"Santa Cruz",stgo:"San Borja"}},
 curico:{nombre:"Curicó",destinos:{stgo:"Santiago",sanf:"San Fernando",rgua:"Rancagua",scrz:"Santa Cruz",valdivia:"Valdivia",pmontt:"Puerto Montt"}},
 rancagua:{nombre:"Rancagua",destinos:{stgo:"Santiago",sanf:"San Fernando",cur:"Curicó",scrz:"Santa Cruz"}},
 santacruz:{nombre:"Santa Cruz",destinos:{stgo:"Santiago",sanf:"San Fernando",cur:"Curicó",rgua:"Rancagua"}}
} as const;
export type Oficina=keyof typeof OFICINAS;
export function oficinaValida(x:unknown):x is Oficina{return typeof x==="string"&&Object.prototype.hasOwnProperty.call(OFICINAS,x)}
export interface Entorno {GPS_SANFERNANDO?:D1Database;DB?:D1Database;GPS_SANTIAGO?:D1Database;GPS_CURICO?:D1Database;GPS_RANCAGUA?:D1Database;GPS_SANTACRUZ?:D1Database;REALTIME?:DurableObjectNamespace;SESSION_SECRET:string}
export function baseOficina(env:Entorno,o:Oficina){return ({sanfernando:env.DB,santiago:env.GPS_SANTIAGO,curico:env.GPS_CURICO,rancagua:env.GPS_RANCAGUA,santacruz:env.GPS_SANTACRUZ})[o]}
export function puedeAcceder(rol:string,asignada:string,solicitada:string){return oficinaValida(solicitada)&&(rol==="admin"||asignada===solicitada)}
export function destinoValido(o:Oficina,d:string){return Object.prototype.hasOwnProperty.call(OFICINAS[o].destinos,d)}
export async function notificar(env:Entorno,o:Oficina){if(!env.REALTIME)return;try{await env.REALTIME.get(env.REALTIME.idFromName(o)).fetch("https://interno/notificar",{method:"POST"})}catch{/* reconciliación periódica */}}

export const SALA_CHAT="chat-oficinas-v1";
export async function cerrarConexiones(env:Entorno,tag:string){
 const hub=env.REALTIME;
 if(!hub)return;
 await Promise.allSettled([...Object.keys(OFICINAS),SALA_CHAT].map(o=>
  hub.get(hub.idFromName(o)).fetch("https://interno/cerrar",{method:"POST",headers:{"X-Tag":tag}})));
}
