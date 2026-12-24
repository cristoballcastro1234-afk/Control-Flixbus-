export const ESTACIONES={
 sanfernando:{id:"7628e209-3267-4fff-bf99-7255e109a9fc",destinos:["stgo","cur","scrz"]},
 santiago:{id:"e69c534e-f6ab-40d6-8b2e-82daa155971e",destinos:["sanf","cur","rgua","scrz","stgo"]},
 curico:{id:"81153994-0f99-48c7-8bf8-fc1d7ecc2fc0",destinos:["stgo","sanf","rgua","scrz","valdivia","pmontt"]},
 rancagua:{id:"9c7426d7-3d58-43aa-a839-c406e53be5e9",destinos:["stgo","sanf","cur","scrz"]},
 santacruz:{id:"23b9fd59-ce00-447d-bdd8-6e6f43f8f63a",destinos:["stgo","sanf","cur","rgua"]}
};

// Contrato común de Pages y del cron. Nunca reconstruir identidades a partir
// de un documento truncado o de otra estación.
const hora = value => typeof value === "string" && /^(?:[01]\d|2[0-3]):[0-5]\d$/.test(value);
const desvio = d => d === null || (d && hora(d.hora) &&
 ["ACTUAL","ESTIMATED"].includes(d.tipo) && Number.isFinite(d.segundos) &&
 (d.actualizado === null || Number.isFinite(d.actualizado)));

export function leerPrograma(raw, oficina, fecha) {
 try {
  const p=JSON.parse(raw);
  if (!Object.hasOwn(ESTACIONES,oficina)) return null;
  const station=ESTACIONES[oficina];
  if (p.estacion!==station.id || p.fecha!==fecha || !Number.isSafeInteger(p.actualizado) ||
      ![p.visibles,p.reservas,p.ausencias].every(a=>Array.isArray(a)&&a.length<=600) ||
      !p.visibles.length) return null;
  const ids=new Map(), slots=new Set(), visibles=new Set();
  for (const r of p.reservas) {
   const key=r.destino+":"+r.slotIndex;
   if (typeof r.rideId!=="string" || !r.rideId.trim() || r.rideId.length>100 ||
       ids.has(r.rideId) || slots.has(key) || !station.destinos.includes(r.destino) ||
       !Number.isSafeInteger(r.slotIndex) || r.slotIndex<0 || !hora(r.horaPlan)) return null;
   if (r.destino==="stgo" ? (!["directo","indirecto"].includes(r.tipo) ||
       !["sur","san-borja"].includes(r.terminal)) : (r.tipo!==""||r.terminal!=="")) return null;
   if(oficina==="santiago"&&r.destino==="stgo"&&r.terminal!=="san-borja")return null;
   ids.set(r.rideId,r);
   slots.add(key);
  }
  for (const r of p.visibles) {
   const slot=ids.get(r.rideId);
   if (!slot || visibles.has(r.rideId) ||
       ["destino","slotIndex","horaPlan","tipo","terminal"].some(k=>r[k]!==slot[k]) ||
       !desvio(r.llegada) || !desvio(r.salida) || typeof r.gps!=="boolean" ||\n       (r.canceladoOficial!==undefined && typeof r.canceladoOficial!=="boolean")) return null;
   visibles.add(r.rideId);
  }
  if (new Set(p.ausencias).size!==p.ausencias.length ||
      p.ausencias.some(id=>!visibles.has(id))) return null;
  return p;
 } catch { return null; }
}
