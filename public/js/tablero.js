"use strict";
const $=id=>document.getElementById(id);
let DEST={stgo:"Santiago",cur:"Curicó",scrz:"Santa Cruz"};
let usuarioActual="",realtime=false,conflicto=false,oficinaActual="",ws=null,wsConnected=false,wsRetry=0,wsTimer=null,wsRenew=null,wsHeartbeat=null,wsLastPong=0,changeTimer=null;
function officeURL(url){const u=new URL(url,location.origin);const o=oficinaActual||new URL(location.href).searchParams.get("oficina");if(o)u.searchParams.set("oficina",o);return u.pathname+u.search}
const TIPOS={"":"Sin definir",directo:"Directo",indirecto:"Indirecto"};
const TERMINALES={"":"Sin definir",sur:"Terminal Sur","san-borja":"San Borja"};
const CAMPOS={horaPlan:"Horario",busNum:"N° bus",horaLlegada:"Llegada",horaReal:"Salida",tipo:"Tipo",terminal:"Terminal",cancelado:"Cancelado",eliminado:"Retirado de hoy",motivo:"Motivo",observacion:"Observación"};
const TZ="America/Santiago";
const key=r=>r.destino+":"+r.slotIndex;
const horaFMT=new Intl.DateTimeFormat("es-CL",{timeZone:TZ,hour:"2-digit",minute:"2-digit",hourCycle:"h23"});
const diaFMT=new Intl.DateTimeFormat("es-CL",{timeZone:TZ,day:"2-digit",month:"2-digit",year:"numeric"});
const fechaFMT=new Intl.DateTimeFormat("es-CL",{timeZone:TZ,weekday:"long",day:"numeric",month:"long",year:"numeric"});
let revision=null,marcaPaso="",fecha="",grupo="",rol="",offset=0,loaded=false,serverRows=new Map(),jobs=[],sending=false,paused=false,failed="",lastSync=0,online=false,epoch=0,polling=false,refreshTimer=null,sendTimer=null,selected="",filter="",search="",nota=null,schedules=[],editing=null,logout=false;
const nodes=new Map(),sections=new Map();
const mobile=matchMedia("(max-width:800px)");let anteriores=false,printing=false;
function cronologicoMovil(){return mobile.matches&&!selected&&!printing;}
function columnasPC(){return !mobile.matches&&!selected&&!printing;}
function separarPrograma(filas){
 const programados=[],extras=[],retirados=[];
 for(const r of filas){
  if(r.eliminado)retirados.push(r);
  else if(r.manual)extras.push(r);
  else programados.push(r);
 }
 return {programados,extras,retirados};
}
function coincideEstado(r,filtro,ahora){
 if(filtro==="extras")return !!r.manual&&!r.eliminado;
 if(filtro==="proximas"){
  const hora=minutes(r.horaPlan);
  return !r.manual&&!r.eliminado&&!r.cancelado&&!r.horaReal&&hora!==null&&hora>=ahora;
 }
 return filtro?estado(r)===filtro:!r.eliminado;
}
function terminalExtra(destino){return destino==="stgo"&&oficinaActual==="santiago"?"san-borja":""}
function pendienteRegistro(r){return !r.eliminado&&!r.cancelado&&!completo(r);}
function resumenDestino(rows){const activos=rows.filter(r=>!r.eliminado);return {total:activos.length,sinSalida:activos.filter(r=>!r.cancelado&&!r.horaReal).length,despachados:activos.filter(r=>!r.cancelado&&!!r.horaReal).length,cancelados:activos.filter(r=>r.cancelado).length};}
function ordenarServicios(rows){return [...rows].sort((a,b)=>(minutes(a.horaPlan)??1440)-(minutes(b.horaPlan)??1440)||a.destino.localeCompare(b.destino)||a.slotIndex-b.slotIndex);}
// El catálogo acepta registros anteriores. La vista habitual solo ofrece
// los destinos finales de la oficina. No cambiar la identidad de un turno.
function destinosPanel(){
 const rutas={
  santiago:["cur","scrz","stgo"],
  curico:["stgo","valdivia","pmontt"],
  rancagua:["stgo","cur","scrz"],
  santacruz:["stgo"]
 };
 return (rutas[oficinaActual]||Object.keys(DEST)).filter(d=>Object.hasOwn(DEST,d));
}
function filasDelGrupo(all,d){
 if(d==="todos")return all;
 if(d==="otros"){
  const habituales=destinosPanel();
  return all.filter(r=>!habituales.includes(r.destino));
 }
 return all.filter(r=>r.destino===d);
}
function completo(r){return !!String(r.busNum||"").trim()&&minutes(r.horaLlegada)!==null&&minutes(r.horaReal)!==null;}
let gpsHabilitado=false,gpsPendiente=null,gpsSnapshot=null,programacionOficial=false;
function gpsVigente(){return !!gpsSnapshot&&gpsSnapshot.fecha===fecha&&official().getTime()-gpsSnapshot.actualizado>=-60000&&official().getTime()-gpsSnapshot.actualizado<600000;}
function gpsKey(r){return key(r)+":"+r.horaPlan}
function gpsIndex(rows){const ix=new Map();for(const r of rows){const k=gpsKey(r);ix.set(k,ix.has(k)?null:r)}return ix}
let viajeAbierto=null,avisosParciales=false;
function diferenciaPaso(p){
 if(!p.real||!Number.isInteger(p.minutos))return "Sin salida registrada";
 return p.minutos>0?p.minutos+" min de atraso":p.minutos<0?(-p.minutos)+" min de adelanto":"A la hora";
}
function ultimoPaso(pasos){
 // Una llegada todavía sin despacho no borra el atraso de la parada anterior.
 for(let i=pasos.length-1;i>=0;i--)if(pasos[i].real)return pasos[i];
 return pasos[pasos.length-1];
}
function describirPaso(p){
 if(!p)return "";
 const maquina=p.busNum?"Máquina "+p.busNum:"";
 const marca=p.real?"Salió "+p.real:p.horaLlegada?"Llegó "+p.horaLlegada:"";
 return [p.oficina,maquina,marca,diferenciaPaso(p)].filter(Boolean).join(" · ");
}
function resumenPasos(pasos){
 const ultimo=ultimoPaso(pasos);
 const previos=pasos.filter(p=>p!==ultimo&&p.real&&p.minutos>0)
  .map(p=>p.oficina+" +"+p.minutos+" min");
 return describirPaso(ultimo)+(previos.length?" · Antes en "+previos.join(" · "):"");
}
function textoPaso(r){
 if(!r.oficial||r.cancelado||r.eliminado)return "";
 return resumenPasos(r.pasos||[]);
}
function tarjetaPaso(p,local=false){
 const item=elem("li","marca-terminal"+(local?" marca-local":""));
 const cabecera=elem("div","marca-cabecera");
 const nombre=elem("strong","",p.oficina);
 const estado=elem("span","marca-diferencia",p.estado||diferenciaPaso(p));
 if(!p.estado&&p.real)estado.classList.add(p.minutos>0?"tarde":"puntual");
 cabecera.append(nombre,estado);
 const maquina=elem("div","marca-maquina",p.busNum?"Máquina N° "+p.busNum:"Máquina sin registrar");
 const horas=elem("dl","marca-horas");
 for(const [nombre,hora] of [["Programada",p.programada],["Llegada",p.horaLlegada],["Salida real",p.real]]){
  const par=elem("div");
  par.append(elem("dt","",nombre),elem("dd","",hora||"—"));
  horas.append(par);
 }
 item.append(cabecera,maquina,horas);
 return item;
}
function abrirViaje(k){
 const r=current(k);
 if(!r)return;
 viajeAbierto=k;
 actualizarViaje(r);
 const dlg=$("dlgRecorrido");
 dlg.showModal();
 dlg.scrollTop=0;
}
function actualizarViaje(r){
 const dlg=$("dlgRecorrido");
 if(!r){if(dlg?.open)dlg.close();viajeAbierto=null;return}
 const oficina=$("oficinaNombre").textContent;
 const destino=r.destino==="stgo"&&r.terminal?TERMINALES[r.terminal]:DEST[r.destino];
 setText($("viajeTitulo"),r.horaPlan+" · "+oficina+" → "+destino);
 const anteriores=r.oficial?r.pasos||[]:[];
 const lista=$("viajeMarcas");
 lista.replaceChildren(...anteriores.map(p=>tarjetaPaso(p)));
 const aviso=$("viajeAviso");
 const texto=[];
 if(!r.oficial)texto.push("Este registro no está vinculado a un viaje oficial.");
 else if(!anteriores.length)texto.push("Aún no hay marcaciones de otras oficinas para este viaje.");
 if(!online)texto.push("Sin conexión. Se muestran las últimas marcaciones recibidas.");
 else if(avisosParciales)texto.push("No se pudo consultar a todas las oficinas. Puede faltar alguna marcación.");
 aviso.hidden=!texto.length;setText(aviso,texto.join(" "));
 const estado=jobs.some(j=>key(j)===key(r))?"Sin guardar":r.eliminado?"Retirado":r.cancelado?"Cancelado":"";
 lista.append(tarjetaPaso({oficina:oficina+" · Aquí",busNum:r.busNum,horaLlegada:r.horaLlegada,
  programada:r.horaPlan,real:r.horaReal,minutos:delay(r),estado},true));
 const via=r.via||[];
 setText($("viajeSigue"),oficinaActual==="curico"&&r.destino==="stgo"
  ?tipoServicio(r)+" · Destino final en Santiago · "+destino
  :"Continúa hacia "+[...via,destino].join(" → "));
 $("viajeSigue").hidden=!r.oficial||r.cancelado||r.eliminado;
}
function tipoServicio(r){
 if(oficinaActual==="curico"&&r.destino==="stgo"&&r.oficial){
  // El itinerario ya viene en orden desde FlixBus, incluso sin posición en vivo.
  if(r.via?.length)return "Por "+r.via.join(" → ");
  if(r.tipo==="indirecto")return "Indirecto · Paradas sin confirmar";
  return r.tipo==="directo"?"Directo":"Recorrido sin confirmar";
 }
 if(r.destino==="stgo"&&r.via?.length)return "Indirecto · "+r.via.join(" → ");
 if(!r.oficial&&r.tipo==="indirecto"&&oficinaActual==="sanfernando")return "Indirecto · Terminal de Rancagua";
 return TIPOS[r.tipo]||"—";
}
function mostrarLlegadas(llegadas){
 const panel=$("avisosLlegada"),lista=$("listaLlegadas");
 if(!panel||!lista)return;
 panel.hidden=!llegadas.length;
 setText($("resumenLlegadas"),"Buses hacia esta oficina ("+llegadas.length+")");
 // Conservar las tarjetas abiertas si se actualiza la misma lista de viajes.
 const abiertos=new Set(Array.from(lista.querySelectorAll("details[open]"),el=>el.dataset.referencia));
 const scroll=lista.scrollTop;
 lista.replaceChildren();
 for(const viaje of llegadas){
  const bloque=elem("details","aviso-viaje");
  const titulo=viaje.dePaso?"De paso hacia "+viaje.destino:
   viaje.programada?"Llegada programada a las "+viaje.programada:"Destino final · "+$("oficinaNombre").textContent;
  const ultimo=ultimoPaso(viaje.pasos),primero=viaje.pasos[0];
  bloque.dataset.referencia=JSON.stringify([titulo,primero.oficina,primero.programada]);
  bloque.open=abiertos.has(bloque.dataset.referencia);
  const resumen=elem("summary");
  resumen.append(elem("strong","",titulo),elem("span","",resumenPasos(viaje.pasos)));
  const marcas=elem("ol","lista-marcas");
  const completar=()=>{if(bloque.open&&!marcas.childElementCount)marcas.append(...viaje.pasos.map(p=>tarjetaPaso(p)))};
  bloque.addEventListener("toggle",completar);
  completar();
  bloque.append(resumen,marcas);
  bloque.classList.toggle("con-atraso",ultimo.minutos>0);
  lista.append(bloque);
 }
 lista.scrollTop=scroll;
}
function gpsTexto(r,g){
 if(!r.oficial||r.cancelado||r.eliminado||r.horaReal)return "";
 if(!g)return "FlixBus · Programado · Sin estimación reciente";
 const parts=[];
 for(const [etiqueta,d] of [["Llegada",g.llegada],["Salida",g.salida]]){
  if(!d||(d.tipo==="ESTIMATED"&&d.actualizado!=null&&official().getTime()-d.actualizado>=600000))continue;
  const min=Math.round(d.segundos/60),dif=min===0?"":min>0?" (+"+min+" min)":" ("+min+" min)";
  parts.push(etiqueta+(d.tipo==="ACTUAL"?" informada ":" estimada ")+d.hora+dif);
 }
 if(!parts.length)parts.push(g.gps?"Programado, sin estimación":"Programado, sin datos GPS");
 return "FlixBus · "+parts.join(" · ");
}
function guardadoCompleto(r){const confirmado=serverRows.get(key(r));return !r.eliminado&&!!confirmado&&(confirmado.cancelado===true||confirmado.cancelado===1||completo(confirmado));}
function historialVisible(r){return !mobile.matches||["eliminado","despachado","cancelado","extras"].includes(filter)||guardadoCompleto(r)===anteriores;}
function setHistorial(valor){anteriores=valor;filter="";$("filtro").value="";search="";$("buscar").value="";render();}
function official(){return new Date(Date.now()+offset)}
function fechaChile(d){let p=diaFMT.formatToParts(d);const get=t=>p.find(x=>x.type===t)?.value;return get("day")+"-"+get("month")+"-"+get("year")}
function horaChile(d=official()){return horaFMT.format(d)}
function minutes(s){if(!/^\d{1,2}:\d{2}$/.test(s||""))return null;const [h,m]=s.split(":").map(Number);return h<24&&m<60?h*60+m:null}
const delay=r=>{const a=minutes(r.horaPlan),b=minutes(r.horaReal);return a===null||b===null?null:b-a};
function estado(r){if(r.eliminado)return "eliminado";if(r.cancelado)return "cancelado";if(r.horaReal)return "despachado";const a=minutes(r.horaPlan),b=minutes(horaChile());return a!==null&&b!==null&&b-a>5?"atrasado":"pendiente"}
function elem(tag,cls,txt){const e=document.createElement(tag);if(cls)e.className=cls;if(txt!==undefined)e.textContent=txt;return e}
function button(txt,cls,fn){const b=elem("button",cls,txt);b.type="button";b.addEventListener("click",fn);return b}
function setText(el,txt){if(el.textContent!==String(txt))el.textContent=txt}
function currentRows(){const rows=new Map([...serverRows].map(([k,v])=>[k,{...v}]));for(const j of jobs){if(j.fecha!==fecha)continue;const k=j.destino+":"+j.slotIndex;if(j.accion==="agregar"){if(!rows.has(k))rows.set(k,{destino:j.destino,slotIndex:j.slotIndex,horaPlan:j.horaPlan,busNum:"",horaLlegada:"",horaReal:"",tipo:"",terminal:terminalExtra(j.destino),cancelado:false,eliminado:false,motivo:"",observacion:"",manual:true});}else if(rows.has(k))Object.assign(rows.get(k),j.cambios)}return rows}
function authLost(){logout=true;stopRealtime();jobs=[];serverRows.clear();clearTimeout(sendTimer);location.replace("/login")}
async function api(url,body){const resp=await fetch(officeURL(url),{cache:"no-store",...(body?{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify(body)}:{})});if(resp.status===401){authLost();throw Object.assign(new Error("Sesión vencida"),{status:401})}let data;try{data=await resp.json()}catch{throw Object.assign(new Error("Respuesta inválida del servidor"),{status:resp.status||500})}if(!resp.ok)throw Object.assign(new Error(data.error||"No se pudo completar la operación"),{status:resp.status,conflicto:data.conflicto});return data}
function conexion(){const el=$("conexion"),s=$("estadoConexion");let msg,state;if(!loaded){state=failed?"error":"loading";msg=failed||"Conectando con el servidor…"}else if(failed){state="error";msg=(jobs.length?"Cambios sin guardar ("+jobs.length+"). ":"")+failed}else if(jobs.length){state="pending";msg=(sending?"Guardando":"Pendientes de guardar")+" · "+jobs.length+(online?"":" · Sin conexión")}else if(!online){state="error";msg="Sin conexión · mostrando los últimos datos del día"}else{state="ok";msg=(wsConnected?"En tiempo real":"En línea · respaldo periódico")+" · actualizado "+horaChile(new Date(lastSync))}el.dataset.state=state;setText(s,msg);$("reintentar").hidden=!failed&&!jobs.length&&online;$("descartar").hidden=!jobs.length||sending}
function clearDay(next){if(fecha===next)return;const had=jobs.length>0;fecha=next;revision=null;marcaPaso="";avisosParciales=false;actualizarViaje(null);mostrarLlegadas([]);anteriores=false;gpsPendiente=null;gpsSnapshot=null;programacionOficial=false;serverRows.clear();jobs=[];paused=false;conflicto=false;const aviso=failed.startsWith("Cambió el día")?failed:"";failed=aviso;epoch++;nodes.clear();sections.clear();$("tablero").replaceChildren();if($("dlgActividad").open){$("listaActividad").textContent="El día ha cambiado. Actualiza para ver la actividad de hoy."}if($("dlgNota").open)$("dlgNota").close();if($("dlgExtra").open)$("dlgExtra").close();if(had){failed="Cambió el día. Los cambios pendientes del día anterior se descartaron por la política de privacidad.";}}
async function refresh(){if(polling||logout)return;polling=true;const startEpoch=epoch;try{const query=loaded&&fecha&&revision!==null?"?fecha="+encodeURIComponent(fecha)+"&revision="+encodeURIComponent(revision)+"&paso="+encodeURIComponent(marcaPaso)+"&version=3.3":"?version=3.3";const d=await api("/api/turnos"+query);if(!d.fecha||!Number.isFinite(d.now)||!Number.isSafeInteger(d.revision)||(!Array.isArray(d.rows)&&!(d.sinCambios===true&&loaded&&d.fecha===fecha&&d.revision===revision)))throw Error("Datos del servidor inválidos");if(!oficinaActual)configureOffice(d);
 if(usuarioActual!==d.usuario||oficinaActual!==d.oficina){authLost();return}
 realtime=d.realtime===true;
 if(!realtime&&ws)stopRealtime();
 const changed=fecha!==d.fecha;clearDay(d.fecha);offset=d.now-Date.now();grupo=d.grupo;rol=d.rol;setText($("usuario"),d.usuario+(rol==="admin"?" · Administrador":""));$("horarios").hidden=rol!=="admin";if(Array.isArray(d.rows)&&(changed||startEpoch===epoch)){serverRows=new Map(d.rows.map(r=>[key(r),r]));revision=d.revision;marcaPaso=d.paso||"";avisosParciales=!!d.avisosParciales;mostrarLlegadas(d.llegadas||[]);programacionOficial=d.programacionOficial===true;
 gpsSnapshot=programacionOficial&&Array.isArray(d.gpsRows)?{fecha,rows:d.gpsRows,actualizado:d.gpsValidado}:null;
 }else if(d.sinCambios&&startEpoch===epoch){
  if(gpsSnapshot)gpsSnapshot.actualizado=d.gpsValidado;
  if(d.pasos){
   for(const [k,r] of serverRows)if(r.oficial)r.pasos=d.pasos[k]||[];
   avisosParciales=!!d.avisosParciales;mostrarLlegadas(d.llegadas||[]);marcaPaso=d.paso||"";
  }
 }
 online=true;loaded=true;lastSync=Date.now();if(!jobs.length&&!failed?.startsWith("Cambió el día"))failed="";$("tablero").setAttribute("aria-busy","false");gpsHabilitado=d.gpsHabilitado===true;gpsPendiente=d.gpsPendienteHasta;if(!gpsHabilitado)gpsSnapshot=null;render();if(!ws&&!wsTimer)connectRealtime();}catch(e){online=false;if(!loaded||!jobs.length)failed=e.message;conexion()}finally{polling=false;conexion()}}
