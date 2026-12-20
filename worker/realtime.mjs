// Binding interno de Pages; no se envían registros ni datos de buses.
export class OfficeHub {
 constructor(state){this.state=state;state.setWebSocketAutoResponse(new WebSocketRequestResponsePair("ping","pong"))}
 async fetch(request){
  const path=new URL(request.url).pathname;
  if(path==="/conectar"&&request.headers.get("Upgrade")?.toLowerCase()==="websocket"){
   const sid=request.headers.get("X-Sid"),user=request.headers.get("X-User");
   const expires=Math.min(Date.now()+15*60000,Number(request.headers.get("X-Exp"))*1000);
   if(!sid||!user||!Number.isFinite(expires)||expires<=Date.now())return new Response(null,{status:401});
   const pair=new WebSocketPair(),client=pair[0],server=pair[1];
   this.state.acceptWebSocket(server,["sid:"+sid,"user:"+user]);server.serializeAttachment({expires});
   return new Response(null,{status:101,webSocket:client});
  }
  if(path==="/cerrar"&&request.method==="POST"){
   const tag=request.headers.get("X-Tag");
   if(!tag)return new Response(null,{status:400});
   for(const ws of this.state.getWebSockets(tag)){
    try{ws.close(4001,"Renovar sesión")}catch{}
   }
   return new Response(null,{status:204});
  }
  if(path==="/notificar"&&request.method==="POST"){
   for(const ws of this.state.getWebSockets()){
    try{if((ws.deserializeAttachment()?.expires||0)<=Date.now())ws.close(1000,"Renovar");else ws.send("cambio")}catch{}
   }
   return new Response(null,{status:204});
  }
  return new Response("Not found",{status:404});
 }
 webSocketMessage(ws){try{ws.close(1008,"Mensaje no permitido")}catch{}}
 webSocketClose(ws,code){try{if(code===1006)ws.close();else ws.close(code)}catch{}}
 webSocketError(ws){try{ws.close(1011,"Error")}catch{}}
}
export default {fetch(){return new Response("Not found",{status:404})}};
