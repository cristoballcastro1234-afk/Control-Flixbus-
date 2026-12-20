// Conversión local de una exportación diaria ya autorizada y revisada.
// No usa la red, no ejecuta SQL y nunca copia identificadores de carrera a la salida.
import {readFileSync} from "node:fs";
import {pathToFileURL} from "node:url";
import {ESTACIONES,normalizarEstacion,coberturaSegura} from "../worker/gps-piloto.mjs";

export function prepararRespaldo(oficina,dia,payload){
 const n=Date.parse(dia+"T12:00:00Z");
 if(!Object.hasOwn(ESTACIONES,oficina)||!/^\d{4}-\d{2}-\d{2}$/.test(dia)||
    !Number.isFinite(n)||new Date(n).toISOString().slice(0,10)!==dia)throw Error("Oficina o fecha inválida");
 const {rows,omitidas}=normalizarEstacion(payload,oficina,n);
 // La tabla permanente no guarda identidad de carrera.
 if(new Set(rows.map(r=>r.destino+":"+r.horaPlan)).size!==rows.length)
  throw Error("Horarios simultáneos requieren la programación oficial");
 if(omitidas||!coberturaSegura(rows,[],null))throw Error("Revisar cobertura y estación antes de importar");
 const domingo=new Date(n).getUTCDay()===0;
 const grupo=domingo?"domingo":"semana";
 const horarios=rows.map(r=>[r.destino,r.horaPlan,r.tipo,r.terminal]);
 const datos=JSON.stringify(horarios).replaceAll("'","''");
 return `-- Revisar ${horarios.length} servicios del ${dia} para ${oficina} (${grupo}).
-- Una sola sentencia. No modifica grupos ya poblados.
INSERT INTO horarios(destino,slot_index,grupo,hora_plan,tipo,terminal)
SELECT json_extract(value,'$[0]'), ${domingo?3000000000000:2000000000000}+key, '${grupo}',
 json_extract(value,'$[1]'), json_extract(value,'$[2]'), json_extract(value,'$[3]')
FROM json_each('${datos}')
WHERE EXISTS(SELECT 1 FROM piloto WHERE id=1 AND oficina='${oficina}' AND estacion='${ESTACIONES[oficina].id}')
AND NOT EXISTS(SELECT 1 FROM horarios WHERE grupo='${grupo}');`;
}

if(process.argv[1]&&import.meta.url===pathToFileURL(process.argv[1]).href){
 try{
  const [, ,oficina,dia,archivo]=process.argv;
  const raw=readFileSync(archivo);
  if(raw.length>2500000)throw Error();
  console.log(prepararRespaldo(oficina,dia,JSON.parse(raw.toString())));
 }catch{
  console.error("No se generó SQL. Verifica oficina, fecha AAAA-MM-DD, archivo JSON y cobertura.");
  process.exitCode=1;
 }
}
