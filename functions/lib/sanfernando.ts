import {diaChile} from "./dia";
import {ESTACIONES,leerPrograma} from "../../shared/programa.mjs";

type Fila={rideId:string;destino:string;horaPlan:string;slotIndex:number};
type Programa={actualizado:number;visibles:Fila[];reservas:Fila[]};
type Local=Pick<Fila,"destino"|"horaPlan"|"slotIndex">;
const clave=(f:Local)=>f.destino+":"+f.slotIndex;
const plan=(f:Local)=>f.destino+":"+f.horaPlan;

// La base general y la fuente GPS tienen índices locales distintos.
// Nunca copiar los índices del piloto sobre anotaciones del turno en curso.
export function vincular(p:Programa,anterior:Programa|null,base:Local[],turnos:Local[]){
 const reservas=new Map(anterior?.reservas.map(r=>[r.rideId,r]));
 const usados=new Set([...reservas.values()].map(clave));
 const ocupados=new Set([...turnos,...base].map(clave));
 const registros=new Map(turnos.map(r=>[clave(r),r]));
 const porHora=new Map<string,Local|null>();
 for(const h of base)porHora.set(plan(h),porHora.has(plan(h))?null:h);
 const visibles=new Set(p.visibles.map(r=>r.rideId));
 const veces=new Map<string,number>();
 for(const r of p.reservas)veces.set(plan(r),1+(veces.get(plan(r))||0));
 let libre=500000000000;
 for(const r of p.reservas){
  const fija=reservas.get(r.rideId);
  if(fija&&fija.destino!==r.destino)throw Error("Cambio de destino");
  const h=porHora.get(plan(r)),t=h&&registros.get(clave(h));
  if(fija)r.slotIndex=fija.slotIndex;
  else if(h&&visibles.has(r.rideId)&&veces.get(plan(r))===1&&!usados.has(clave(h))&&(!t||plan(t)===plan(r)))
   r.slotIndex=h.slotIndex;
  else{
   while(usados.has(r.destino+":"+libre)||ocupados.has(r.destino+":"+libre))libre++;
   r.slotIndex=libre++;
  }
  usados.add(clave(r));
  reservas.set(r.rideId,r);
 }
 for(const r of p.visibles)r.slotIndex=reservas.get(r.rideId)!.slotIndex;
 p.reservas=[...reservas.values()];
}

export async function actualizarSanFernando(db:D1Database,fuente:D1Database){
 const {fecha,grupo}=diaChile();
 const estado=await db.prepare("SELECT validado,revision FROM control_v3 JOIN sync_estado USING(id) WHERE id=1").first<{validado:number;revision:number}>();
 if(!estado)return;
 const fila=await fuente.prepare(`SELECT datos,validado FROM piloto JOIN programacion_oficial USING(id)
   WHERE id=1 AND oficina='sanfernando' AND estacion=? AND fecha=? AND validado>?`)
   .bind(ESTACIONES.sanfernando.id,fecha,estado.validado).first<{datos:string;validado:number}>();
 if(!fila||fila.validado>Date.now())return;
 const leer=(s?:string):Programa|null=>leerPrograma(s,"sanfernando",fecha);
 const p=leer(fila.datos);
 if(!p||p.actualizado>fila.validado)throw Error("Programa no válido");
 const raw=await db.prepare("SELECT datos FROM programacion_v3 WHERE id=1 AND fecha=?").bind(fecha).first<string>("datos");
 const prev=leer(raw??undefined);
 if(raw&&(!prev||prev.actualizado>p.actualizado))throw Error("Lectura antigua");
 const lote=crypto.randomUUID();
 const cambios=[db.prepare(`UPDATE control_v3 SET validado=?,lote=?
  WHERE id=1 AND validado=? AND (SELECT revision FROM sync_estado WHERE id=1)=?`)
  .bind(fila.validado,lote,estado.validado,estado.revision)];
 if(prev?.actualizado!==p.actualizado){
  const [base,turnos]=await db.batch<Local>([
   db.prepare("SELECT destino,slot_index AS slotIndex,hora_plan AS horaPlan FROM horarios WHERE grupo=?").bind(grupo),
   db.prepare("SELECT destino,slot_index AS slotIndex,hora_plan AS horaPlan FROM turnos WHERE fecha=?").bind(fecha)
  ]);
  vincular(p,prev,base.results,turnos.results);
  const datos=JSON.stringify(p);
  if(!leer(datos))throw Error("Índices no válidos");
  cambios.push(db.prepare(`INSERT INTO programacion_v3(id,fecha,datos)
   SELECT 1,?,? FROM control_v3 WHERE id=1 AND lote=?
   ON CONFLICT(id) DO UPDATE SET fecha=excluded.fecha,datos=excluded.datos`).bind(fecha,datos,lote));
 }
 if(diaChile().fecha===fecha)await db.batch(cambios);
}
