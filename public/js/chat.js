"use strict";
// Chat común. No pasa por la cola de edición de horarios ni escribe en sus fichas.
(()=>{
 const dlg=$("dlgChat"), historial=$("chatHistorial"), lista=$("chatLista"), medio=$("dlgMedio");
 const texto=$("chatTexto"), archivo=$("chatArchivo"), enviar=$("chatEnviar"), estado=$("chatEstado");
 const fechaMsg=new Intl.DateTimeFormat("es-CL",{timeZone:TZ,day:"numeric",month:"short",hour:"2-digit",minute:"2-digit",hourCycle:"h23"});
 const tipos={"image/jpeg":"jpg","image/png":"png","image/gif":"gif","image/webp":"webp","video/mp4":"mp4","video/quicktime":"mov","video/webm":"webm"};
 const tamanio=n=>n<1000000?Math.ceil(n/1000)+" kB":(n/1000000).toFixed(1).replace(".",",")+" MB";
 let adjunto=null,clave="",ocupado=false,leyendo=false,pendiente=false,ultimo=0,primero=0;
 let sesionVista=0,intervalo,mediaURL="",cargaMedia,forzarFinal=false;
 let socket=null,reconectar,intentos=0,latido,renovar,pong=0;
 // Por pestaña y día UTC. Solo se guardan contadores, nunca mensajes ni identidad.
 // Este presupuesto es propio del chat. El tablero y el GPS no pasan por aquí.
 const topes={conexiones:150,lecturas:400};
 const llave="control.chat.consumo.v1";
 let uso;
 try{uso=JSON.parse(sessionStorage.getItem(llave))}catch{}
 function disponible(tipo){
  const dia=Math.floor(Date.now()/86400000);
  if(uso?.dia!==dia)uso={dia,conexiones:0,lecturas:0};
  return (Number(uso[tipo])||0)<topes[tipo];
 }
 function gastar(tipo){
  if(!disponible(tipo))return false;
  uso[tipo]=(Number(uso[tipo])||0)+1;
  try{sessionStorage.setItem(llave,JSON.stringify(uso))}catch{}
  return true;
 }
 const ahorro="Avisos automáticos en pausa. Pulsa Actualizar para ver mensajes nuevos.";
 function retirarVencidos(ahora){
  for(const fila of lista.querySelectorAll("[data-momento]")){
   if(Number(fila.dataset.momento)<=ahora-86400000)fila.remove();
  }
  $("chatVacio").hidden=!!lista.childElementCount;
 }
 async function pedir(query="",body){
  const ctrl=new AbortController(),timeout=setTimeout(()=>ctrl.abort(),body||query.includes("archivo=")?90000:16000);
  try{
   const r=await fetch(officeURL("/api/chat"+query),{
    cache:"no-store",signal:ctrl.signal,headers:{"X-Chat-Usuario":usuarioActual},
    ...(body?{method:"POST",body}:{})
   });
   if(r.status===401)throw Error("Sesión vencida. Guarda tus cambios y vuelve a iniciar sesión.");
   if(!r.ok){
    const info=await r.json().catch(()=>({}));
    throw Error(info.error||"El chat no está disponible. Intenta nuevamente.");
   }
   if(query.includes("archivo=")){
    const blob=await r.blob();
    if(!Object.hasOwn(tipos,blob.type))throw Error("No se pudo abrir el adjunto.");
    return blob;
   }
   return await r.json();
  }catch(e){
   if(e.name==="AbortError"||e instanceof TypeError)throw Error("No se pudo confirmar la conexión. Vuelve a intentarlo.");
   throw e;
  }finally{clearTimeout(timeout)}
 }
 function verMedio(m){
  const visor=$("chatMedia"),link=$("chatDescarga"),esVideo=m.tipo.startsWith("video/");
  const token=cargaMedia={};
  setText($("chatMedioTitulo"),(esVideo?"Video":"Foto")+" · "+m.oficina);
  visor.replaceChildren(elem("p","","Abriendo…"));link.hidden=true;
  medio.showModal();
  pedir("?archivo="+m.id).then(blob=>{
   if(cargaMedia!==token||!medio.open)return;
   mediaURL=URL.createObjectURL(blob);
   const nodo=elem(esVideo?"video":"img");
   if(esVideo){nodo.controls=true;nodo.playsInline=true}
   else nodo.alt="Foto compartida por "+m.usuario;
   nodo.onerror=()=>{if(cargaMedia===token)visor.replaceChildren(elem("p","","Este dispositivo no puede mostrar el archivo. Puedes guardarlo para abrirlo."))};
   nodo.src=mediaURL;
   link.href=mediaURL;link.download="aviso-"+m.id+"."+tipos[blob.type];link.hidden=false;
   visor.replaceChildren(nodo);
  }).catch(e=>{if(cargaMedia===token)visor.replaceChildren(elem("p","",e.message))});
 }
 medio.addEventListener("close",()=>{
  cargaMedia=null;$("chatMedia").replaceChildren();$("chatDescarga").removeAttribute("href");
  if(mediaURL)URL.revokeObjectURL(mediaURL);mediaURL="";
 });
 function burbuja(m){
  const mio=m.usuario===usuarioActual;
  const fila=elem("article","chat-msg"+(mio?" propio":""));
  fila.dataset.momento=m.momento;
  const cab=elem("div","chat-autor"),hora=elem("time","",fechaMsg.format(new Date(m.momento)));
  hora.dateTime=new Date(m.momento).toISOString();
  cab.append(elem("b","",m.oficina+" · "+(mio?"Tú":m.usuario)),hora);
  fila.append(cab);
  if(m.texto)fila.append(elem("p","",m.texto));
  if(m.tipo){
   const label=m.tipo.startsWith("video/")?"Ver video":"Ver foto";
   fila.append(button(label+" · "+tamanio(m.bytes),"chat-ver",()=>verMedio(m)));
  }
  return fila;
 }
 function bajar(){
  historial.scrollTop=historial.scrollHeight;
  $("chatUltimo").hidden=true;
 }
 function avisoChat(msg){
  $("chatAviso").hidden=!msg;setText($("chatAviso").firstElementChild,msg);
 }
 // Una confirmación y los avisos del mismo envío suelen llegar juntos.
 // El primer aviso fija el plazo, aunque sigan llegando mensajes.
 let refresco=null,confirmacion=false,pendienteManual=false;
 function solicitarLectura(porEnvio=false){
  if(!dlg.open||document.hidden)return;
  confirmacion||=porEnvio;
  if(refresco!==null)return;
  refresco=setTimeout(()=>leer(),300);
 }
 function cancelarLectura(){
  clearTimeout(refresco);refresco=null;confirmacion=false;
 }
 async function leer(anteriores=false,manual=false){
  if(!anteriores){
   manual||=confirmacion;
   cancelarLectura();
  }
  if(!dlg.open||document.hidden)return;
  if(leyendo){pendiente=true;pendienteManual||=manual;return}
  if(!manual&&!gastar("lecturas")){
   avisoChat(ahorro);
   return;
  }
  const vista=sesionVista;
  leyendo=true;$("chatAnteriores").disabled=true;
  try{
   const inicial=!ultimo;
   const datos=await pedir(anteriores?"?antes="+primero:ultimo?"?desde="+ultimo:"");
   if(vista!==sesionVista)return;
   lista.querySelector(".chat-cargando")?.remove();
   retirarVencidos(datos.ahora);
   const seguir=forzarFinal||inicial||historial.scrollHeight-historial.scrollTop-historial.clientHeight<60;
   const altura=historial.scrollHeight;
   const filas=datos.mensajes.map(burbuja);
   if(anteriores||inicial)$("chatAnteriores").hidden=!datos.mas;
   if(filas.length){
    if(anteriores||inicial)primero=datos.mensajes[0].id;
    if(anteriores)lista.prepend(...filas);
    else{
     ultimo=datos.mensajes.at(-1).id;lista.append(...filas);
     if(!inicial&&datos.mas)pendiente=true;
    }
   }
   avisoChat(disponible("lecturas")?"":ahorro);
   $("chatVacio").hidden=!!lista.childElementCount;$("chatNuevo").hidden=true;
   if(anteriores)historial.scrollTop+=historial.scrollHeight-altura;
   else if(seguir){bajar();forzarFinal=false}
   else if(filas.length)$("chatUltimo").hidden=false;
  }catch(e){if(vista===sesionVista){lista.querySelector(".chat-cargando")?.remove();avisoChat(e.message)}}
  finally{
   if(vista===sesionVista){
    leyendo=false;$("chatAnteriores").disabled=false;
    if(pendiente){
     const solicitada=pendienteManual;
     pendiente=false;pendienteManual=false;
     void leer(false,solicitada);
    }
   }
  }
 }
 // El teclado del teléfono puede reducir solo la parte visible de la pantalla.
 function ajustarVentana(){
  const v=window.visualViewport;
  if(!dlg.open||!v||v.scale!==1)return;
  dlg.style.setProperty("--chat-alto",Math.round(v.height)+"px");
  dlg.style.setProperty("--chat-top",Math.round(v.offsetTop)+"px");
  dlg.classList.toggle("teclado",v.height<520);
 }
 window.visualViewport?.addEventListener("resize",ajustarVentana);
 window.visualViewport?.addEventListener("scroll",ajustarVentana);
 function abrir(referencia=""){
  if(!usuarioActual||dlg.open)return;
  if(referencia&&!ocupado){
   if(!texto.value.trim()||confirm("¿Añadir este viaje al inicio del mensaje que estás preparando?")){
    const prefijo=referencia+"\n";
    if(!texto.value.startsWith(prefijo)&&prefijo.length+texto.value.length<=texto.maxLength){
     texto.value=prefijo+texto.value;clave="";
    }
   }
  }
  dlg.showModal();ajustarVentana();forzarFinal=true;
  lista.replaceChildren(elem("p","chat-cargando","Cargando mensajes…"));
  $("chatAnteriores").hidden=$("chatVacio").hidden=$("chatUltimo").hidden=true;
  avisoChat("");void leer(false,true);conectar();
  // Una conexión sana entrega avisos y vuelve a conciliar al renovarse.
  // Si se corta, solo consultar con el chat abierto y la pestaña visible.
  intervalo=setInterval(()=>{
   if(document.hidden||!dlg.open)return;
   retirarVencidos(official().getTime());
   if(navigator.onLine&&socket?.readyState!==WebSocket.OPEN)void leer();
  },120000);
 }
 dlg.addEventListener("close",()=>{
  sesionVista++;clearInterval(intervalo);cancelarLectura();pendienteManual=false;
  primero=ultimo=0;leyendo=pendiente=false;
  lista.replaceChildren();
 });
 $("abrirChat").addEventListener("click",()=>abrir());
 document.addEventListener("avisobus",e=>abrir(e.detail));
 $("chatAnteriores").addEventListener("click",()=>leer(true,true));
 $("chatActualizar").addEventListener("click",()=>leer(false,true));
 $("chatUltimo").addEventListener("click",bajar);
 historial.addEventListener("scroll",()=>{
  if(historial.scrollHeight-historial.clientHeight-historial.scrollTop<25)$("chatUltimo").hidden=true;
 });
 function bloquear(valor){
  ocupado=valor;
  for(const campo of [texto,enviar,archivo,$("chatAdjuntar"),$("chatQuitar")])campo.disabled=valor;
 }
 function elegir(f){
  clave="";adjunto=f;$("chatAdjunto").hidden=!f;
  setText($("chatAdjunto").firstElementChild,f?(f.type.startsWith("video/")?"Video":"Foto")+" · "+f.name+" · "+tamanio(f.size):"");
  estado.textContent="";
 }
 // Reducir fotos grandes en el dispositivo, sin subir la imagen original para convertirla.
 async function prepararFoto(f){
  if(!f.type.startsWith("image/")||f.type==="image/gif"||(!/hei[cf]/.test(f.type)&&f.size<1200000))return f;
  let img;
  try{
   img=await createImageBitmap(f);
   const escala=Math.min(1,2000/Math.max(img.width,img.height)),lienzo=document.createElement("canvas");
   lienzo.width=Math.max(1,Math.round(img.width*escala));lienzo.height=Math.max(1,Math.round(img.height*escala));
   const ctx=lienzo.getContext("2d");
   ctx.fillStyle="#fff";ctx.fillRect(0,0,lienzo.width,lienzo.height);ctx.drawImage(img,0,0,lienzo.width,lienzo.height);
   const foto=await new Promise(resolve=>lienzo.toBlob(resolve,"image/jpeg",.87));
   return foto&&(foto.size<f.size||/hei[cf]/.test(f.type))?new File([foto],"foto.jpg",{type:"image/jpeg"}):f;
  }catch{return f}finally{img?.close()}
 }
 $("chatAdjuntar").addEventListener("click",()=>archivo.click());
 $("chatQuitar").addEventListener("click",()=>elegir(null));
 texto.addEventListener("input",()=>{clave="";estado.textContent=""});
 archivo.addEventListener("change",async()=>{
  const f=archivo.files[0];archivo.value="";if(!f||ocupado)return;
  elegir(null);bloquear(true);estado.textContent="Preparando adjunto…";
  try{
   const listo=await prepararFoto(f);
   if(!listo.size||listo.size>15000000){estado.textContent="El archivo debe pesar hasta 15 MB. Elige otro o recorta el video.";return}
   elegir(listo);
  }finally{bloquear(false)}
 });
 $("chatForm").addEventListener("submit",async e=>{
  e.preventDefault();if(ocupado)return;
  if(!texto.value.trim()&&!adjunto){estado.textContent="Escribe un mensaje o elige una foto o video.";texto.focus();return}
  const body=new FormData();
  clave=clave||crypto.randomUUID();
  body.set("clave",clave);body.set("texto",texto.value.trim());
  if(adjunto)body.set("archivo",adjunto,"adjunto");
  bloquear(true);estado.textContent=adjunto?"Subiendo adjunto…":"Enviando…";
  try{
   const enviado=await pedir("",body);
   texto.value="";elegir(null);forzarFinal=true;
   if(dlg.open){
    if(ultimo<enviado.id)solicitarLectura(true);
    else bajar();
   }
  }catch(error){estado.textContent=error.message+" Tu borrador sigue aquí."}
  finally{bloquear(false)}
 });
 window.addEventListener("beforeunload",e=>{if(ocupado&&!logout){e.preventDefault();e.returnValue=""}});
 // El canal únicamente avisa de que hay novedades. Con el chat cerrado no se descargan mensajes.
 function detener(){
  clearTimeout(reconectar);clearTimeout(renovar);clearInterval(latido);
  const viejo=socket;socket=null;viejo?.close();
 }
 function reintentar(){
  clearTimeout(reconectar);
  if(document.hidden||logout)return;
  reconectar=setTimeout(conectar,Math.min(300000,5000*2**Math.min(intentos++,6))+Math.random()*2000);
 }
 function conectar(){
  if(!usuarioActual||socket||document.hidden||logout||!navigator.onLine)return;
  clearTimeout(reconectar);
  if(!gastar("conexiones")){
   // Un fallo de red persistente no crea un bucle de reconexiones sin límite.
   reconectar=setTimeout(conectar,86400000-(Date.now()%86400000)+1000+Math.random()*5000);
   return;
  }
  const url=new URL(officeURL("/api/chat"),location.origin);
  url.protocol=location.protocol==="https:"?"wss:":"ws:";
  let canal;
  try{canal=new WebSocket(url);socket=canal}catch{reintentar();return}
  canal.onopen=()=>{
   if(socket!==canal)return;
   pong=Date.now();
   solicitarLectura();
   latido=setInterval(()=>{
    if(Date.now()-pong>130000)canal.close();
    else if(canal.readyState===1)canal.send("ping");
   },60000);
   renovar=setTimeout(()=>{detener();conectar()},14*60000);
  };
  canal.onmessage=e=>{
   if(socket!==canal)return;
   if(e.data==="pong"){pong=Date.now();intentos=0;return}
   if(e.data!=="cambio")return;
   if(!dlg.open){$("chatNuevo").hidden=false;return}
   solicitarLectura();
  };
  canal.onclose=e=>{if(socket===canal){detener();if(e.code!==4001)reintentar()}};
  canal.onerror=()=>canal.close();
 }
 document.addEventListener("oficinalista",conectar);
 document.addEventListener("visibilitychange",()=>{
  if(document.hidden)detener();else{conectar();solicitarLectura()}
 });
 window.addEventListener("offline",detener);
 window.addEventListener("online",()=>{conectar();solicitarLectura()});
 window.addEventListener("pagehide",detener);
 window.addEventListener("pageshow",conectar);
 conectar();
})();