// Los códigos de destino y las oficinas de salida son conceptos distintos.
// "stgo" puede significar dos terminales, por eso no ofrece un acceso automático.
function oficinaDelDestino(){
 const id=({scrz:"santacruz",cur:"curico",sanf:"sanfernando",rgua:"rancagua"})[selected];
 return id&&Array.from($("oficinaSelect").options).some(opt=>opt.value===id)?id:null;
}
function configureOffice(d){
 if(!d.oficina||!d.destinos||!Array.isArray(d.oficinas))throw Error("Oficina inválida");
 usuarioActual=d.usuario;oficinaActual=d.oficina;DEST=d.destinos;setText($("oficinaNombre"),d.oficinaNombre);
 const select=$("oficinaSelect");select.replaceChildren();
 for(const o of d.oficinas){const el=elem("option","",o.nombre);el.value=o.id;select.append(el)}
 select.value=oficinaActual;select.hidden=d.oficinas.length<2;$("etiquetaOficina").hidden=select.hidden;
 const opciones=destinosPanel().map(id=>[id,DEST[id]]);
 const tabs=$("destinos");tabs.dataset.oficina=oficinaActual;tabs.replaceChildren();for(const [id,label] of [["","Todos"],...opciones]){const b=elem("button","",label);b.dataset.destino=id;b.setAttribute("aria-label",id?"Destino "+label:"Todos los destinos");b.setAttribute("aria-pressed",String(!id));tabs.append(b)}
 for(const el of [$("formExtra").elements.destino,$("destinoHorario")]){el.replaceChildren();for(const [id,label] of opciones){const opt=elem("option","",label);opt.value=id;el.append(opt)}}
 const gps=$("gpsEnlaces");gps.replaceChildren();
 for(const e of (Array.isArray(d.estaciones)?d.estaciones:[])){
  if(!e||typeof e.id!=="string"||!/^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i.test(e.id)||typeof e.nombre!=="string")continue;
  const a=elem("a","secondary gps-directo","GPS oficial · Salidas desde "+e.nombre+" ↗");
  a.href="https://www.flixbus.cl/track/station/"+e.id+"/departures";a.target="_blank";a.rel="noopener noreferrer";gps.append(a);
 }
 gps.hidden=!gps.childElementCount;
}
function schedulePoll(){clearTimeout(refreshTimer);if(document.hidden||logout)return;refreshTimer=setTimeout(async()=>{await refresh();schedulePoll()},wsConnected?120000:60000)}
function stopRealtime(){
 clearTimeout(wsTimer);wsTimer=null;clearTimeout(wsRenew);clearInterval(wsHeartbeat);clearTimeout(changeTimer);changeTimer=null;
 const old=ws;ws=null;wsConnected=false;if(old){old.onclose=null;old.onerror=null;try{old.close()}catch{}}
}
function requestRefresh(){if(changeTimer)return;changeTimer=setTimeout(()=>{changeTimer=null;if(polling){requestRefresh();return}void refresh()},350)}
function connectRealtime(){
 if(!realtime||ws||wsTimer||document.hidden||logout||!oficinaActual)return;
 let sock;try{const url=new URL(officeURL("/api/realtime"),location.origin);url.protocol=location.protocol==="https:"?"wss:":"ws:";sock=new WebSocket(url);ws=sock}catch{retryRealtime();return}
 sock.onopen=()=>{if(ws!==sock)return;wsConnected=true;wsLastPong=Date.now();requestRefresh();schedulePoll();
 wsRenew=setTimeout(()=>{stopRealtime();connectRealtime();schedulePoll()},10*60000);
 wsHeartbeat=setInterval(()=>{if(Date.now()-wsLastPong>75000){try{sock.close()}catch{};return}try{sock.send("ping")}catch{}},30000)};
 sock.onmessage=e=>{if(ws!==sock)return;if(e.data==="pong"){wsLastPong=Date.now();wsRetry=0}else if(e.data==="cambio")requestRefresh()};
 sock.onerror=()=>{try{sock.close()}catch{}};
 sock.onclose=e=>{
  if(ws!==sock)return;
  const connected=wsConnected;
  stopRealtime();
  if(connected)schedulePoll();
  if(e.code===4001)requestRefresh();
  retryRealtime();
 };
}
function retryRealtime(){if(document.hidden||logout||wsTimer)return;const delay=Math.min(300000,1000*2**Math.min(wsRetry++,9));wsTimer=setTimeout(()=>{wsTimer=null;connectRealtime()},delay+Math.random()*1000)}

