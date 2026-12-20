import { limpiarDias } from "../functions/lib/dia";
import { OFICINAS,baseOficina,type Oficina,type PilotoEnv } from "../functions/lib/oficinas";
import { identidadValida } from "../functions/lib/estaciones";

export default {
 async scheduled(_event:ScheduledController,env:PilotoEnv){
  const results=await Promise.allSettled((Object.keys(OFICINAS) as Oficina[]).map(async o=>{
   const db=baseOficina(env,o);
   if(!db||!await identidadValida(db,o))throw Error("D1 piloto incorrecta");
   await limpiarDias(db);
   if(o==="sanfernando")await db.prepare("DELETE FROM sesiones_revocadas WHERE exp<=unixepoch()").run();
  }));
  if(results.some(r=>r.status==="rejected"))throw Error("Limpieza piloto incompleta");
 }
};
