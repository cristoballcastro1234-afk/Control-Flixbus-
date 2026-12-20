import {ESTACIONES} from "../../shared/programa.mjs";
import type {Oficina} from "./oficinas";

// La base histórica conserva las tablas y las claves de los trabajadores.
// El otro cron de San Fernando puede seguir usando programacion_oficial.
const central=[
 "ALTER TABLE usuarios ADD COLUMN oficina TEXT NOT NULL DEFAULT 'sanfernando' CHECK(oficina IN ('sanfernando','santiago','curico','rancagua','santacruz'))",
 "CREATE TABLE IF NOT EXISTS sesiones_revocadas(sid TEXT PRIMARY KEY,exp INTEGER NOT NULL)",
 "CREATE TABLE control_v3(id INTEGER PRIMARY KEY CHECK(id=1),oficina TEXT NOT NULL,estacion TEXT NOT NULL,validado INTEGER NOT NULL DEFAULT 0,lote TEXT)",
 "CREATE TABLE programacion_v3(id INTEGER PRIMARY KEY CHECK(id=1),fecha TEXT NOT NULL,datos TEXT NOT NULL)",
 ...["INSERT","UPDATE","DELETE"].map(op=>`CREATE TRIGGER sync_v3_${op} AFTER ${op} ON programacion_v3 BEGIN UPDATE sync_estado SET revision=revision+1 WHERE id=1; END`)
];

async function lista(db:D1Database){
 return !!await db.prepare("SELECT 1 FROM control_v3 WHERE id=1 AND oficina='sanfernando' AND estacion=?")
  .bind(ESTACIONES.sanfernando.id).first();
}
export async function prepararCentral(db:D1Database){
 try{return await lista(db)}catch{}
 // Solo se amplía una v2 existente, con administrador, sincronización y sin identidad de piloto.
 try{
  const v2=await db.prepare(`SELECT 1 FROM sync_estado WHERE id=1 AND revision IS NOT NULL
   AND EXISTS(SELECT 1 FROM usuarios WHERE sesion_version>=0 AND activo=1 AND rol='admin')
   AND NOT EXISTS(SELECT 1 FROM pragma_table_info('usuarios') WHERE name='oficina')
   AND NOT EXISTS(SELECT 1 FROM sqlite_schema WHERE name IN ('piloto','control_v3','programacion_v3'))`).first();
  if(v2){
   await db.batch([...central.map(q=>db.prepare(q)),
    db.prepare("INSERT INTO control_v3(id,oficina,estacion) VALUES(1,'sanfernando',?)").bind(ESTACIONES.sanfernando.id)]);
  }
 }catch{/* Si otro cliente ganó la transacción, verificar el resultado. */}
 try{return await lista(db)}catch{return false}
}