function ensureDay(){if(!fecha||!loaded)return;if(fechaChile(official())!==fecha){clearDay("");loaded=false;render();refresh();}}
function queueEdit(r,cambios){if(!loaded||!fecha)return;ensureDay();if(!loaded||!fecha)return;const last=jobs[jobs.length-1];const existing=last&&last.accion==="editar"&&(last!==jobs[0]||(!sending&&!paused))?last:null;const anterior=Object.fromEntries(Object.keys(cambios).map(k=>[k,r[k]]));
 if(existing&&existing.fecha===fecha&&existing.destino===r.destino&&existing.slotIndex===r.slotIndex){
  existing.anterior={...anterior,...existing.anterior};
  Object.assign(existing.cambios,cambios);
 }else jobs.push({accion:"editar",usuario:usuarioActual,fecha,destino:r.destino,slotIndex:r.slotIndex,anterior,cambios:{...cambios}});
 render();startPump(450)}
function startPump(ms=0){if(paused||sending||!jobs.length||logout)return;clearTimeout(sendTimer);sendTimer=setTimeout(pump,ms)}
async function pump(){if(sending||paused||!jobs.length||logout)return;ensureDay();if(!jobs.length)return;const j=jobs[0];sending=true;conexion();try{await api("/api/turnos",j);if(j.fecha!==fecha||jobs[0]!==j)return;const k=j.destino+":"+j.slotIndex;if(j.accion==="agregar"){if(!serverRows.has(k))serverRows.set(k,{destino:j.destino,slotIndex:j.slotIndex,horaPlan:j.horaPlan,busNum:"",horaLlegada:"",horaReal:"",tipo:"",terminal:terminalExtra(j.destino),cancelado:false,eliminado:false,motivo:"",observacion:"",manual:true})}else if(serverRows.has(k))Object.assign(serverRows.get(k),j.cambios);jobs.shift();epoch++;revision=null;online=true;failed="";render()}catch(e){if(j.fecha!==fecha)return;failed=e.message;online=!(e.status===undefined||e.status>=500);paused=true;if(e.status===409){conflicto=!!e.conflicto;await refresh()}else if(!e.status||e.status>=500||e.status===429){sendTimer=setTimeout(()=>{paused=false;startPump()},12000)}}finally{sending=false;conexion();if(!paused){if(jobs.length)startPump();else refresh()}}}
function current(k){return currentRows().get(k)}
function makeField(r,name,caption,type,options){const cell=elem("div","campo campo-"+name+" "+(name==="busNum"?"bus":name==="tipo"||name==="terminal"?"ruta":""));const label=elem("label","",caption);if(name==="tipo"||name==="terminal"){const value=elem("span","fixed-route");const pv=elem("span","print-value");cell.append(label,value,pv);return {cell,value,pv}}const input=elem(options?"select":"input");const inputId="field-"+r.destino+"-"+r.slotIndex+"-"+name;input.id=inputId;label.htmlFor=inputId;input.setAttribute("aria-label",caption+", "+r.horaPlan+" a "+DEST[r.destino]);if(options){for(const [v,t] of Object.entries(options)){const opt=elem("option","",t);opt.value=v;input.append(opt)}}else{input.type=type;if(name==="busNum"){input.placeholder="N° bus";input.maxLength=30;input.autocomplete="off";input.inputMode="numeric"}}
 const listener=()=>{const fresh=current(key(r));if(fresh)queueEdit(fresh,{[name]:input.value})};input.addEventListener(name==="busNum"?"input":"change",listener);input.addEventListener("blur",()=>setTimeout(render,0));cell.append(label);const wrap=elem("div",type==="time"?"hora-campo":"");wrap.append(input);if(type==="time"){const now=button("Ahora","now",()=>{const fresh=current(key(r));if(fresh)queueEdit(fresh,{[name]:horaChile()})});now.setAttribute("aria-label","Registrar "+caption.toLowerCase()+" ahora");wrap.append(now)}cell.append(wrap);const pv=elem("span","print-value");cell.append(pv);return {cell,input,pv}}
