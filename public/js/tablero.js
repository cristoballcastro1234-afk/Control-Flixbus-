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
let revision=null,marcaPaso="",fecha="",grupo="",rol="",offset=0,loaded=false,serverRows=new Map(),jobs=[],sending=false,paused=false,failed="",lastSync=0,online=false,epoch=0,polling=false,refreshTimer=null,sendTimer=null,filter="",search="",nota=null,schedules=[],editing=null,logout=false;
const nodes=new Map(),sections=new Map();
// El ancho adapta la distribución. Una ventana de PC angosta sigue mostrando el día completo.
const compactLayout=matchMedia("(max-width:990px)");
const mobile=matchMedia("(pointer:coarse) and (hover:none) and (max-width:800px), (pointer:coarse) and (hover:none) and (max-width:1024px) and (max-height:540px)");
let anteriores=false,printing=false;
// Mantener la lista actual en tablets y el tablero normal en computadores, incluso con ventana angosta.
const formatoTelefono=matchMedia("(max-width:600px), (orientation:landscape) and (max-height:540px)");
let prefiereColumnas=false;
function esTelefono(){return mobile.matches&&formatoTelefono.matches&&!printing}
function columnasTelefono(){return esTelefono()&&prefiereColumnas}
function listaMovil(){return mobile.matches&&!printing&&!columnasTelefono()}
function claveVista(){return "control.vista.celular."+usuarioActual}
function elegirVista(columnas){
 if(!esTelefono()||!loaded||columnas===prefiereColumnas)return;
 prefiereColumnas=columnas;
 try{localStorage.setItem(claveVista(),columnas?"columnas":"lista")}catch{/* Se mantiene en esta sesión. */}
 render();
}
function mostrarSelector(){
 const disponible=esTelefono();
 $("vistaCelular").hidden=!disponible;
 $("verTodos").hidden=disponible;
 $("vistaLista").setAttribute("aria-pressed",String(!prefiereColumnas));
 $("vistaColumnas").setAttribute("aria-pressed",String(prefiereColumnas));
}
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
 if(filtro==="pendiente")return !r.eliminado&&!r.cancelado&&!r.horaReal;
 return filtro?estado(r)===filtro:!r.eliminado;
}
function terminalExtra(destino){return destino==="stgo"&&oficinaActual==="santiago"?"san-borja":""}
function pendienteRegistro(r){return !r.eliminado&&!r.cancelado&&!r.horaReal;}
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
 setText($("viajeTitulo"),r.horaPlan+" · "+oficina+" → "+DEST[r.destino]);
 pintarRuta($("viajeRuta"),r);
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
 const estado=jobs.some(j=>key(j)===key(r))?"Sin guardar":r.eliminado?"Retirado":r.canceladoGPS?"Cancelado por FlixBus":r.cancelado?"Cancelado":"";
 lista.append(tarjetaPaso({oficina:oficina+" · Aquí",busNum:r.busNum,horaLlegada:r.horaLlegada,
  programada:r.horaPlan,real:r.horaReal,minutos:delay(r),estado},true));
}
function datosRuta(r){
 // Las paradas conocidas vienen en orden. Una lista vacía por sí sola
 // no confirma un servicio directo, ni identifica el terminal de llegada.
 const via=r.via||[];
 const tipo=via.length?"indirecto":["directo","indirecto"].includes(r.tipo)?r.tipo:"";
 const terminal=r.destino==="stgo"&&["sur","san-borja"].includes(r.terminal)?r.terminal:"";
 let detalle="";
 if(via.length)detalle=via.map(p=>p==="Terminal de Rancagua"?"Rancagua Terminal":p).join(" – ");
 else if(tipo==="indirecto")detalle="Paradas sin confirmar";
 if(r.destino==="stgo"&&!terminal)detalle=[detalle,"Terminal sin confirmar"].filter(Boolean).join(" · ");
 return {tipo,terminal,detalle};
}
function pintarRuta(el,r){
 const {tipo,terminal,detalle}=datosRuta(r);
 const firma=tipo+"|"+terminal+"|"+detalle;
 if(el.dataset.ruta===firma)return;
 el.dataset.ruta=firma;
 el.replaceChildren();
 el.hidden=!tipo&&!terminal&&!detalle;
 if(tipo){
  const etiqueta=elem("span","ruta-tipo journey "+tipo,TIPOS[tipo]);
  etiqueta.prepend(svgNode(tipo==="directo"?"arrow":"route",16));
  el.append(etiqueta);
 }
 if(terminal)el.append(elem("span","ruta-terminal terminal "+terminal,TERMINALES[terminal]));
 if(detalle)el.append(elem("span","ruta-paradas via",detalle));
}
function mostrarLlegadas(llegadas){
 const panel=$("verLlegadas"),lista=$("listaLlegadas");
 if(!panel||!lista)return;
 panel.hidden=!llegadas.length;
 if(!llegadas.length&&$("dlgLlegadas").open)$("dlgLlegadas").close();
 setText($("resumenLlegadas"),"En camino ("+llegadas.length+")");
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
function partesGPS(r,g){
 if(!r.oficial||r.cancelado||r.eliminado||r.horaReal)return null;
 if(!g)return {detalle:"Programado · Sin estimación reciente"};
 const parts=[];
 let estimada="";
 // gpsVigente ya verificó la consulta. La estimación puede haber sido
 // calculada antes y seguir publicada en esa misma respuesta de FlixBus.
 for(const [etiqueta,d] of [["Salida",g.salida],["Llegada",g.llegada]]){
  if(!d)continue;
  // Mostrar el minuto de la hora publicada, sin redondear los segundos al siguiente.
  const min=Math.floor(d.segundos/60),dif=min===0?"":min>0?" (+"+min+" min)":" ("+min+" min)";
  const texto=etiqueta+(d.tipo==="ACTUAL"?" informada ":" estimada ")+d.hora;
  if(etiqueta==="Salida"&&d.tipo==="ESTIMATED"){
   estimada=texto+(min>0?dif:"");
   parts.push(min>0?"":dif);
  }else parts.push(texto+dif);
 }
 if(!parts.length)parts.push(g.gps?"Programado, sin estimación":"Programado, sin datos GPS");
 return {estimada,detalle:parts.join(" · ")};
}
function pintarGPS(el,r,g){
 const info=partesGPS(r,g);
 el.hidden=!info;
 if(!info){setText(el,"");return}
 const {estimada="",detalle}=info;
 const prefijo="FlixBus · ";
 if(el.textContent===prefijo+estimada+detalle)return;
 if(estimada)el.replaceChildren(prefijo,elem("strong","",estimada),detalle);
 else setText(el,prefijo+detalle);
}
function salidaConfirmada(r){
 const confirmado=serverRows.get(key(r));
 return !!confirmado&&!confirmado.eliminado&&(!!confirmado.cancelado||minutes(confirmado.horaReal)!==null);
}
function enHistorial(r){
 // Una edición local o una desconexión no deben retirar la ficha de la vista en uso.
 const k=key(r);
 if(!anteriores&&(jobs.some(j=>key(j)===k)||nodes.get(k)?.row.querySelector("input:focus")))return false;
 return salidaConfirmada(r);
}
function historialVisible(r){
 if(!listaMovil()||search||["eliminado","despachado","cancelado","extras"].includes(filter))return true;
 return enHistorial(r)===anteriores;
}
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
function conexion(){const el=$("conexion"),s=$("estadoConexion");let msg,state;if(!loaded){state=failed?"error":"loading";msg=failed||"Conectando con el servidor…"}else if(failed){state="error";msg=(jobs.length?"Cambios sin guardar ("+jobs.length+"). ":"")+failed}else if(jobs.length){state="pending";msg=(sending?"Guardando":"Pendientes de guardar")+" · "+jobs.length+(online?"":" · Sin conexión")}else if(!online){state="error";msg="Sin conexión · mostrando los últimos datos del día"}else{state="ok";msg=(wsConnected?"En tiempo real":mobile.matches?"En línea · respaldo":"En línea · respaldo periódico")+(mobile.matches?" · ":" · actualizado ")+horaChile(new Date(lastSync))}el.dataset.state=state;setText(s,msg);$("reintentar").hidden=!failed&&!jobs.length&&online;$("descartar").hidden=!jobs.length||sending}
function clearDay(next){if(fecha===next)return;const had=jobs.length>0;fecha=next;revision=null;marcaPaso="";avisosParciales=false;actualizarViaje(null);mostrarLlegadas([]);anteriores=false;gpsPendiente=null;gpsSnapshot=null;programacionOficial=false;serverRows.clear();jobs=[];paused=false;conflicto=false;const aviso=failed.startsWith("Cambió el día")?failed:"";failed=aviso;epoch++;nodes.clear();sections.clear();resetUndo();editSnapshot=null;for(const id of ["dlgEditar","dlgOpciones"])if($(id).open)$(id).close();$("tablero").replaceChildren();if($("dlgActividad").open){$("listaActividad").textContent="El día ha cambiado. Actualiza para ver la actividad de hoy."}if($("dlgNota").open)$("dlgNota").close();if($("dlgExtra").open)$("dlgExtra").close();if(had){failed="Cambió el día. Los cambios pendientes del día anterior se descartaron por la política de privacidad.";}}
async function refresh(){
 if(polling||logout)return;
 polling=true;
 const startEpoch=epoch;
 try{
 const query=loaded&&fecha&&revision!==null?"?fecha="+encodeURIComponent(fecha)+"&revision="+encodeURIComponent(revision)+"&paso="+encodeURIComponent(marcaPaso)+"&version=3.3":"?version=3.3";
 const d=await api("/api/turnos"+query);
 // Si se guardó una marcación mientras se consultaba el tablero, pedir la
 // revisión actual sin volver a enviar el registro ya confirmado.
 if(startEpoch!==epoch){
  if(!logout&&!document.hidden)requestRefresh();
  return;
 }
 if(!d.fecha||!Number.isFinite(d.now)||!Number.isSafeInteger(d.revision)||(!Array.isArray(d.rows)&&!(d.sinCambios===true&&loaded&&d.fecha===fecha&&d.revision===revision)))throw Error("Datos del servidor inválidos");
 if(!oficinaActual)configureOffice(d);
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
function configureOffice(d){
 if(!d.oficina||!d.destinos||!Array.isArray(d.oficinas))throw Error("Oficina inválida");
 usuarioActual=d.usuario;oficinaActual=d.oficina;DEST=d.destinos;setText($("oficinaNombre"),d.oficinaNombre);
 try{prefiereColumnas=localStorage.getItem(claveVista())==="columnas"}catch{prefiereColumnas=false}
 const select=$("oficinaSelect");select.replaceChildren();
 for(const o of d.oficinas){const el=elem("option","",o.nombre);el.value=o.id;select.append(el)}
 select.value=oficinaActual;select.hidden=d.oficinas.length<2;$("etiquetaOficina").hidden=select.hidden;
 const opciones=destinosPanel().map(id=>[id,DEST[id]]);
 $("abrirChat").disabled=false;
 document.dispatchEvent(new Event("oficinalista"));
 for(const el of [$("formExtra").elements.destino,$("destinoHorario")]){el.replaceChildren();for(const [id,label] of opciones){const opt=elem("option","",label);opt.value=id;el.append(opt)}}
 const gps=$("gpsEnlaces");gps.replaceChildren();
 for(const e of (Array.isArray(d.estaciones)?d.estaciones:[])){
  if(!e||typeof e.id!=="string"||!/^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i.test(e.id)||typeof e.nombre!=="string")continue;
  const a=elem("a","gps-directo","GPS oficial ↗");a.title="Salidas desde "+e.nombre;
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
const svg={
 bus:'<rect x="4" y="3" width="16" height="16" rx="4"/><path d="M4 12h16M5 6h14M7 19v2m10-2v2M8 15.5h.2m7.6 0h.2"/>',
 board:'<rect x="3" y="3" width="18" height="18" rx="3"/><path d="M3 9h18M9 9v12"/>',
 route:'<circle cx="5" cy="17" r="2.5"/><circle cx="19" cy="6" r="2.5"/><path d="M7.5 17h9a2.8 2.8 0 1 0 0-5.6h-9a2.7 2.7 0 1 1 0-5.4h9"/>',
 clock:'<circle cx="12" cy="12" r="9"/><path d="M12 7v5l3 2"/>',
 history:'<path d="M3 4v5h5M3.5 9a9 9 0 1 1 1 8M12 7v5l3 2"/>',
 help:'<circle cx="12" cy="12" r="9.3"/><path d="M9.3 9a2.7 2.7 0 1 1 4.3 2.2c-1.3.9-1.6 1.1-1.6 2.2m0 3.2h.01"/>',
 menu:'<path d="M4 6h16M4 12h16M4 18h16"/>',
 pin:'<path d="M20 10c0 5-8 12-8 12S4 15 4 10a8 8 0 1 1 16 0z"/><circle cx="12" cy="10" r="2.6"/>',
 down:'<path d="m6 9 6 6 6-6"/>',
 right:'<path d="m9 6 6 6-6 6"/>',
 arrow:'<path d="M4 12h16m-6-6 6 6-6 6"/>',
 calendar:'<rect x="3" y="5" width="18" height="16" rx="2"/><path d="M7 3v4m10-4v4M3 10h18M7 14h1m4 0h1m3 0h1M7 17h1m4 0h1"/>',
 check:'<path d="m5 12 4 4L19 6"/>',
 done:'<circle cx="12" cy="12" r="9"/><path d="m8 12 3 3 5-6"/>',
 warn:'<path d="M10.3 4a2 2 0 0 1 3.4 0L22 18a2 2 0 0 1-1.7 3H3.7A2 2 0 0 1 2 18zM12 9v4m0 4v.1"/>',
 cancel:'<circle cx="12" cy="12" r="9"/><path d="m6 6 12 12"/>',
 search:'<circle cx="10.5" cy="10.5" r="7.5"/><path d="m16 16 5 5"/>',
 plus:'<path d="M12 5v14M5 12h14"/>',
 x:'<path d="m6 6 12 12M6 18 18 6"/>',
 more:'<path stroke-width="3.5" d="M5 12h.01M12 12h.01M19 12h.01"/>',
 info:'<circle cx="12" cy="12" r="9"/><path d="M12 16v-4m0-4v.1"/>',
 reset:'<path d="M3 4v6h6M3.6 10a9 9 0 1 1 1 7"/>',
 eye:'<path d="M2 12s3.3-7 10-7 10 7 10 7-3.3 7-10 7-10-7-10-7z"/><circle cx="12" cy="12" r="3"/>',
 note:'<path d="M20 14V5a2 2 0 0 0-2-2H6a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h7l7-7h-5a2 2 0 0 0-2 2v5M8 8h8m-8 4h5"/>',
 enter:'<path d="M14 3h4a2 2 0 0 1 2 2v14a2 2 0 0 1-2 2h-4M3 12h12m-5-5 5 5-5 5"/>',
 leave:'<path d="M10 3H6a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h4m-1-9h12m-5-5 5 5-5 5"/>',
 print:'<path d="M6 9V3h12v6M6 18H3v-7a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2v7h-3M6 15h12v6H6zm11-3h1"/>',
 edit:'<path d="m14 5 5 5M4 20l1-5L17 3a2 2 0 0 1 3 0l1 1q1 1 0 2L9 19z"/>',
 list:'<path d="M8 6h12M8 12h12M8 18h12M4 6h.1M4 12h.1M4 18h.1"/>'
};
const icon=(id,size=20)=>'<svg aria-hidden="true" width="'+size+'" height="'+size+'" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.85" stroke-linecap="round" stroke-linejoin="round">'+svg[id]+'</svg>';
svg.frequency='<path d="M4 19V9m5 10V5m5 14v-7m5 7V3"/>';
svg.timecheck='<circle cx="12" cy="12" r="9"/><path d="m7.8 12 3 3 5.4-6"/>';
svg.late='<circle cx="12" cy="12" r="9"/><path d="M12 7v6m0 3v.2"/>';
svg.arrived='<path d="M4 5l11 11M6 16h9V7M3 21h18"/>';
svg.departed='<path d="M5 16 17 4M7 4h10v10M3 21h18"/>';
svg.direct='<path d="M6 5h13v13m0-13L5 19"/>';
svg.roundClock='<circle cx="12" cy="12" r="9"/><path d="M12 7v5m0 4v.1"/>';
let undoEdit=null, optionsKey=null, editSnapshot=null, noticeTimer;
svg.up='<path d="M12 21V4m-6 6 6-6 6 6"/>';
svg.jump='<path d="M12 3v12m-6-5 6 6 6-6M4 21h16"/>';
const shortDate=new Intl.DateTimeFormat("es-CL",{timeZone:TZ,weekday:"short",day:"numeric",month:"short"});

function svgNode(name,size=18){
 const el=elem("span","glyph");
 el.innerHTML=icon(name,size);
 return el;
}
function aviso(texto,undo=false){
 clearTimeout(noticeTimer);
 setText($("mensaje"),texto);
 $("undo").hidden=!undo;
 $("snack").hidden=false;
 $("snack").classList.remove("top");
 const rect=$("snack").getBoundingClientRect();
 const encima=[...document.querySelectorAll(".current .marks:not([hidden])")].some(el=>{
  const r=el.getBoundingClientRect();
  return r.top<innerHeight&&r.bottom>rect.top-6&&r.right>rect.left&&r.left<rect.right;
 });
 $("snack").classList.toggle("top",encima);
 noticeTimer=setTimeout(()=>$("snack").hidden=true,undo?9000:5600);
}
function resetUndo(){
 undoEdit=null;
 $("recover").hidden=true;
 $("snack").hidden=true;
}
function registrar(r,changes,feedback=""){
 if(!r||!loaded)return;
 const diff=Object.entries(changes).filter(([k,v])=>r[k]!==v);
 if(!diff.length)return;
 const rowKey=key(r);
 const singleBus=diff.length===1&&diff[0][0]==="busNum";
 const before=Object.fromEntries(diff.map(([k])=>[k,r[k]]));
 if(singleBus&&undoEdit?.typing&&undoEdit.key===rowKey&&undoEdit.after.busNum===r.busNum){
  before.busNum=undoEdit.before.busNum;
 }
 undoEdit={key:rowKey,fecha,before,after:Object.fromEntries(diff),typing:singleBus&&!feedback};
 $("recover").hidden=false;
 queueEdit(r,undoEdit.after);
 if(feedback&&undoEdit)aviso(feedback+" · "+r.horaPlan+" a "+DEST[r.destino],true);
}
function deshacer(){
 const u=undoEdit;
 if(!u)return;
 const r=current(u.key);
 resetUndo();
 if(!r||u.fecha!==fecha||(r.canceladoGPS&&"cancelado" in u.after)||Object.entries(u.after).some(([k,v])=>r[k]!==v)){
  aviso("La ficha cambió. Revísala antes de corregirla.");
  return;
 }
 if(listaMovil())setHistorial(false);
 queueEdit(r,u.before);
 aviso("Cambio deshecho · "+r.horaPlan+" a "+DEST[r.destino]);
}
function normalizarHora(value){
 const text=value.trim();
 if(!text)return "";
 const partes=text.match(/^(\d{1,2})[:. ]?([0-5]\d)$/);
 if(!partes||Number(partes[1])>23)return null;
 return partes[1].padStart(2,"0")+":"+partes[2];
}
function makeField(r,name,caption){
 const k=key(r),machine=name==="busNum";
 const cell=elem("div","field campo campo-"+name),label=elem("label","",caption);
 const input=elem("input"),box=elem("div","box"),pv=elem("span","print-value");
 input.id="field-"+r.destino+"-"+r.slotIndex+"-"+name;
 input.name=name;input.type="text";input.inputMode="numeric";input.autocomplete="off";
 input.placeholder=machine?"N° bus":"--:--";
 input.maxLength=machine?30:5;
 label.htmlFor=input.id;
 input.addEventListener("focus",()=>input.select());
 input.addEventListener(machine?"input":"change",()=>{
  const fresh=current(k);
  if(!fresh)return;
  const value=machine?input.value:normalizarHora(input.value);
  if(value===null){
   input.value=fresh[name]||"";
   aviso("Hora inválida. Usa cuatro cifras, por ejemplo 2045 para las 20:45.");
   return;
  }
  input.value=value;
  registrar(fresh,{[name]:value},machine?"":caption+" actualizada");
 });
 input.addEventListener("keydown",e=>{
  if(e.key==="Enter"){e.preventDefault();input.blur()}
  if(e.key==="Escape"&&!machine){input.value=current(k)?.[name]||"";input.blur()}
 });
 input.addEventListener("blur",()=>{
  if(undoEdit?.key===k)undoEdit.typing=false;
  setTimeout(render,0);
 });
 box.append(input);
 cell.append(label,box,pv);
 return {cell,input,pv};
}
function quickMark(k,field){
 const r=current(k);
 if(!r||r.cancelado||r.eliminado||r[field])return;
 if(field==="horaReal"&&!r.horaLlegada&&!confirm("Falta la llegada del bus de las "+r.horaPlan+" a "+DEST[r.destino]+". ¿Ya salió? Puedes completar la llegada después."))return;
 const time=horaChile();
 registrar(r,{[field]:time},(field==="horaReal"?"Salió":"Llegó")+" a las "+time);
}
function createRow(r){
 const k=key(r);
 const row=elem("article","fila ride");
 row.dataset.key=k;row.dataset.destino=r.destino;
 const first=elem("div","rideTitle"),hour=elem("b","hora");
 const ver=button("","time abrir-viaje",()=>abrirViaje(k));
 ver.setAttribute("aria-haspopup","dialog");
 const caption=elem("span","ver-viaje","Ver viaje");
 caption.append(svgNode("right",13));ver.append(hour,caption);
 const route=elem("div","path"),destination=elem("strong","phoneDest","Hacia "+DEST[r.destino]);
 const path=elem("span","ruta-intermedia route"),extra=elem("small","extra-label");
 route.append(destination,path,extra);
 const progress=elem("div","progress"),signal=elem("span","status"),tag=elem("span","tag");
 const result=elem("span","result");
 progress.append(signal,result);
 const options=button("","options",()=>abrirOpciones(k));
 options.append(svgNode("more",21));
 options.setAttribute("aria-haspopup","dialog");
 first.append(ver,route,progress,options);

 const last=elem("div","previous");
 const paso=button("","previous-text paso-oficina",()=>abrirViaje(k)),step=elem("span"),machine=elem("span","diff");
 const description=elem("span");description.append(step,machine);paso.append(svgNode("route"),description);
 const copy=button("","use copy",()=>{
  const fresh=current(k),p=ultimoPaso(fresh?.pasos||[]);
  if(fresh?.oficial&&!fresh.cancelado&&!fresh.eliminado&&!fresh.busNum&&p?.busNum&&p.busNum===copy.dataset.bus){
   registrar(fresh,{busNum:p.busNum},"Máquina "+p.busNum);
  }
 });
 last.append(paso,copy);
 const fields={},group=elem("div","fields");
 for(const [name,label] of [["busNum","N° máquina"],["horaLlegada","Llegada"],["horaReal","Salida real"]]){
  fields[name]=makeField(r,name,label);group.append(fields[name].cell);
 }
 const marks=elem("div","marks");
 const arrival=button("Llegó ahora","mark primary",()=>quickMark(k,"horaLlegada"));
 const departure=button("Salió ahora","mark light",()=>quickMark(k,"horaReal"));
 arrival.prepend(svgNode("arrived",19));departure.prepend(svgNode("departed",19));
 marks.append(arrival,departure);
 const gps=elem("div","gps-line no-print"),line=elem("div","memo note-line");
 const under=elem("div","reason"),detail=elem("span","estado-detalle");
 const restore=button("Restaurar","link restore",()=>{
  const fresh=current(k);
  if(fresh&&(fresh.eliminado||!fresh.canceladoGPS))registrar(fresh,fresh.eliminado?{eliminado:false}:{cancelado:false,motivo:""},"Servicio restaurado");
 });
 const save=elem("span","saving-mark");
 under.append(detail,restore);
 row.append(first,last,group,marks,gps,under,line,save);
 return {row,hour,ver,extra,destination,path,signal,tag,result,last,paso,step,machine,copy,group,fields,marks,arrival,departure,gps,under,line,save,detail,options,restore};
}
function createSection(d){
 const s=elem("section","grupo lane");s.dataset.destino=d;
 const head=elem("div","lane-title grupo-head");
 const title=elem("h2");
 if(d==="todos"||d==="otros")title.textContent=d==="todos"?"Salidas por hora":"Otros registros";
 else{
  const nombre=elem("span");
  nombre.append(elem("span","hacia","Hacia "),DEST[d]);
  title.append(nombre);
 }
 title.prepend(svgNode(d==="todos"?"clock":"pin",19));
 const count=elem("span","grupo-count"),subtotal=elem("span"),prevCount=elem("span");
 const rows=elem("div","stack rows");
 rows.setAttribute("role","region");rows.setAttribute("aria-label",title.textContent);
 const empty=elem("p","empty");
 const sec={s,head,rows,subtotal,prevCount,empty,firstPending:null};
 const info=elem("div","lane-info");
 const earlier=button("","earlier",()=>{
  rows.scrollTop=0;
  rows.querySelector(".ride:not([hidden]) .time")?.focus({preventScroll:true});
 });
 earlier.append(svgNode("up",14),prevCount);
 earlier.setAttribute("aria-label","Ver los primeros horarios · "+title.textContent);
 count.append(subtotal,earlier);
 info.append(title,count);
 const jump=button("Ir al pendiente","ir-pendiente jump",()=>{
  const target=sec.firstPending;
  if(!target||target.hidden||!rows.contains(target))return;
  const behavior=matchMedia("(prefers-reduced-motion: reduce)").matches?"instant":"smooth";
  rows.scrollTo({top:target.offsetTop,behavior});
  target.querySelector(".time").focus({preventScroll:true});
 });
 jump.append(svgNode("jump",16));
 jump.setAttribute("aria-label","Ir al pendiente · "+title.textContent);
 sec.jump=jump;sec.earlier=earlier;
 head.append(info,jump);s.append(head,rows,empty);return sec;
}
// Una estimación o una salida informada por FlixBus nunca es una marcación del operador.
function avisoSinSalida(r,salida){
 if(salida?.tipo==="ACTUAL")return "Falta marcar salida";
 const ahora=minutes(horaChile());
 if(salida?.tipo==="ESTIMATED")return minutes(salida.hora)>=ahora?"Estimada "+salida.hora:"Sin marcar";
 return (ahora-minutes(r.horaPlan))+" min sin marcar";
}
function updateRow(n,r,first,isNext,g){
 const k=key(r),ref=r.horaPlan+" a "+DEST[r.destino];
 const queued=jobs.some(j=>key(j)===k);
 const st=estado(r),out=!!r.horaReal,blocked=r.cancelado||r.eliminado;
 let tone="future",label="Programado",symbol="clock",detail="";
 if(blocked){
  tone="canceled";label=r.eliminado?"Retirado":"Cancelado";symbol="cancel";detail=r.motivo||"";
  if(r.canceladoGPS&&!r.eliminado){
   label="Cancelado por FlixBus";
   if(out)detail=["Revisar salida registrada a las "+r.horaReal,detail].filter(Boolean).join(" · ");
  }
 }else if(out){
  const falta=[!String(r.busNum||"").trim()&&"máquina",!r.horaLlegada&&"llegada"].filter(Boolean);
  tone="sent";label="Despachado";symbol="done";
  if(falta.length)detail=(falta.length>1?"Faltan ":"Falta ")+falta.join(" y ");
 }else if(r.horaLlegada){
  tone="arrived";label="En terminal";symbol="bus";
  if(st==="atrasado")detail=avisoSinSalida(r,g?.salida);
 }else if(st==="atrasado"){
  tone="late";label=avisoSinSalida(r,g?.salida);symbol="late";
 }else if(isNext){tone="next";label="Próxima salida"}
 const delta=out?delay(r):null;
 n.result.hidden=blocked||delta===null;
 setText(n.result,delta===null?"":delta===0?"A la hora":(delta>0?"+":"")+delta+" min");
 n.row.className="fila ride "+tone+(first?" current":"");
 n.row.classList.toggle("gps-cancelada",!!r.canceladoGPS&&!r.eliminado);
 n.row.dataset.status=st;n.row.setAttribute("aria-label",ref);
 setText(n.hour,r.horaPlan);n.ver.setAttribute("aria-label","Ver viaje de las "+ref);
 n.destination.hidden=!n.row.closest('.lane[data-destino="todos"],.lane[data-destino="otros"]');
 pintarRuta(n.path,r);
 const extra=r.simultanea?"Simultánea "+r.simultanea:r.manual?"Fuera de programación":"";
 n.extra.hidden=!extra;setText(n.extra,extra);
 setText(n.tag,label);
 if(n.signal.dataset.symbol!==symbol){
  n.signal.dataset.symbol=symbol;n.signal.replaceChildren(svgNode(symbol,16),n.tag);
 }
 n.options.setAttribute("aria-label","Opciones del servicio de las "+ref);
 n.options.hidden=!!r.eliminado;
 const p=r.oficial?ultimoPaso(r.pasos||[]):null;
 n.last.hidden=!p||blocked||out;
 if(!n.last.hidden){
  const firma=JSON.stringify([p,!!r.busNum]);
  if(n.last.dataset.paso!==firma){
   n.last.dataset.paso=firma;
   const lugar=elem("b","",p.oficina==="Santiago · Terminal Sur"?"Santiago":p.oficina);
   lugar.title=p.oficina;
   if(p.real)n.step.replaceChildren("Salió de ",lugar," a las ",elem("b","",p.real));
   else n.step.replaceChildren(lugar,p.horaLlegada?" · Llegó "+p.horaLlegada:"");
   n.copy.hidden=!!r.busNum||!p.busNum||p.busNum.length>30;
   n.copy.dataset.bus=p.busNum||"";setText(n.copy,"Usar bus "+(p.busNum||""));
   const dif=elem("span",p.minutos>5?"alert":"",diferenciaPaso(p));
   n.machine.replaceChildren(n.copy.hidden&&p.busNum?"Máquina "+p.busNum+" · ":"",dif);
  }
  n.paso.setAttribute("aria-label",resumenPasos(r.pasos)+" · Ver marcaciones del viaje");
 }
 n.group.hidden=blocked&&!r.busNum&&!r.horaLlegada&&!out;
 n.marks.hidden=blocked||out;
 for(const [name,f] of Object.entries(n.fields)){
  const val=r[name]||"";
  if(document.activeElement!==f.input&&f.input.value!==val)f.input.value=val;
  f.input.disabled=blocked;
  f.input.setAttribute("aria-label",f.cell.firstChild.textContent+" de las "+ref);
  setText(f.pv,val||"—");
 }
 n.arrival.hidden=!!r.horaLlegada;
 n.departure.className="mark "+(r.horaLlegada?"primary":"light");
 n.arrival.setAttribute("aria-label","Llegó ahora · "+ref);n.departure.setAttribute("aria-label","Salió ahora · "+ref);
 n.under.hidden=!blocked&&!detail;n.detail.hidden=!detail;setText(n.detail,detail);
 n.restore.hidden=!blocked||!!r.canceladoGPS&&!r.eliminado;
 n.line.hidden=!r.observacion;setText(n.line,r.observacion?"Nota · "+r.observacion:"");
 n.save.hidden=!queued;setText(n.save,queued?"Sin guardar":"");
}

let ultimoFiltro="";
function render(){conexion();if(!loaded){$("gpsEstado").hidden=true;$("otrasFilas").hidden=true;for(const id of ["mTotal","mSalida","mPend","mAtraso","mCancel","mPct"])setText($(id),"—");setText($("fecha"),"Consultando fecha oficial de Chile…");setText($("reloj"),"");if(!sections.size)$("tablero").replaceChildren(elem("div","empty","Consultando el día operativo…"));return}setText($("fecha"),fechaFMT.format(official()));setText($("reloj"),horaChile());const actuales=currentRows();if(viajeAbierto&&$("dlgRecorrido").open)actualizarViaje(actuales.get(viajeAbierto));const all=ordenarServicios(actuales.values());const onlineGps=gpsHabilitado&&gpsVigente(),gi=gpsIndex(onlineGps?gpsSnapshot.rows:[]),li=gpsIndex(all);const missing=onlineGps?gpsSnapshot.rows.filter(x=>!li.has(gpsKey(x))).length:0;const label=$("gpsEstado");label.hidden=!gpsHabilitado&&!programacionOficial;const respaldo=all.some(r=>!r.manual);
 const espera=gpsPendiente&&official().getTime()<=gpsPendiente;
 const ultima=gpsSnapshot?.actualizado?horaChile(new Date(gpsSnapshot.actualizado)):"";
 if(espera&&programacionOficial)setText(label,"FlixBus · Confirmando cambios. Se mantiene el último horario válido.");
 else if(onlineGps)setText(label,(mobile.matches?"FlixBus":"FlixBus · "+$("oficinaNombre").textContent+" → Todos los destinos")+" · Consulta "+ultima+
  (missing?" · "+missing+" servicios sin coincidencia.":""));
 else if(programacionOficial)setText(label,"Último horario oficial del día"+(ultima?" · Consulta "+ultima:"")+" · Sin estimaciones recientes.");
 else if(espera)setText(label,"FlixBus · Primera lectura recibida. Esperando confirmación automática."+(respaldo?" Se muestra el respaldo.":""));
 else setText(label,respaldo?"Horarios de respaldo · Sin programación oficial confirmada para hoy.":"Sin programación oficial confirmada para hoy. Consulta el enlace GPS de la estación.");
 const {programados,extras,retirados}=separarPrograma(all);
 const out=programados.filter(r=>estado(r)==="despachado"),cancel=programados.filter(r=>r.cancelado);
 const late=programados.filter(r=>estado(r)==="atrasado"),pending=programados.length-out.length-cancel.length;

 const detalle=[];
 if(extras.length)detalle.push(extras.length+" fuera de programación ("+extras.filter(r=>!r.horaReal&&!r.cancelado).length+" por salir)");
 if(retirados.length)detalle.push(retirados.length+" retirados del tablero");
 $("otrasFilas").hidden=!detalle.length;
 setText($("otrasFilas"),"Registros fuera de los indicadores · "+detalle.join(" · "));
 setText($("mTotal"),programados.length);setText($("mSalida"),out.length);setText($("mCancel"),cancel.length);setText($("mAtraso"),late.length);setText($("mPend"),pending);setText($("mPct"),out.length?Math.round(out.filter(r=>delay(r)!==null&&delay(r)<=5).length/out.length*100)+"%":"—");
 const paneles=destinosPanel(),otros=all.some(r=>!paneles.includes(r.destino));
 if(!sections.size){$("tablero").replaceChildren();for(const d of [...paneles,"otros","todos"]){const s=createSection(d);sections.set(d,s);$("tablero").append(s.s)}}
 const lista=listaMovil(),porColumnas=columnasTelefono();
 const verCancelados=$("verCanceladosGPS");
 verCancelados.hidden=!lista||!!search||!!filter||anteriores||!cancel.some(r=>r.canceladoGPS);
 if(!verCancelados.hidden)setText(verCancelados,"Ver cancelados ("+cancel.length+")");
 mostrarSelector();
 $("mobileHistory").hidden=!lista;
 $("mostrarDia").hidden=printing||(!search&&!filter);
 if(lista){
  const scope=all.filter(r=>!r.eliminado),done=scope.filter(enHistorial).length;
  setText($("porCompletar"),"Por salir ("+(scope.length-done)+")");
  setText($("salidasAnteriores"),"Salidas anteriores ("+done+")");
  $("porCompletar").setAttribute("aria-pressed",String(!search&&!anteriores));
  $("salidasAnteriores").setAttribute("aria-pressed",String(!search&&anteriores));
 }
 const valid=new Set(all.map(key));for(const [k,n] of nodes){if(!valid.has(k)){n.row.remove();nodes.delete(k)}}
 const ahoraMin=minutes(horaChile()),mezclado=lista||(!printing&&!porColumnas&&compactLayout.matches);
 const esPC=!mobile.matches&&!printing&&!compactLayout.matches&&paneles.length>1;
 $("tablero").className=porColumnas?"phone-columns":lista?"chronological phone":mezclado?"chronological day":esPC?"columns":"single";
 if(porColumnas)$("tablero").style.setProperty("--destinos",String(paneles.length));
 $("tablero").classList.toggle("dia-completo",!mobile.matches&&!printing);
 $("filtro").options[0].textContent=lista?"Todos los estados":"Todo el día";
 $("mAtraso").parentElement.classList.toggle("alert",late.length>0);
 $("atrasosMovil").classList.toggle("alert",late.length>0);
 setText($("atrasosMovil"),late.length?late.length+" con atraso":"Sin atrasos");
 setText($("fechaCorta"),shortDate.format(official()));
 setText($("diaMovil"),$("fechaCorta").textContent);
 setText($("horaMovil"),horaChile());
 for(const [d,sec] of sections){
  sec.s.hidden=mezclado?d!=="todos":d==="todos"||(d==="otros"&&!otros);
 }
 for(const d of (mezclado?["todos"]:[...paneles,"otros"])){
  const sec=sections.get(d),rows=filasDelGrupo(all,d).slice();
  if(lista&&anteriores&&!search)rows.reverse();
  const next=rows.find(r=>coincideEstado(r,"proximas",ahoraMin));
  let visible=0,prev=null;
  sec.firstPending=null;
  sec.head.hidden=lista;
  for(const r of rows){
   const k=key(r);
   let n=nodes.get(k);
   if(!n){n=createRow(r);nodes.set(k,n)}
   const expected=prev?prev.nextElementSibling:sec.rows.firstElementChild;
   if(n.row!==expected)sec.rows.insertBefore(n.row,expected);
   prev=n.row;
   const matches=coincideEstado(r,filter,ahoraMin)&&(!search||buscarRegistro(r));
   // El filtro de historial solo se aplica al teléfono y tras la confirmación del servidor.
   n.row.hidden=!matches||!historialVisible(r);
   if(n.row.hidden||sec.s.hidden)continue;
   visible++;
   const first=!sec.firstPending&&pendienteRegistro(r);
   if(first)sec.firstPending=n.row;
   const g=r.oficial&&li.get(gpsKey(r))&&gi.get(gpsKey(r));
   updateRow(n,r,first,next===r,g);
   pintarGPS(n.gps,r,g);
  }
  const info=resumenDestino(rows);
  sec.earlier.hidden=porColumnas||!!filter||!!search||!info.despachados;
  setText(sec.subtotal,filter||search?visible+" de "+rows.length:porColumnas?info.sinSalida+" por salir":info.sinSalida+" por salir"+(info.cancelados?" · "+info.cancelados+" canc.":"")+(info.despachados?" · ":""));
  setText(sec.prevCount,info.despachados+(info.despachados===1?" despachado":" despachados"));
  sec.jump.hidden=lista||printing;
  sec.jump.disabled=!sec.firstPending;
  sec.rows.tabIndex=lista||printing?-1:0;
  sec.empty.hidden=visible>0;
  setText(sec.empty,porColumnas?(filter||search?"Sin resultados":"Sin salidas"):filter||search?"No hay servicios para este filtro.":mobile.matches&&anteriores?"Sin salidas anteriores.":mobile.matches?"Sin salidas pendientes.":"Sin registros de hoy.");
 }
 const filtroActual=JSON.stringify([fecha,filter,search,porColumnas]);
 if(ultimoFiltro!==filtroActual){
  ultimoFiltro=filtroActual;
  // Al entrar en columnas, acercar cada destino a su primer bus pendiente
  // sin moverlo otra vez al recibir una actualización o editar una ficha.
  for(const sec of sections.values()){
   if(sec.s.hidden)continue;
   sec.rows.scrollTop=porColumnas&&!search&&!filter&&sec.firstPending?sec.firstPending.offsetTop:0;
  }
 }
}
function normalizarBusqueda(value){
 return value.normalize("NFD").replace(/[\u0300-\u036f:\s]/g,"").toLowerCase();
}
function buscarRegistro(r){
 const q=normalizarBusqueda(search).replace(/borjas$/,"borja");
 const {tipo,terminal,detalle}=datosRuta(r);
 if(q==="directo"||q==="indirecto")return tipo===q;
 return [DEST[r.destino],r.horaPlan,r.busNum,tipo,terminal&&TERMINALES[terminal],detalle,...(r.via||[]),...(r.pasos||[]).map(p=>p.busNum)]
  .some(value=>normalizarBusqueda(value||"").includes(q));
}
function abrirOpciones(k){
 const r=current(k);
 if(!r)return;
 optionsKey=k;
 setText($("opcionesTitulo"),r.horaPlan+" a "+DEST[r.destino]);
 $("opEditar").hidden=!!r.cancelado;
 $("opCancelar").hidden=!!r.cancelado;
 $("dlgOpciones").showModal();
}
function abrirEdicion(k){
 const r=current(k);
 if(!r||r.cancelado||r.eliminado)return;
 editSnapshot={...r,fecha};
 setText($("editarTitulo"),r.horaPlan+" a "+DEST[r.destino]);
 const f=$("formEditar");
 for(const name of ["busNum","horaLlegada","horaReal"])f.elements[name].value=r[name]||"";
 $("dlgEditar").showModal();
}
function openNote(r,cancel){nota={k:key(r),cancel,fecha};setText($("notaSub"),DEST[r.destino].toUpperCase()+" · "+r.horaPlan);setText($("notaTitulo"),cancel?"Cancelar servicio":"Observaciones");$("motivoWrap").hidden=!cancel&&!r.cancelado;const f=$("formNota");f.elements.motivo.value=r.motivo||"";f.elements.observacion.value=r.observacion||"";setText($("notaGuardar"),cancel?"Confirmar cancelación":"Guardar nota");$("dlgNota").showModal()}
$("formNota").addEventListener("submit",e=>{e.preventDefault();const f=e.currentTarget,r=nota&&current(nota.k);if(r&&nota.fecha===fecha){const changes={observacion:f.elements.observacion.value.trim()};if(nota.cancel)changes.cancelado=true;if(nota.cancel||r.cancelado)changes.motivo=f.elements.motivo.value;registrar(r,changes,nota.cancel?"Servicio cancelado":"Nota actualizada")} $("dlgNota").close()});
$("dlgRecorrido").addEventListener("close",()=>{viajeAbierto=null;$("viajeMarcas").replaceChildren()});
$("extra").addEventListener("click",()=>{if(!loaded)return;$("formExtra").reset();$("dlgExtra").showModal()});
$("formExtra").addEventListener("submit",e=>{
 e.preventDefault();ensureDay();if(!loaded)return;
 const f=e.currentTarget;
 const destino=f.elements.destino.value;
 const slotIndex=Date.now()*1000+crypto.getRandomValues(new Uint32Array(1))[0]%1000;
 jobs.push({accion:"agregar",usuario:usuarioActual,fecha,destino,slotIndex,horaPlan:f.elements.horaPlan.value});
 $("dlgExtra").close();
 setHistorial(false);
 startPump();
});
function practice(step=0){
 const dlg=$("practica");
 const action=(cmd,txt,cls,id=0)=>'<button type="button" data-do="'+cmd+'" data-id="'+id+'" class="'+cls+'">'+txt+'</button>';
 function show(title,body,eyebrow,foot){
  dlg.innerHTML='<div class="dialogtitle"><div><div class="eyebrow">'+eyebrow+'</div><h2 id="practicaTitulo">'+title+'</h2></div><button class="close" aria-label="Cerrar">×</button></div><div class="content">'+body+'</div>'+foot;
  if(!dlg.open)dlg.showModal();
 }
 const instructions=[
  ['Anota la máquina','El bus trae la misma máquina que anotaron en Rancagua. Toca <b>Usar bus 368</b>. Si cambiara, escribirías el número en la casilla.'],
  ['Marca la llegada','El bus acaba de llegar. Toca <b>Llegó ahora</b> para anotar la hora.'],
  ['Marca la salida','El bus acaba de salir. Toca <b>Salió ahora</b> para completar el registro.'],
  ['¡Registro completo!','Quedaron anotados el número de máquina y las dos horas. En el tablero puedes tocar una hora para corregirla o usar <b>Deshacer</b>.']
 ];
 const [title,explain]=instructions[step];
 const s={bus:step>0?'368':'',arrival:step>1?'20:44':'',left:step>2?'20:47':''};
 const fieldDemo=(label,key)=>'<div class="field"><label>'+label+'</label><div class="box"><span>'+(s[key]||(key==='bus'?'N° bus':'--:--'))+'</span></div></div>';
 const next=txt=>action('practice',txt,'now strong teach-next',step+1);
 const sample='<div class="service practice '+(step===3?'sent':'next')+'"><div class="first"><strong>20:35</strong> Hacia Curicó</div><div class="last"><span>Rancagua · Máquina 368</span>'+(step?icon('done'):next('Usar bus 368'))+'</div><div class="fields">'+fieldDemo('N° máquina','bus')+fieldDemo('Llegada','arrival')+fieldDemo('Salida real','left')+'</div><div class="marks">'+(step===1?next('Llegó ahora'):step>1?'<span class="confirmed">'+icon('done',16)+' Llegó 20:44</span>':'<span class="muted">Llegó ahora</span>')+(step===2?next('Salió ahora'):step>2?'<span class="confirmed">'+icon('done',16)+' Salió 20:47</span>':'<span class="muted">Salió ahora</span>')+'</div></div>';
 show(title,'<p aria-live="polite">'+explain+'</p>'+sample+'<p class="safe">Es una práctica. El tablero queda intacto.</p>',step===3?'Práctica terminada':'Práctica · Paso '+(step+1)+' de 3','<div class="foot">'+action('close','Volver al tablero',step===3?'primary':'light')+(step===3?action('practice','Repetir','light'):'')+'</div>');
 dlg.querySelector('.teach-next,.primary')?.focus({preventScroll:true});
}

// Controles locales. El ejercicio no recibe referencias a turnos ni llama a la API.
document.querySelectorAll("[data-icon]").forEach(el=>el.innerHTML=icon(el.dataset.icon));
$("aprender").addEventListener("click",()=>practice(0));
$("practica").addEventListener("click",event=>{
 const b=event.target.closest("button");
 if(b?.dataset.do==="practice")practice(Number(b.dataset.id));
 else if(b)$("practica").close();
});
$("size").addEventListener("click",()=>{
 const large=document.body.classList.toggle("large");
 $("size").setAttribute("aria-pressed",String(large));
 setText($("size").querySelector(".size-caption"),large?"Reducir letra":"Agrandar letra");
});
compactLayout.addEventListener("change",render);
formatoTelefono.addEventListener("change",render);
$("vistaLista").addEventListener("click",()=>elegirVista(false));
$("vistaColumnas").addEventListener("click",()=>elegirVista(true));
$("fold").addEventListener("click",()=>{
 $("fold").setAttribute("aria-expanded",String($("fold").getAttribute("aria-expanded")!=="true"));
});
$("cuenta").addEventListener("click",()=>{
 document.querySelector('[data-target="horarios"]').hidden=rol!=="admin";
 document.querySelector('[data-target="verLlegadas"]').hidden=$("verLlegadas").hidden;
 $("dlgCuenta").showModal();
});
document.querySelectorAll("[data-target]").forEach(b=>b.addEventListener("click",()=>{
 $("dlgCuenta").close();$(b.dataset.target).click();
}));
$("verLlegadas").addEventListener("click",()=>$("dlgLlegadas").showModal());
$("cerrarAviso").addEventListener("click",()=>$("snack").hidden=true);
$("undo").addEventListener("click",deshacer);
$("recover").addEventListener("click",deshacer);
$("puntualidad").addEventListener("click",()=>aviso("Porcentaje de buses despachados a la hora o con hasta cinco minutos de atraso."));
document.querySelectorAll("[data-filter]").forEach(b=>b.addEventListener("click",()=>{
 $("buscar").value=search="";
 $("filtro").value=b.dataset.filter;
 $("filtro").dispatchEvent(new Event("change"));
}));
$("dlgOpciones").addEventListener("click",event=>{
 const target=event.target.closest("button");
 if(!target?.id)return;
 const r=current(optionsKey);
 $("dlgOpciones").close();
 if(!r||r.eliminado)return;
 switch(target.id){
  case "opChat":{
   const referencia=[r.horaPlan+" de "+$("oficinaNombre").textContent+" a "+DEST[r.destino],r.busNum?"Máquina "+r.busNum:""].filter(Boolean).join(" · ");
   document.dispatchEvent(new CustomEvent("avisobus",{detail:referencia}));break;
  }
  case "opViaje":abrirViaje(key(r));break;
  case "opEditar":abrirEdicion(key(r));break;
  case "opNota":openNote(r,false);break;
  case "opCancelar":openNote(r,true);break;
  case "opQuitar":
   if(confirm("¿Retirar de hoy el servicio de las "+r.horaPlan+" a "+DEST[r.destino]+"? Puedes recuperarlo en Retirados."))registrar(r,{eliminado:true},"Servicio retirado");
   break;
 }
});
$("formEditar").addEventListener("submit",e=>{
 e.preventDefault();
 const before=editSnapshot;
 const r=before&&current(key(before));
 if(!r||before.fecha!==fecha||r.eliminado||r.cancelado){
  $("dlgEditar").close();aviso("Este servicio cambió. Revisa la ficha.");return;
 }
 const changes={};
 for(const [name,value] of new FormData(e.currentTarget)){
  if((before[name]||"")===value)continue;
  if(r[name]!==before[name]){
   alert("Otra persona modificó esta ficha. Ábrela de nuevo para revisar los cambios.");return;
  }
  changes[name]=value;
 }
 $("dlgEditar").close();registrar(r,changes,"Registro actualizado");
});
$("porCompletar").addEventListener("click",()=>setHistorial(false));
$("salidasAnteriores").addEventListener("click",()=>setHistorial(true));
mobile.addEventListener("change",()=>setHistorial(false));
for(const id of ["verTodos","mostrarDia"])$(id).addEventListener("click",()=>setHistorial(false));
window.addEventListener("beforeprint",()=>{printing=true;if(loaded)render()});window.addEventListener("afterprint",()=>{printing=false;if(loaded)render()});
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
});$("descartar").addEventListener("click",()=>{if(!sending&&confirm("¿Descartar todos los cambios que todavía no se han guardado?")){jobs=[];resetUndo();conflicto=false;paused=false;failed="";render();refresh()}});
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
$("horarios").addEventListener("click",()=>{if(rol!=="admin")return;$("grupoHorario").value=grupo;$("destinoHorario").value=destinosPanel()[0];resetSchedule();scheduleMessage("");$("dlgHorarios").showModal();loadSchedules()});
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
document.addEventListener("visibilitychange",()=>{clearTimeout(refreshTimer);if(document.hidden)stopRealtime();if(!document.hidden){ensureDay();refresh().then(schedulePoll);if(jobs.length&&!failed){paused=false;startPump()}}});window.addEventListener("online",()=>{wsRetry=0;clearTimeout(wsTimer);wsTimer=null;if(conflicto){refresh();return}paused=false;failed="";startPump();refresh()});window.addEventListener("offline",()=>{stopRealtime();online=false;conexion()});window.addEventListener("beforeunload",e=>{if(jobs.length&&!logout){e.preventDefault();e.returnValue=""}});setInterval(()=>{ensureDay();if(loaded)render()},15000);refresh().then(schedulePoll);