// En las cuatro oficinas nuevas, separar datos operativos de cuentas y pruebas del piloto.
// Solo la programación del proveedor es compartida. No copiar notas ni usuarios de prueba.
const tablas=[
 `CREATE TABLE IF NOT EXISTS v3_turnos(
  fecha TEXT NOT NULL,destino TEXT NOT NULL,slot_index INTEGER NOT NULL,hora_plan TEXT NOT NULL,
  bus_num TEXT NOT NULL DEFAULT '',hora_real TEXT NOT NULL DEFAULT '',cancelado INTEGER NOT NULL DEFAULT 0,
  updated_at TEXT NOT NULL,hora_llegada TEXT NOT NULL DEFAULT '',eliminado INTEGER NOT NULL DEFAULT 0,
  tipo TEXT,terminal TEXT,motivo TEXT NOT NULL DEFAULT '',observacion TEXT NOT NULL DEFAULT '',
  updated_by TEXT NOT NULL DEFAULT '',PRIMARY KEY(fecha,destino,slot_index))`,
 `CREATE TABLE IF NOT EXISTS v3_horarios(destino TEXT NOT NULL,slot_index INTEGER NOT NULL,
  grupo TEXT NOT NULL,hora_plan TEXT NOT NULL,tipo TEXT NOT NULL DEFAULT '',terminal TEXT NOT NULL DEFAULT '',
  PRIMARY KEY(destino,slot_index))`,
 `CREATE TABLE IF NOT EXISTS v3_actividad_dia(id INTEGER PRIMARY KEY AUTOINCREMENT,
  fecha TEXT NOT NULL,destino TEXT NOT NULL,slot_index INTEGER NOT NULL,usuario TEXT NOT NULL,
  momento TEXT NOT NULL,anterior TEXT,nuevo TEXT NOT NULL)`,
 "CREATE INDEX IF NOT EXISTS v3_actividad_fecha ON v3_actividad_dia(fecha,id)",
 ...["v3_turnos","v3_horarios"].flatMap(tabla=>["INSERT","UPDATE","DELETE"].map(op=>
  `CREATE TRIGGER IF NOT EXISTS sync_${tabla}_${op} AFTER ${op} ON ${tabla} BEGIN UPDATE sync_estado SET revision=revision+1 WHERE id=1; END`)),
 `CREATE TRIGGER IF NOT EXISTS v3_turno_insert_audit AFTER INSERT ON v3_turnos
BEGIN
 INSERT INTO v3_actividad_dia(fecha,destino,slot_index,usuario,momento,anterior,nuevo)
 VALUES(NEW.fecha,NEW.destino,NEW.slot_index,NEW.updated_by,NEW.updated_at,NULL,
 json_object('horaPlan',NEW.hora_plan,'busNum',NEW.bus_num,'horaLlegada',NEW.hora_llegada,'horaReal',NEW.hora_real,'cancelado',NEW.cancelado,'eliminado',NEW.eliminado,'tipo',NEW.tipo,'terminal',NEW.terminal,'motivo',NEW.motivo,'observacion',NEW.observacion));
END`,
 `CREATE TRIGGER IF NOT EXISTS v3_turno_update_audit AFTER UPDATE ON v3_turnos
WHEN OLD.hora_plan IS NOT NEW.hora_plan OR OLD.bus_num IS NOT NEW.bus_num OR OLD.hora_llegada IS NOT NEW.hora_llegada OR OLD.hora_real IS NOT NEW.hora_real OR OLD.cancelado IS NOT NEW.cancelado OR OLD.eliminado IS NOT NEW.eliminado OR OLD.tipo IS NOT NEW.tipo OR OLD.terminal IS NOT NEW.terminal OR OLD.motivo IS NOT NEW.motivo OR OLD.observacion IS NOT NEW.observacion
BEGIN
 INSERT INTO v3_actividad_dia(fecha,destino,slot_index,usuario,momento,anterior,nuevo)
 VALUES(NEW.fecha,NEW.destino,NEW.slot_index,NEW.updated_by,NEW.updated_at,
 json_object('horaPlan',OLD.hora_plan,'busNum',OLD.bus_num,'horaLlegada',OLD.hora_llegada,'horaReal',OLD.hora_real,'cancelado',OLD.cancelado,'eliminado',OLD.eliminado,'tipo',OLD.tipo,'terminal',OLD.terminal,'motivo',OLD.motivo,'observacion',OLD.observacion),
 json_object('horaPlan',NEW.hora_plan,'busNum',NEW.bus_num,'horaLlegada',NEW.hora_llegada,'horaReal',NEW.hora_real,'cancelado',NEW.cancelado,'eliminado',NEW.eliminado,'tipo',NEW.tipo,'terminal',NEW.terminal,'motivo',NEW.motivo,'observacion',NEW.observacion));
END`,
];
export async function prepararSucursal(db:D1Database,o:Oficina){
 if(o==="sanfernando")return false;
 const estado=await db.prepare(`SELECT EXISTS(SELECT 1 FROM sqlite_schema WHERE name='v3_turnos') AS lista
  FROM piloto WHERE id=1 AND oficina=? AND estacion=?`).bind(o,ESTACIONES[o].id).first<{lista:number}>();
 if(!estado)return false;
 if(!estado.lista)await db.batch(tablas.map(q=>db.prepare(q)));
 return true;
}

// Los nombres proceden solo de SQL estático. Los valores del cliente se enlazan después.
export type Operacion=Pick<D1Database,"prepare"|"batch">;
export function operacion(db:D1Database,o:Oficina):Operacion{
 const tablas:Record<string,string>=o==="sanfernando"
  ?{piloto:"control_v3",programacion_oficial:"programacion_v3"}
  :{turnos:"v3_turnos",actividad_dia:"v3_actividad_dia",horarios:"v3_horarios"};
 return {
  prepare:(q:string)=>db.prepare(q.replace(/\b(piloto|programacion_oficial|turnos|actividad_dia|horarios)\b/g,n=>tablas[n]||n)),
  batch:<T>(ss:D1PreparedStatement[])=>db.batch<T>(ss)
 };
}