function action(txt,label,fn,extra=""){const b=button("","icon-button "+extra,fn);b.setAttribute("aria-label",label);b.title=label;b.append(elem("span","",txt),elem("span","action-label"," "+label));return b}
function createRow(r){const row=elem("div","fila");row.dataset.key=key(r);row.dataset.destino=r.destino;const time=elem("div","hora-col"),hour=elem("strong","hora"),ver=button("","abrir-viaje",()=>abrirViaje(key(r))),destination=elem("span","destino-fila",DEST[r.destino]),extra=elem("span","extra-label"),save=elem("span","saving-mark");ver.setAttribute("aria-haspopup","dialog");ver.append(hour,elem("span","ver-viaje no-print","Ver viaje"));time.append(ver,destination,extra,save);row.append(time);const fields={};for(const [n,c,t,o] of [["busNum","N° máquina","text",null],["tipo","Tipo de servicio","",TIPOS],["terminal","Terminal","",TERMINALES],["horaLlegada","Llegada","time",null],["horaReal","Salida real","time",null]]){fields[n]=makeField(r,n,c,t,o);row.append(fields[n].cell)}const state=elem("div","estado"),tag=elem("span","tag"),detail=elem("span","estado-detalle");state.append(tag,detail);row.append(state);const acts=elem("div","actions no-print");const cancel=action("×","Cancelar",()=>{const a=current(key(r));if(!a)return;if(a.cancelado){queueEdit(a,{cancelado:false,motivo:""})}else openNote(a,true)});const note=action("✎","Nota",()=>{const a=current(key(r));if(a)openNote(a,false)},"note-action");const remove=action("−","Quitar",()=>{const a=current(key(r));if(!a)return;if(confirm("¿Quitar de hoy el servicio "+a.horaPlan+" a "+DEST[a.destino]+"? Puedes recuperarlo en Eliminados de hoy."))queueEdit(a,{eliminado:true})},"remove");const restore=button("Restaurar","secondary restore",()=>{const a=current(key(r));if(a)queueEdit(a,{eliminado:false})});acts.append(cancel,note,remove,restore);row.append(acts);const via=elem("div","ruta-intermedia");via.hidden=true;row.append(via);const paso=button("","paso-oficina",()=>abrirViaje(key(r)));paso.setAttribute("aria-haspopup","dialog");paso.hidden=true;row.append(paso);const gps=elem("div","gps-line no-print");gps.hidden=true;row.append(gps);const line=elem("div","note-line");row.append(line);return {row,hour,ver,extra,save,fields,tag,detail,cancel,note,remove,restore,line,gps,paso,via}}
function createSection(d){const s=elem("section","grupo");s.dataset.destino=d;const head=elem("div","grupo-head");head.append(elem("h3","",d==="todos"?"Salidas por hora":d==="otros"?"Otros registros":"Hacia "+DEST[d]));const count=elem("span","grupo-count");head.append(count);const summary=elem("div","desktop-aid resumen-destino");const pendingCount=elem("span","resumen-pendientes"),sentCount=elem("span","resumen-despachados"),canceledCount=elem("span","resumen-cancelados");summary.append(pendingCount,sentCount,canceledCount);const columns=elem("div","columnas");for(const [t,c] of [["Horario",""],["Bus",""],["Tipo de servicio","ruta"],["Terminal","ruta"],["Llegada",""],["Salida real",""],["Estado",""],["Acciones","action-head"]])columns.append(elem("span",c,t));const rows=elem("div","rows");rows.tabIndex=0;rows.setAttribute("role","region");rows.setAttribute("aria-label",d==="todos"?"Servicios por horario":d==="otros"?"Otros registros":"Horarios hacia "+DEST[d]);const empty=elem("div","empty","No hay servicios para este filtro.");const sec={s,rows,count,empty,pendingCount,sentCount,canceledCount,firstPending:null};const jump=button("Ir al pendiente","desktop-aid ir-pendiente",()=>{const target=sec.firstPending;if(target&&rows.contains(target)&&!target.hidden){rows.scrollTo({top:Math.max(0,rows.scrollTop+target.getBoundingClientRect().top-rows.getBoundingClientRect().top-6),behavior:"smooth"})}});jump.disabled=true;sec.jump=jump;const tools=elem("div","desktop-aid panel-guia");tools.append(summary,jump);s.append(head,tools,columns,rows,empty);return sec}
function updateRow(n,r,isNext){
 const via=r.destino!=="stgo"&&r.via?.length?"Vía "+r.via.join(" → "):"";
 setText(n.via,via);n.via.hidden=!via;
 const paso=textoPaso(r);
 n.ver.setAttribute("aria-label","Ver marcaciones del viaje de las "+r.horaPlan+" hacia "+DEST[r.destino]);
 n.paso.setAttribute("aria-label",paso+" · Ver todas las marcaciones");
 setText(n.paso,paso);
 n.paso.hidden=!paso;
 n.paso.classList.toggle("con-atraso",!!paso&&ultimoPaso(r.pasos).minutos>0);
 const st=estado(r),lag=delay(r);n.row.dataset.status=st;n.row.classList.toggle("proxima",isNext&&st==="pendiente");setText(n.hour,r.horaPlan);setText(n.extra,r.simultanea?"Simultánea "+r.simultanea:r.oficial?"":r.manual?"Fuera de programación":"");const pending=jobs.some(j=>j.destino===r.destino&&j.slotIndex===r.slotIndex);setText(n.save,pending?"Sin guardar":"");for(const [k,f] of Object.entries(n.fields)){const val=r[k]??"";if(f.value){const text=(k==="tipo"?tipoServicio(r):TERMINALES[val])||"—";setText(f.value,text);f.value.classList.toggle("special",val==="indirecto"||val==="san-borja")}else{if(document.activeElement!==f.input&&f.input.value!==val)f.input.value=val;f.input.disabled=!!r.eliminado;}f.cell.querySelectorAll("button").forEach(b=>b.disabled=!!r.eliminado);setText(f.pv,(k==="tipo"?tipoServicio(r):k==="terminal"?TERMINALES[val]:val)||"—")}
 let label={eliminado:"Retirado",cancelado:"Cancelado",despachado:"Despachado",atrasado:"Atrasado",pendiente:isNext?"Próxima salida":r.horaLlegada?"En terminal":"Pendiente"}[st];n.tag.dataset.status=isNext&&st==="pendiente"?"proxima":st;setText(n.tag,label);let detail=st==="atrasado"?"+"+(minutes(horaChile())-minutes(r.horaPlan))+" min":st==="despachado"&&lag>5?"+"+lag+" min de atraso":st==="cancelado"?r.motivo||"":"";setText(n.detail,detail);n.cancel.hidden=n.note.hidden=n.remove.hidden=!!r.eliminado;n.restore.hidden=!r.eliminado;n.cancel.title=r.cancelado?"Deshacer cancelación":"Cancelar";n.cancel.setAttribute("aria-label",n.cancel.title);setText(n.cancel.firstChild,r.cancelado?"↶":"×");setText(n.cancel.lastChild," "+n.cancel.title);setText(n.line,r.observacion?"Nota: "+r.observacion:"");n.line.hidden=!r.observacion}
function render(){conexion();if(!loaded){$("cambiarOrigen").hidden=true;$("gpsEstado").hidden=true;$("otrasFilas").hidden=true;setText($("rutaActual"),"Salidas de hoy");setText($("fuenteDia"),"");for(const id of ["mTotal","mSalida","mPend","mAtraso","mCancel","mPct"])setText($(id),"—");setText($("fecha"),"Consultando fecha oficial de Chile…");setText($("reloj"),"");if(!sections.size)$("tablero").replaceChildren(elem("div","empty","Consultando el día operativo…"));return}setText($("fecha"),fechaFMT.format(official()));setText($("reloj"),horaChile());const actuales=currentRows();if(viajeAbierto&&$("dlgRecorrido").open)actualizarViaje(actuales.get(viajeAbierto));const all=ordenarServicios(actuales.values());const onlineGps=gpsHabilitado&&gpsVigente(),gi=gpsIndex(onlineGps?gpsSnapshot.rows:[]),li=gpsIndex(all);const missing=onlineGps?gpsSnapshot.rows.filter(x=>(!selected||x.destino===selected)&&!li.has(gpsKey(x))).length:0;const label=$("gpsEstado");label.hidden=!gpsHabilitado&&!programacionOficial;const respaldo=all.some(r=>!r.manual);
 const espera=gpsPendiente&&official().getTime()<=gpsPendiente;
 const ultima=gpsSnapshot?.actualizado?horaChile(new Date(gpsSnapshot.actualizado)):"";
 if(espera&&programacionOficial)setText(label,"FlixBus · Confirmando salidas simultáneas. Se mantiene el último horario válido.");
 else if(onlineGps)setText(label,"FlixBus · "+$("oficinaNombre").textContent+" → "+(selected?DEST[selected]:"Todos los destinos")+" · Consulta "+ultima+
  (missing?" · "+missing+" servicios sin coincidencia.":""));
 else if(programacionOficial)setText(label,"Último horario oficial del día"+(ultima?" · Consulta "+ultima:"")+" · Sin estimaciones recientes.");
 else if(espera)setText(label,"FlixBus · Primera lectura recibida. Esperando confirmación automática."+(respaldo?" Se muestra el respaldo.":""));
 else setText(label,respaldo?"Horarios de respaldo · Sin programación oficial confirmada para hoy.":"Sin programación oficial confirmada para hoy. Consulta el enlace GPS de la estación.");
 const alcance=filasDelGrupo(all,selected||"todos");
 const {programados,extras,retirados}=separarPrograma(alcance);
 const out=programados.filter(r=>estado(r)==="despachado"),cancel=programados.filter(r=>r.cancelado);
 const late=programados.filter(r=>estado(r)==="atrasado"),pending=programados.length-out.length-cancel.length;
 const origen=$("oficinaNombre").textContent;
 setText($("rutaActual"),selected?origen+" → "+DEST[selected]:"Salidas desde "+origen+" · Todos los destinos");
 setText($("fuenteDia"),"Día completo · Hora de Chile");
 const cambio=$("cambiarOrigen");
 cambio.hidden=!oficinaDelDestino();
 if(!cambio.hidden)setText(cambio,"Ver salidas desde "+DEST[selected]+" →");
 setText($("tipoPrograma"),programacionOficial?"Horario oficial":respaldo?"Horario de respaldo":"Sin horario confirmado");
 const detalle=[];
 if(extras.length)detalle.push(extras.length+" fuera de programación ("+extras.filter(r=>!r.horaReal&&!r.cancelado).length+" por salir)");
 if(retirados.length)detalle.push(retirados.length+" retirados del tablero");
 $("otrasFilas").hidden=!detalle.length;
 setText($("otrasFilas"),"Registros fuera de los indicadores · "+detalle.join(" · "));
 setText($("mTotal"),programados.length);setText($("mSalida"),out.length);setText($("mCancel"),cancel.length);setText($("mAtraso"),late.length);setText($("mPend"),pending);setText($("mPct"),out.length?Math.round(out.filter(r=>delay(r)!==null&&delay(r)<=5).length/out.length*100)+"%":"—");
 const paneles=destinosPanel(),otros=all.some(r=>!paneles.includes(r.destino));
 if(!sections.size){$("tablero").replaceChildren();for(const d of [...paneles,"otros","todos"]){const s=createSection(d);sections.set(d,s);$("tablero").append(s.s)}}
 const scope=all.filter(r=>!r.eliminado&&(!selected||selected===r.destino)),done=scope.filter(guardadoCompleto).length;
 setText($("porCompletar"),"Por completar ("+(scope.length-done)+")");setText($("salidasAnteriores"),"Salidas anteriores ("+done+")");$("porCompletar").setAttribute("aria-pressed",String(!anteriores));$("salidasAnteriores").setAttribute("aria-pressed",String(anteriores));
 const valid=new Set(all.map(key));for(const [k,n] of nodes){if(!valid.has(k)){n.row.remove();nodes.delete(k)}}
 const ahoraMin=minutes(horaChile()),mezclado=cronologicoMovil(),esPC=columnasPC()&&paneles.length>1;$("tablero").classList.toggle("desktop-columns",esPC);$("tablero").classList.toggle("four-columns",paneles.length>=4);
 for(const [d,sec] of sections){sec.s.hidden=mezclado?d!=="todos":d==="todos"||(d==="otros"&&!otros)||(!!selected&&selected!==d)}
 for(const d of (mezclado?["todos"]:[...paneles,"otros"])){const sec=sections.get(d),rows=filasDelGrupo(all,d),next=rows.find(r=>coincideEstado(r,"proximas",ahoraMin));let visible=0;let prev=null;sec.firstPending=null;for(const r of rows){let n=nodes.get(key(r));if(!n){n=createRow(r);nodes.set(key(r),n)}updateRow(n,r,next===r);const g=r.oficial&&li.get(gpsKey(r))&&gi.get(gpsKey(r));const gt=gpsTexto(r,g);setText(n.gps,gt);n.gps.hidden=!gt;const matches=coincideEstado(r,filter,ahoraMin)&&(!search||(DEST[r.destino]+" "+r.horaPlan+" "+r.busNum+" "+(r.pasos||[]).map(p=>p.busNum).join(" ")+" "+tipoServicio(r)+" "+(r.via||[]).join(" ")+" "+(TERMINALES[r.terminal]||"")).toLowerCase().includes(search));n.row.hidden=!matches;n.row.classList.toggle("mobile-history-hidden",!historialVisible(r));if(matches&&historialVisible(r)){visible++;if(esPC&&!sec.firstPending&&pendienteRegistro(r))sec.firstPending=n.row}const expected=prev?prev.nextElementSibling:sec.rows.firstElementChild;if(n.row!==expected)sec.rows.insertBefore(n.row,expected);prev=n.row}setText(sec.count,visible+" de "+rows.filter(r=>filter==="eliminado"?r.eliminado:!r.eliminado).length+" registros");if(esPC){const info=resumenDestino(separarPrograma(rows).programados);setText(sec.pendingCount,info.sinSalida+" por salir");setText(sec.sentCount,info.despachados+" despachados");setText(sec.canceledCount,info.cancelados+" cancelados");sec.canceledCount.hidden=!info.cancelados;sec.jump.disabled=!sec.firstPending}sec.empty.hidden=visible>0;setText(sec.empty,filter==="proximas"?"Sin próximas salidas para este filtro.":mobile.matches&&anteriores?"No hay salidas anteriores para este filtro.":mobile.matches?"No hay servicios por completar para este filtro.":"No hay servicios para este filtro.")}
}
function openNote(r,cancel){nota={k:key(r),cancel,fecha};setText($("notaSub"),DEST[r.destino].toUpperCase()+" · "+r.horaPlan);setText($("notaTitulo"),cancel?"Cancelar servicio":"Observaciones");$("motivoWrap").hidden=!cancel&&!r.cancelado;const f=$("formNota");f.elements.motivo.value=r.motivo||"";f.elements.observacion.value=r.observacion||"";setText($("notaGuardar"),cancel?"Confirmar cancelación":"Guardar nota");$("dlgNota").showModal()}
$("formNota").addEventListener("submit",e=>{e.preventDefault();const f=e.currentTarget,r=nota&&current(nota.k);if(r&&nota.fecha===fecha){const changes={observacion:f.elements.observacion.value.trim()};if(nota.cancel)changes.cancelado=true;if(nota.cancel||r.cancelado)changes.motivo=f.elements.motivo.value;queueEdit(r,changes)}$("dlgNota").close()});
$("dlgRecorrido").addEventListener("close",()=>{viajeAbierto=null;$("viajeMarcas").replaceChildren()});
$("extra").addEventListener("click",()=>{if(!loaded)return;$("formExtra").reset();if(selected)$("formExtra").elements.destino.value=selected;$("dlgExtra").showModal()});
$("formExtra").addEventListener("submit",e=>{e.preventDefault();ensureDay();if(!loaded)return;const f=e.currentTarget;const slotIndex=Date.now()*1000+crypto.getRandomValues(new Uint32Array(1))[0]%1000;jobs.push({accion:"agregar",usuario:usuarioActual,fecha,destino:f.elements.destino.value,slotIndex,horaPlan:f.elements.horaPlan.value});$("dlgExtra").close();render();startPump()});
$("porCompletar").addEventListener("click",()=>setHistorial(false));$("salidasAnteriores").addEventListener("click",()=>setHistorial(true));mobile.addEventListener("change",render);
window.addEventListener("beforeprint",()=>{printing=true;if(loaded)render()});window.addEventListener("afterprint",()=>{printing=false;if(loaded)render()});
$("destinos").addEventListener("click",e=>{const b=e.target.closest("button");if(!b)return;selected=b.dataset.destino;for(const el of $("destinos").querySelectorAll("button"))el.setAttribute("aria-pressed",String(el===b));render()});
$("buscar").addEventListener("input",e=>{search=e.target.value.trim().toLowerCase();render()});$("filtro").addEventListener("change",e=>{filter=e.target.value;if(mobile.matches)anteriores=filter==="cancelado"||filter==="despachado";render()});
$("reintentar").addEventListener("click",async()=>{
 if(conflicto&&jobs.length){
  const j=jobs[0];
  await refresh();
  const fila=serverRows.get(key(j));
  if(!online||!fila||jobs[0]!==j)return;
  const detalle=Object.keys(j.cambios).map(k=>CAMPOS[k]+": "+valueText(k,fila[k])+" → "+valueText(k,j.cambios[k])).join("\n");
  if(!confirm("Otro dispositivo editó este registro. ¿Reemplazar estos valores?\n"+detalle))return;
  j.anterior=Object.fromEntries(Object.keys(j.cambios).map(k=>[k,fila[k]]));
 }
 conflicto=false;failed="";paused=false;revision=null;refresh();startPump()
});$("descartar").addEventListener("click",()=>{if(!sending&&confirm("¿Descartar todos los cambios que todavía no se han guardado?")){jobs=[];conflicto=false;paused=false;failed="";render();refresh()}});
$("imprimir").addEventListener("click",()=>{if(jobs.length&&!confirm("Hay cambios sin confirmar en el servidor. ¿Imprimir de todas formas?"))return;if(loaded)window.print()});
$("salir").addEventListener("click",async()=>{if(jobs.length&&!confirm("Hay cambios sin guardar. ¿Salir y descartarlos?"))return;try{await api("/api/auth",{accion:"logout"});authLost()}catch(e){alert("No se pudo cerrar la sesión en el servidor. Reintenta.")}});
document.querySelectorAll("[data-close]").forEach(b=>b.addEventListener("click",()=>$(b.dataset.close).close()));
function valueText(k,v){if(k==="tipo")return TIPOS[v??""]||"Sin definir";if(k==="terminal")return TERMINALES[v??""]||"Sin definir";if(k==="cancelado"||k==="eliminado")return v?"Sí":"No";return v===null||v===""||v===undefined?"—":String(v)}
async function loadActivity(){const list=$("listaActividad");list.replaceChildren(elem("p","","Cargando actividad…"));try{const d=await api("/api/turnos?accion=actividad");if(d.fecha!==fecha){list.replaceChildren(elem("p","","Cambió el día. Actualiza el tablero."));await refresh();return}list.replaceChildren();for(const a of d.actividad){const item=elem("article","activity-item"),now=JSON.parse(a.nuevo),before=a.anterior?JSON.parse(a.anterior):{};const line=elem("div");line.append(elem("strong","",(a.usuario||"Sistema")+" · "+DEST[a.destino]+" · "+now.horaPlan),elem("time","","  •  "+horaChile(new Date(a.momento))));item.append(line);const changes=Object.keys(CAMPOS).filter(k=>a.anterior?valueText(k,before[k])!==valueText(k,now[k]):!["—","No","Sin definir"].includes(valueText(k,now[k])));item.append(elem("p","",changes.map(k=>CAMPOS[k]+": "+(a.anterior?valueText(k,before[k])+" → ":"")+valueText(k,now[k])).join("\n")||"Registro creado"));list.append(item)}if(!d.actividad.length)list.append(elem("p","","Todavía no hay cambios registrados hoy."))}catch(e){list.replaceChildren(elem("p","",e.message))}}
$("actividad").addEventListener("click",()=>{if(!loaded)return;$("dlgActividad").showModal();loadActivity()});$("actualizarActividad").addEventListener("click",loadActivity);
function scheduleMessage(msg,error=false){const el=$("msgHorario");el.hidden=!msg;el.classList.toggle("error",error);setText(el,msg)}
function resetSchedule(){editing=null;$("horasLote").value="";$("cargaHorarios").open=false;$("formHorario").reset();const t=$("formHorario").elements.terminal;t.disabled=oficinaActual==="santiago";if(t.disabled)t.value="san-borja";setText($("tituloHorario"),"Agregar horario");$("cancelarEdicion").hidden=true;document.querySelectorAll(".ruta-config").forEach(el=>el.hidden=$("destinoHorario").value!=="stgo")}
function drawSchedules(){const list=$("listaHorarios"),d=$("destinoHorario").value,g=$("grupoHorario").value,r=schedules.filter(h=>h.destino===d&&h.grupo===g);list.replaceChildren();if(!r.length){list.append(elem("div","empty","No hay horarios configurados para este destino y grupo de días."));return}for(const h of r){const item=elem("article","schedule-item"),desc=elem("div");desc.append(elem("strong","",h.horaPlan));if(d==="stgo")desc.append(elem("p","",(TIPOS[h.tipo]||"Sin definir")+" · "+(TERMINALES[h.terminal]||"Sin definir")));const actions=elem("div","actions");const edit=button("Editar","secondary",()=>{resetSchedule();editing=h;$("formHorario").elements.horaPlan.value=h.horaPlan;$("formHorario").elements.tipo.value=h.tipo||"directo";$("formHorario").elements.terminal.value=oficinaActual==="santiago"?"san-borja":h.terminal||"sur";setText($("tituloHorario"),"Editar horario");$("cancelarEdicion").hidden=false;$("formHorario").elements.horaPlan.focus()});const del=button("Eliminar","secondary danger-text",async()=>{if(!confirm("¿Eliminar permanentemente "+h.horaPlan+" a "+DEST[h.destino]+"? Los registros ya anotados de hoy se conservarán hasta el cierre del día."))return;del.disabled=true;try{await api("/api/horarios",{accion:"eliminar",destino:h.destino,slotIndex:h.slotIndex});resetSchedule();await loadSchedules();await refresh();scheduleMessage("Horario permanente eliminado.")}catch(e){scheduleMessage(e.message,true)}finally{del.disabled=false}});actions.append(edit,del);item.append(desc,actions);list.append(item)}}
async function loadSchedules(){try{schedules=await api("/api/horarios");drawSchedules()}catch(e){scheduleMessage(e.message,true)}}
$("horarios").addEventListener("click",()=>{if(rol!=="admin")return;$("grupoHorario").value=grupo;$("destinoHorario").value=selected||destinosPanel()[0];resetSchedule();scheduleMessage("");$("dlgHorarios").showModal();loadSchedules()});
for(const id of ["grupoHorario","destinoHorario"])$(id).addEventListener("change",()=>{resetSchedule();scheduleMessage("");drawSchedules()});$("cancelarEdicion").addEventListener("click",resetSchedule);
$("formHorario").addEventListener("submit",async e=>{e.preventDefault();const f=e.currentTarget,d=$("destinoHorario").value,g=$("grupoHorario").value,b=$("guardarHorario");b.disabled=true;$("grupoHorario").disabled=true;$("destinoHorario").disabled=true;try{await api("/api/horarios",{accion:editing?"editar":"agregar",slotIndex:editing?.slotIndex,destino:d,grupo:g,horaPlan:f.elements.horaPlan.value,tipo:d==="stgo"?f.elements.tipo.value:"",terminal:d==="stgo"?f.elements.terminal.value:""});resetSchedule();await loadSchedules();await refresh();scheduleMessage("Horario permanente guardado.")}catch(e){scheduleMessage(e.message,true)}finally{b.disabled=false;$("grupoHorario").disabled=false;$("destinoHorario").disabled=false}});
$("guardarLote").addEventListener("click",async()=>{
 const destino=$("destinoHorario").value,grupo=$("grupoHorario").value;
 const horas=$("horasLote").value.trim().split(/[\s,;]+/).filter(Boolean).map(h=>/^\d:\d{2}$/.test(h)?"0"+h:h).sort();
 if(editing)return scheduleMessage("Cancela la edición individual antes de cargar varias salidas.",true);
 if(!horas.length||horas.length>600||horas.some(h=>minutes(h)===null)||new Set(horas).size!==horas.length)
  return scheduleMessage("Pega de 1 a 600 horas válidas en formato HH:MM, sin repetir.",true);
 const f=$("formHorario").elements;
 const tipo=destino==="stgo"?f.tipo.value:"",terminal=destino==="stgo"?f.terminal.value:"";
 const detalle=[$("oficinaNombre").textContent+" → "+DEST[destino],grupo==="domingo"?"Domingo":"Lunes a sábado"];
 if(tipo)detalle.push(TIPOS[tipo]+" · "+TERMINALES[terminal]);
 detalle.push(horas.join(", "),"¿Agregar "+horas.length+" salidas de respaldo?");
 if(!confirm(detalle.join("\n")))return;
 const controls=["guardarLote","guardarHorario","grupoHorario","destinoHorario","horasLote"].map($);
 controls.forEach(el=>el.disabled=true);
 try{
  const result=await api("/api/horarios",{accion:"importar",oficina:oficinaActual,destino,grupo,horas,tipo,terminal});
  resetSchedule();await loadSchedules();await refresh();
  scheduleMessage("Salidas agregadas en "+$("oficinaNombre").textContent+" · "+result.agregados);
 }catch(e){scheduleMessage(e.message,true)}
 finally{controls.forEach(el=>el.disabled=false)}
});
function cambiarOficina(oficina){
 if(!oficina||oficina===oficinaActual)return;
 if(jobs.length||sending){
  alert("Espera a que se guarden los cambios antes de cambiar de oficina.");
  $("oficinaSelect").value=oficinaActual;
  return;
 }
 const u=new URL(location.href);
 u.searchParams.set("oficina",oficina);
 location.assign(u);
}
$("oficinaSelect").addEventListener("change",e=>cambiarOficina(e.target.value));
$("cambiarOrigen").addEventListener("click",()=>cambiarOficina(oficinaDelDestino()));
document.addEventListener("visibilitychange",()=>{clearTimeout(refreshTimer);if(document.hidden)stopRealtime();if(!document.hidden){ensureDay();refresh().then(schedulePoll);if(jobs.length&&!failed){paused=false;startPump()}}});window.addEventListener("online",()=>{wsRetry=0;clearTimeout(wsTimer);wsTimer=null;if(conflicto){refresh();return}paused=false;failed="";startPump();refresh()});window.addEventListener("offline",()=>{stopRealtime();online=false;conexion()});window.addEventListener("beforeunload",e=>{if(jobs.length&&!logout){e.preventDefault();e.returnValue=""}});setInterval(()=>{ensureDay();if(loaded)render()},15000);refresh().then(schedulePoll);
