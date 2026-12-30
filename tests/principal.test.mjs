import {test,before,after} from "node:test";
import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
import {Miniflare,convertV4MiniflareOptions} from "miniflare";
import {buildSync} from "esbuild";
import {setTimeout as delay} from "node:timers/promises";
import {ESTACIONES} from "../shared/programa.mjs";

const nombres={sanfernando:"GPS_SANFERNANDO",santiago:"GPS_SANTIAGO",curico:"GPS_CURICO",rancagua:"GPS_RANCAGUA",santacruz:"GPS_SANTACRUZ"};
const origen="https://piloto.test";
const password="Solo-para-tests";
const dbs={};
let mf,admin,operador;
async function sql(db,file){
 const statements=[];
 let sql="";
 for(const line of readFileSync(file,"utf8").split("\n")){
  if(!line.trim()||line.trim().startsWith("--"))continue;
  sql+=line+"\n";
  if(!/;\s*$/.test(sql)||(/^CREATE TRIGGER/.test(sql)&&! /END;\s*$/.test(sql)))continue;
  statements.push(db.prepare(sql));sql="";
 }
 assert.equal(sql,"");
 await db.batch(statements);
}
async function api(path,cookie="",body,status=200,extra={}){
 const resp=await mf.dispatchFetch(origen+"/api/"+path,{
  headers:{Origin:origen,Cookie:cookie,"Content-Type":"application/json",...extra},
  ...(body?{method:"POST",body:JSON.stringify(body)}:{})
 });
 const text=await resp.text();
 assert.equal(resp.status,status,path+" "+text.slice(0,300));
 return {...JSON.parse(text),cookie:resp.headers.get("set-cookie")?.split(";")[0]};
}
const login=async usuario=>(await api("auth","",{accion:"login",usuario,password})).cookie;
const runtime={modules:true,compatibilityDate:"2026-04-07",outboundService:()=>new Response("",{status:503})};
before(async()=>{
 const realtime={className:"OfficeHub",scriptName:"realtime",useSQLite:true};
 mf=new Miniflare(convertV4MiniflareOptions({workers:[
  {...runtime,name:"pages",kvNamespaces:["GPS_CACHE"],scriptPath:".wrangler/piloto/index.js",d1Databases:["DB",...Object.values(nombres)],
   serviceBindings:{ASSETS:req=>{
    const path=new URL(req.url).pathname;
    if(path==="/favicon.ico")return new Response(readFileSync("public/favicon.ico"),{headers:{"content-type":"image/x-icon"}});
    const file={"/":"/index.html","/login":"/login.html","/js/tablero.js":path,"/js/chat.js":path,"/css/tablero.css":path,"/css/inter.woff":path,"/css/horas.woff":path}[path];
    if(!file)return new Response("",{status:404});
    const type=file.endsWith(".woff")?"font/woff":file.endsWith(".html")?"text/html":file.endsWith(".js")?"text/javascript":"text/css";
    return new Response(readFileSync("public"+file),{headers:{"content-type":type+"; charset=utf-8"}});
   }},
   durableObjects:{REALTIME:realtime},bindings:{SESSION_SECRET:crypto.randomUUID(),SETUP_TOKEN:"test-only"}},
  {...runtime,name:"realtime",scriptPath:"worker/realtime.mjs",durableObjects:{REALTIME:{className:"OfficeHub",useSQLite:true}}}
 ]}));
 for(const [office,binding] of Object.entries(nombres)){
  const db=dbs[office]=await mf.getD1Database(binding,"pages");
  await db.batch([
   db.prepare("CREATE TABLE piloto(id INTEGER PRIMARY KEY, oficina TEXT, estacion TEXT, validado INTEGER DEFAULT 0,lote TEXT)"),
   db.prepare("INSERT INTO piloto(id,oficina,estacion) VALUES(1,?,?)").bind(office,ESTACIONES[office].id),
   db.prepare("CREATE TABLE sync_estado(id INTEGER PRIMARY KEY,revision INTEGER DEFAULT 0,limpieza TEXT DEFAULT '')"),
   db.prepare("INSERT INTO sync_estado(id) VALUES(1)"),
   db.prepare("CREATE TABLE programacion_oficial(id INTEGER PRIMARY KEY,fecha TEXT,datos TEXT)"),
   db.prepare("CREATE TRIGGER sync_gps AFTER INSERT ON programacion_oficial BEGIN UPDATE sync_estado SET revision=revision+1; END"),
   db.prepare("CREATE TABLE turnos(id INTEGER PRIMARY KEY)")
  ]);
 }
 // Base v2 con administrador y registros anteriores a la actualización.
 const db=dbs.central=await mf.getD1Database("DB","pages");
 const {readdirSync}=await import("node:fs");
 for(const file of readdirSync("migrations").sort())if(/^000[1-8]_/.test(file))await sql(db,"migrations/"+file);
 const {pbkdf2Sync,randomBytes}=await import("node:crypto");
 const salt=randomBytes(16);
 const hash="pbkdf2$25000$"+salt.toString("base64url")+"$"+pbkdf2Sync(password,salt,25000,32,"sha256").toString("base64url");
 await db.prepare("INSERT INTO usuarios(usuario,password_hash,rol,creado_en) VALUES('admin',?,'admin','anterior')").bind(hash).run();
 const fecha=new Intl.DateTimeFormat("es-CL",{timeZone:"America/Santiago",day:"2-digit",month:"2-digit",year:"numeric"}).format(new Date()).replaceAll("/","-");
 const domingo=new Intl.DateTimeFormat("es-CL",{timeZone:"America/Santiago",weekday:"long"}).format(new Date())==="domingo";
 await db.prepare("INSERT INTO turnos(fecha,destino,slot_index,hora_plan,updated_at,bus_num,observacion) SELECT ?,destino,slot_index,hora_plan,'antes','77','previa' FROM horarios WHERE grupo=? AND destino='stgo' ORDER BY hora_plan LIMIT 1").bind(fecha,domingo?"domingo":"semana").run();
 const arranque=await Promise.all([api("auth"),api("auth")]);
 assert.ok(arranque.every(x=>x.configurado));
 admin=await login("admin");
 assert.equal(await db.prepare("SELECT password_hash FROM usuarios WHERE usuario='admin'").first("password_hash"),hash);
 await api("auth",admin,{accion:"crear-usuario",usuario:"operador",oficina:"curico",password});
 operador=await login("operador");
});
after(async()=>{await mf?.dispose()});

test("Chat entre oficinas · autenticar, reintentar, adjuntar y caducar sin tocar registros",async()=>{
 const ruta=origen+"/api/chat";
 const request=async(sufijo,cookie,user,body)=>{
  const headers={Origin:origen,Cookie:cookie,"X-Chat-Usuario":user};
  if(!body)return mf.dispatchFetch(ruta+sufijo,{headers});
  const form=new Response(body);
  headers["Content-Type"]=form.headers.get("Content-Type");
  return mf.dispatchFetch(ruta+sufijo,{headers,method:"POST",body:await form.arrayBuffer()});
 };
 const revision=()=>dbs.central.prepare("SELECT revision FROM sync_estado WHERE id=1").first("revision");
 const antes=await revision();
 const contenido=new FormData();
 contenido.set("texto","Aviso local de prueba");
 contenido.set("clave",crypto.randomUUID());
 const imagen=Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+iXFkAAAAASUVORK5CYII=","base64");
 contenido.set("archivo",new File([imagen],"foto.png",{type:"image/png"}));
 assert.equal((await request("","","operador")).status,401);
 assert.equal((await request("?oficina=rancagua",operador,"operador",contenido)).status,403);
 assert.equal((await request("",operador,"admin",contenido)).status,403);
 const r=await request("?oficina=curico",operador,"operador",contenido);
 const res=await r.json();
 assert.equal(r.status,201,JSON.stringify(res));
 const repetido=await request("",operador,"operador",contenido);
 assert.equal((await repetido.json()).id,res.id);
 const datos=await (await request("?oficina=santiago",admin,"admin")).json();
 assert.equal(datos.mensajes.length,1);
 assert.equal(datos.mensajes[0].oficina,"Curicó");
 assert.equal(datos.mensajes[0].usuario,"operador");
 assert.equal(datos.mensajes[0].texto,"Aviso local de prueba");
 assert.equal(datos.mensajes[0].archivo,undefined);
 const rutaMedia="?archivo="+res.id;
 assert.equal((await request(rutaMedia,"","admin")).status,401);
 const foto=await request(rutaMedia,admin,"admin");
 assert.equal(foto.headers.get("Content-Type"),"image/png");
 assert.deepEqual(Buffer.from(await foto.arrayBuffer()),imagen);
 contenido.set("clave",crypto.randomUUID());
 contenido.set("archivo",new File(["<svg></svg>"],"foto.png",{type:"image/png"}));
 assert.equal((await request("",operador,"operador",contenido)).status,415);
 await dbs.central.prepare("UPDATE chat_mensajes SET momento=0 WHERE id=?").bind(res.id).run();
 assert.equal((await request(rutaMedia,admin,"admin")).status,404);
 assert.equal((await (await request("",admin,"admin")).json()).mensajes.length,0);
 assert.equal(await revision(),antes);
});

test("Chat · 1.000 mensajes compartidos en 24 horas, con envíos simultáneos y vencimientos",async()=>{
 const db=dbs.central;
 const enviar=async(clave,usuario="admin",foto=false)=>{
  const datos=new FormData();datos.set("clave",clave);datos.set("texto","aviso");
  if(foto)datos.set("archivo",new File([Uint8Array.of(137,80,78,71,13,10,26,10,0,0,0,0)],"aviso.png",{type:"image/png"}));
  const f=new Response(datos);
  return mf.dispatchFetch(origen+"/api/chat",{method:"POST",body:await f.arrayBuffer(),
   headers:{Origin:origen,Cookie:usuario==="admin"?admin:operador,"X-Chat-Usuario":usuario,"Content-Type":f.headers.get("Content-Type")}});
 };
 await api("chat",admin,null,200,{"X-Chat-Usuario":"admin"});
 const reservas=()=>db.prepare("SELECT count(*) AS n FROM chat_cupo").first("n");
 const total=()=>db.prepare("SELECT count(*) AS n FROM chat_mensajes").first("n");
 try{
  // IDs discontinuos para comprobar que los huecos no consumen cupo.
  await db.prepare(`WITH RECURSIVE n(i) AS (SELECT 1 UNION ALL SELECT i+1 FROM n WHERE i<999)
   INSERT INTO chat_mensajes(id,usuario,oficina,clave,momento,texto,archivo,tipo,bytes)
   SELECT i*2,'local','curico','test-'||i,?,'aviso','','',0 FROM n`).bind(Date.now()).run();
  const intentos=["admin","operador"].map(u=>[crypto.randomUUID(),u]);
  const resultados=await Promise.all(intentos.map(args=>enviar(...args)));
  assert.deepEqual(resultados.map(r=>r.status).sort(),[201,429]);
  const ganador=resultados.findIndex(r=>r.status===201);
  const original=await resultados[ganador].json();
  assert.match((await resultados[1-ganador].json()).error,/1\.000/);
  const reintento=await enviar(...intentos[ganador]);
  assert.equal((await reintento.json()).id,original.id);
  assert.equal(await total(),1000);
  const antes=await reservas();
  assert.equal((await enviar(crypto.randomUUID(),"admin",true)).status,429);
  assert.equal(await reservas(),antes);
  await db.prepare("UPDATE chat_mensajes SET momento=? WHERE id=2").bind(Date.now()-86400001).run();
  assert.equal((await enviar(crypto.randomUUID())).status,201);
  assert.equal(await total(),1000);
  await db.prepare("DELETE FROM chat_mensajes WHERE id<=40").run();
  await db.prepare("UPDATE chat_mensajes SET usuario='admin' WHERE id BETWEEN 42 AND 60").run();
  const rapido=await enviar(crypto.randomUUID(),"admin",true);
  assert.equal(rapido.status,429);
  assert.match((await rapido.json()).error,/10 mensajes por minuto/);
  assert.equal(await reservas(),antes);
 }finally{await db.prepare("DELETE FROM chat_mensajes").run()}
});

if(process.env.PILOT_BROWSER==="1")test("Chat en navegador · una sola lectura al coincidir el envío y el aviso",async()=>{
 const {chromium}=await import("playwright");
 const browser=await chromium.launch({executablePath:process.env.CHROMIUM_PATH});
 try{
  const page=await browser.newPage();
  page.setDefaultTimeout(8000);
  let lecturas=0;
  page.on("request",r=>{if(new URL(r.url()).pathname==="/api/chat"&&r.method()==="GET"&&r.resourceType()==="fetch")lecturas++});
  await page.goto((await mf.ready).origin+"/login");
  await page.fill("#usuario","admin");
  await page.fill("#password",password);
  await page.click("#boton");
  await page.waitForFunction(()=>document.querySelector("#estadoConexion")?.textContent.includes("En tiempo real"));
  await page.click("#abrirChat");
  await page.locator("#chatVacio").waitFor({state:"visible"});
  const inicial=lecturas;
  await page.fill("#chatTexto","Aviso compartido");
  await page.click("#chatEnviar");
  await page.locator("#chatLista .chat-msg").waitFor();
  await delay(500);
  assert.equal(lecturas-inicial,1);
  assert.equal(await page.locator("#chatLista .chat-msg").count(),1);
 }finally{
  await browser.close();
  await dbs.central.prepare("DELETE FROM chat_mensajes").run();
 }
});

test("La página principal no autoriza dominios ajenos ni vistas previas",async()=>{
 for(const host of ["control-flixbus-piloto.pages.dev","main.control-flixbus.pages.dev","otro.test"]){
  const r=await mf.dispatchFetch("https://"+host+"/api/turnos",{headers:{Cookie:admin}});
  assert.equal(r.status,404);
 }
 const r=await mf.dispatchFetch("https://control-flixbus.pages.dev/api/salud");
 assert.equal(r.status,200);assert.equal((await r.json()).version,3);
});
test("El ícono de FlixBus está disponible antes de iniciar sesión",async()=>{
 const r=await mf.dispatchFetch(origen+"/favicon.ico?v=flix-1",{redirect:"manual"});
 assert.equal(r.status,200);
 assert.deepEqual([...new Uint8Array(await r.arrayBuffer()).slice(0,6)],[0,0,1,0,2,0]);
 for(const file of ["login","index","usuarios"])
  assert.match(readFileSync("public/"+file+".html","utf8"),/rel="icon"[^>]+href="\/favicon\.ico\?v=flix-1"/);
});
test("Pages compilado y cinco D1 aisladas, incluso ante una identidad intercambiada",async()=>{
 for(const office of Object.keys(nombres)){
  const t=await api("turnos?oficina="+office,admin);
  assert.equal(t.oficina,office);
  assert.deepEqual(t.estaciones.map(s=>s.id),[ESTACIONES[office].id]);
  assert.deepEqual(Object.keys(t.destinos).sort(),[...ESTACIONES[office].destinos].sort());
  assert.equal(t.rows.length,office==="sanfernando"?(t.grupo==="domingo"?74:86):0);
  if(office!=="curico")for(const path of ["gps","turnos","realtime","horarios"])
    await api(path+"?oficina="+office,operador,null,403);
 }
 await api("turnos","",null,401);
 await api("turnos?oficina=curico&oficina=santiago",admin,null,403);
 await api("horarios",operador,null,403);

 assert.equal((await api("turnos",operador)).oficina,"curico");
 await dbs.curico.prepare("UPDATE piloto SET oficina='santiago'").run();
 try{await api("turnos",operador,null,503)}
 finally{await dbs.curico.prepare("UPDATE piloto SET oficina='curico'").run()}
});

test("Ediciones simultáneas, reintento, actividad y cambio de hora oficial conservan el registro",async()=>{
 const office="curico",db=dbs[office],path="turnos?oficina=curico";
 const {fecha,grupo}=await api(path,operador);
 await api("horarios?oficina=curico",admin,{accion:"agregar",destino:"sanf",horaPlan:"08:30",grupo});
 const {rows:[r]}=await api(path,operador);
 const edit={accion:"editar",fecha,destino:r.destino,slotIndex:r.slotIndex};
 const bus={...edit,cambios:{busNum:"22"},anterior:{busNum:""}};
 await Promise.all([api(path,operador,bus),api(path,admin,{...edit,cambios:{horaReal:"08:41",observacion:"test",cancelado:true}})]);
 await api(path,operador,bus);
 await api(path,admin,{...bus,cambios:{busNum:"33"}},409);
 await api(path,admin,{...bus,fecha:"01-01-1990"},409);
 const row={rideId:"abc",destino:r.destino,slotIndex:r.slotIndex,horaPlan:"08:45",tipo:"",terminal:""};
 const doc={estacion:ESTACIONES.curico.id,fecha,actualizado:Date.now()-1000,visibles:[{...row,llegada:null,salida:null,gps:false}],reservas:[row],ausencias:[]};
 await db.prepare("UPDATE piloto SET validado=?").bind(doc.actualizado).run();
 await db.prepare("INSERT INTO programacion_oficial VALUES(1,?,?)").bind(fecha,JSON.stringify(doc)).run();
 const board=await api(path,operador);
 assert.equal(board.rows.length,1);
 const [actual]=board.rows;
 assert.equal(actual.horaPlan,"08:45");
 assert.equal(actual.busNum,"22");
 assert.equal(actual.observacion,"test");
 assert.equal(actual.cancelado,true);
 assert.equal(actual.horaReal,"08:41");
 assert.equal(JSON.stringify(board).includes("rideId"),false);
 assert.equal((await api("gps",operador)).disponible,true);
 assert.equal((await api(path+"&fecha="+fecha+"&revision="+board.revision,operador)).sinCambios,true);
 assert.equal((await api(path+"&accion=actividad",operador)).actividad.length,2);
 await db.prepare("UPDATE piloto SET validado=validado-700000").run();
 doc.actualizado-=700000;
 await db.prepare("UPDATE programacion_oficial SET datos=?").bind(JSON.stringify(doc)).run();
 assert.equal((await api("gps",operador)).disponible,false);
 assert.equal((await api(path,operador)).rows[0].horaPlan,"08:45");
 doc.estacion=ESTACIONES.santiago.id;
 await db.prepare("UPDATE programacion_oficial SET datos=?").bind(JSON.stringify(doc)).run();
 const respaldo=await api(path,operador);
 assert.equal(respaldo.programacionOficial,false);
 assert.equal(respaldo.rows[0].horaPlan,"08:30");
 assert.equal(respaldo.rows[0].busNum,"22");
});

async function socket(office,cookie){
 const resp=await mf.dispatchFetch(origen+"/api/realtime?oficina="+office,{headers:{Upgrade:"websocket",Cookie:cookie,Origin:origen}});
 assert.equal(resp.status,101);
 const ws=resp.webSocket,messages=[];
 ws.addEventListener("message",e=>messages.push(e.data));
 ws.accept();
 return {ws,messages};
}
async function esperar(fn){
 for(let i=0;i<100;i++){if(fn())return;await delay(25)}
 assert.fail("Tiempo de espera WebSocket");
}
test("22 conexiones WebSocket, ping, aislamiento y revocación individual",async()=>{
 const login2=await login("operador");
 const sockets=await Promise.all(Array.from({length:22},(_,i)=>socket(i<16?"curico":"santiago",i===0?login2:admin)));
 try{
  for(const s of sockets)s.ws.send("ping");
  await esperar(()=>sockets.every(s=>s.messages.includes("pong")));
  const {fecha}=await api("turnos",operador);
  const post={accion:"agregar",slotIndex:Date.now()*1000,destino:"sanf",horaPlan:"08:30",fecha};
  await api("turnos",operador,post);
  await esperar(()=>sockets.slice(0,16).every(s=>s.messages.includes("cambio")));
  assert.ok(sockets.slice(16).every(s=>s.messages.join()==="pong"));
  let cerrado=false;
  sockets[0].ws.addEventListener("close",e=>{cerrado=e.code===4001});
  await api("auth",login2,{accion:"logout"});
  await esperar(()=>cerrado);
  await api("turnos",login2,null,401);
  await api("turnos",operador);
 }finally{for(const {ws} of sockets)try{ws.close()}catch{}}
});

test("Cambio y restablecimiento de clave, reasignación y bloqueo concurrente",async()=>{
 const cambio=await api("auth",operador,{accion:"cambiar-clave",actual:password,nueva:password+"!"});
 await api("turnos",operador,null,401);
 await api("turnos",cambio.cookie);
 await api("auth",admin,{accion:"resetear-clave",usuario:"operador",password});
 await api("turnos",cambio.cookie,null,401);
 const anterior=await login("operador");
 await api("auth",admin,{accion:"asignar-oficina",usuario:"operador",oficina:"santiago"});
 await api("turnos",anterior,null,401);
 assert.equal((await api("turnos",await login("operador"))).oficina,"santiago");
 await Promise.all(Array.from({length:5},()=>api("auth","",{accion:"login",usuario:"operador",password:"incorrecta"},401)));
 await api("auth","",{accion:"login",usuario:"operador",password},429);
});

if(process.env.PILOT_BROWSER==="1")test("Chromium en escritorio y móvil, caída de red y recuperación de guardados",async()=>{
 const {chromium}=await import("playwright");
 const browser=await chromium.launch({executablePath:process.env.CHROMIUM_PATH});
 const errors=[];
 try{
  const base=(await mf.ready).origin;
  const pages=await Promise.all([1440,390].map(async width=>{
   const page=await browser.newPage({viewport:{width,height:900},hasTouch:width===390,isMobile:width===390});
   page.setDefaultTimeout(10000);
   page.on("pageerror",e=>errors.push(e.message));
   await page.goto(base+"/login");
   await page.evaluate(async()=>{
    const img=new Image();
    img.src=document.querySelector('link[rel="icon"]').href;
    await img.decode();
   });
   await page.fill("#usuario","admin");
   await page.fill("#password",password);
   await page.click("#boton");
   await page.waitForFunction(()=>document.querySelector("#estadoConexion")?.textContent.includes("En tiempo real"));
   return page;
  }));
  const [pc,movil]=pages;
  for(const page of pages){
   await page.locator(".ruta-terminal.san-borja").first().waitFor({state:"visible"});
   const tamano=page.locator("#size");
   const letra=()=>page.locator(".fila:visible .hora").first().evaluate(el=>parseFloat(getComputedStyle(el).fontSize));
   const inicial=await letra();
   assert.equal(await tamano.getAttribute("aria-pressed"),"true");
   assert.equal(await tamano.locator(".size-caption").textContent(),"Reducir letra");
   await tamano.click();
   assert.ok(await letra()<inicial);
   assert.equal(await tamano.locator(".size-caption").textContent(),"Agrandar letra");
   await tamano.click();
   assert.equal(await letra(),inicial);
   assert.equal(await page.locator(".ruta-terminal.sur").first().innerText(),"Terminal Sur");
   assert.equal(await page.locator(".ruta-tipo.directo").first().innerText(),"Directo");
   assert.equal(await page.locator(".ruta-tipo.indirecto").first().innerText(),"Indirecto");
  }
  const horas=await movil.locator(".fila:visible .hora").allTextContents();
  assert.deepEqual(horas,[...horas].sort());
  assert.ok(new Set(await movil.locator(".fila:visible").evaluateAll(rs=>rs.map(r=>r.dataset.destino))).size>1);
  assert.ok(await movil.locator("#mobileHistory").isVisible());
  // No hay que abrir una ficha para consultar o registrar una hora.
  assert.equal(await movil.locator(".fila .open:visible").count(),0);
  for(const name of ["busNum","horaLlegada","horaReal"]){
   assert.equal(await movil.locator('.fila [name="'+name+'"]:visible').count(),horas.length);
  }
  for(const page of pages){
   assert.equal(await page.locator("header .coach").count(),1);
   assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth),true);
  }
  assert.ok(await pc.locator("#vistaCelular").isHidden());
  assert.equal(await movil.locator("#vistaLista").getAttribute("aria-pressed"),"true");
  await movil.click("#vistaColumnas");
  const columnas=movil.locator(".lane:visible");
  assert.deepEqual(await columnas.locator("h2").allInnerTexts(),["Santiago","Curicó","Santa Cruz"]);
  assert.ok(await movil.locator("#mobileHistory").isHidden());
  assert.equal(await movil.locator(".ir-pendiente:visible").count(),3);
  assert.equal(await movil.locator(".fila:visible").count(),horas.length);
  assert.ok(await columnas.evaluateAll(lanes=>lanes.every((lane,i)=>{
   const rect=lane.getBoundingClientRect();
   return rect.top===lanes[0].getBoundingClientRect().top&&rect.right<=innerWidth&&
    (!i||rect.left>=lanes[i-1].getBoundingClientRect().right)&&
    [...lane.querySelectorAll(".fila")].every(row=>row.dataset.destino===lane.dataset.destino);
  })));
  await movil.reload();
  await movil.waitForSelector('#vistaColumnas[aria-pressed="true"]');
  assert.equal(await columnas.count(),3);
  await movil.click("#vistaLista");
  assert.deepEqual(await movil.locator(".fila:visible .hora").allTextContents(),horas);
  assert.equal(await movil.locator(".ir-pendiente:visible").count(),0);
  assert.equal(await pc.locator(".ir-pendiente:visible").count(),3);
  async function comprobarDiaPC(){
   const filas=await pc.locator(".fila:visible").count();
   assert.ok(filas>0);
   assert.ok(await pc.locator("#expand").isHidden());
   assert.equal(await pc.locator(".fila .open:visible").count(),0);
   for(const campo of ["busNum","horaLlegada","horaReal"]){
    assert.equal(await pc.locator('.fila [name="'+campo+'"]:visible').count(),filas);
   }
  }
  await comprobarDiaPC();
  const input="#field-stgo-"+(await pc.locator('.fila[data-destino="stgo"]').first().getAttribute("data-key")).split(":")[1]+"-busNum";
  await pc.fill(input,"22");
  await pc.locator("#buscar").focus();
  await movil.waitForFunction(sel=>document.querySelector(sel).value==="22",input);
  await movil.context().setOffline(true);
  await movil.fill(input,"33");
  await movil.locator("#buscar").focus();
  await movil.waitForFunction(()=>document.querySelector("#estadoConexion").textContent.includes("sin guardar"));
  await movil.context().setOffline(false);
  await pc.waitForFunction(sel=>document.querySelector(sel).value==="33",input);
  await pc.reload();
  await pc.waitForFunction(sel=>document.querySelector(sel)?.value==="33",input);
  await pc.selectOption("#oficinaSelect","santacruz");
  await pc.waitForFunction(()=>document.querySelector("#oficinaNombre")?.textContent==="Santa Cruz");
  assert.ok(await pc.locator("body.large").isVisible());
  assert.equal(await pc.locator(".fila").count(),0);
  await pc.click("#horarios");
  assert.deepEqual(await pc.locator("#destinoHorario option").evaluateAll(ops=>ops.map(o=>o.value)),["stgo"]);
  await pc.selectOption("#destinoHorario","stgo");
  await pc.click("#cargaHorarios summary");
  await pc.fill("#horasLote","8:30\n08:45");
  pc.once("dialog",dialog=>dialog.accept());
  await pc.click("#guardarLote");
  await pc.waitForFunction(()=>document.querySelector("#msgHorario").textContent.includes("Salidas agregadas en Santa Cruz · 2"));
  await pc.reload();
  await pc.waitForFunction(()=>document.querySelectorAll('.fila[data-destino="stgo"]').length===2);
  await movil.goto(base+"/?oficina=santacruz");
  await movil.waitForFunction(()=>document.querySelector("#estadoConexion")?.textContent.includes("En tiempo real"));
  const k=await pc.locator('.fila[data-destino="stgo"]').first().getAttribute("data-key");
  const fila='.fila[data-key="'+k+'"]';
  await movil.locator(fila+" .marks button").first().click();
  await pc.waitForFunction(sel=>document.querySelector(sel+" [name=horaLlegada]")?.value,fila);
  assert.ok(await pc.locator(fila+" .marks button").last().isVisible());
  const fondo=()=>pc.locator(fila).evaluate(el=>getComputedStyle(el).backgroundColor);
  const enTerminal=await fondo();
  assert.equal(await pc.locator(fila+" .tag").innerText(),"En terminal");
  assert.ok(await movil.locator(fila).isVisible());
  await movil.locator(fila+" .marks button").last().click();
  await movil.locator(fila).waitFor({state:"hidden"});
  await pc.waitForFunction(sel=>document.querySelector(sel+" [name=horaReal]")?.value,fila);
  assert.ok(await pc.locator(fila).isVisible());
  const despachado=await fondo();
  assert.notEqual(despachado,enTerminal);
  assert.equal(await pc.locator(fila+" .tag").innerText(),"Despachado");
  assert.equal(await pc.locator(fila+" .estado-detalle").innerText(),"Falta máquina");
  await comprobarDiaPC();
  const llegada=await pc.locator(fila+" [name=horaLlegada]").inputValue();
  const salida=await pc.locator(fila+" [name=horaReal]").inputValue();
  assert.ok(await pc.locator(fila+" .marks").isHidden());
  assert.equal(await movil.locator(".fila:visible").count(),1);
  await movil.click("#vistaColumnas");
  assert.deepEqual(await columnas.locator("h2").allInnerTexts(),["Santiago"]);
  assert.equal(await movil.locator(".fila:visible").count(),2);
  assert.equal(await movil.locator(fila+" [name=horaReal]").inputValue(),salida);
  await movil.click("#vistaLista");
  assert.ok(await movil.locator(fila).isHidden());
  await movil.setViewportSize({width:890,height:390});
  assert.ok(await movil.locator("#mobileHistory").isVisible());
  assert.equal(await movil.locator(".fila:visible").count(),1);
  await movil.setViewportSize({width:390,height:900});
  await movil.fill("#buscar","0830");
  assert.ok(await movil.locator(fila).isVisible());
  await movil.fill("#buscar","");
  assert.ok(await movil.locator(fila).isHidden());
  await movil.click("#salidasAnteriores");
  assert.ok(await movil.locator(fila).isVisible());
  // Corregir el número de máquina desde el historial mantiene la ficha al escribir.
  await movil.fill(fila+" [name=busNum]","1");
  await pc.waitForFunction(sel=>document.querySelector(sel+" [name=busNum]")?.value==="1",fila);
  assert.ok(await movil.locator(fila+" [name=busNum]").isVisible());
  await movil.fill(fila+" [name=busNum]","123");
  await movil.locator("#buscar").focus();
  await pc.waitForFunction(sel=>document.querySelector(sel+" [name=busNum]")?.value==="123",fila);
  await pc.reload();
  await pc.waitForFunction(sel=>document.querySelector(sel+" [name=busNum]")?.value==="123",fila);
  assert.equal(await fondo(),despachado);
  assert.equal(await pc.locator(fila+" .tag").innerText(),"Despachado");
  assert.doesNotMatch(await pc.locator(fila+" .estado-detalle").innerText(),/Falta/);
  for(const width of [1440,760]){
   await pc.setViewportSize({width,height:900});
   assert.equal(await pc.locator(".fila:visible").count(),2);
   assert.ok(await pc.locator("#mobileHistory").isHidden());
   await comprobarDiaPC();
   assert.equal(await pc.locator(fila+" [name=busNum]").inputValue(),"123");
   assert.equal(await pc.locator(fila+" [name=horaLlegada]").inputValue(),llegada);
   assert.equal(await pc.locator(fila+" [name=horaReal]").inputValue(),salida);
   await pc.locator(".ir-pendiente:visible").click();
   assert.equal(await pc.evaluate(()=>document.activeElement.closest(".fila")?.querySelector(".hora").textContent),"08:45");
  }
  await pc.selectOption("#filtro","pendiente");
  assert.equal(await pc.locator(".fila:visible").count(),1);
  await pc.click("#mostrarDia");
  assert.equal(await pc.locator(".fila:visible").count(),2);
  await comprobarDiaPC();
  await movil.click("#extra");
  await movil.fill("#formExtra [name=horaPlan]","09:15");
  await movil.click("#formExtra .primary");
  await pc.locator(".fila .hora",{hasText:"09:15"}).waitFor({state:"visible"});
  assert.ok(await movil.locator(".fila .hora",{hasText:"09:15"}).isVisible());
  // Solo Miniflare. Dos horarios del mismo viaje y otro simultáneo sin vínculo.
  const hoy=(await api("turnos?oficina=santiago",admin)).fecha;
  const slotIndex=700000000019;
  for(const [oficina,horaPlan,via] of [["santiago","18:00",["rancagua"]],["rancagua","19:25",[]]]){
   const viaje={rideId:"prueba-enlace",destino:"cur",slotIndex,horaPlan,tipo:"",terminal:"",via};
   const reservas=[viaje,{...viaje,slotIndex:slotIndex+1,rideId:"prueba-distinto-"+oficina}];
   const doc={estacion:ESTACIONES[oficina].id,fecha:hoy,actualizado:Date.now()-1000,
    reservas,ausencias:[],visibles:reservas.map(r=>({...r,llegada:null,salida:null,gps:false}))};
   await dbs[oficina].prepare("UPDATE piloto SET validado=?").bind(doc.actualizado).run();
   await dbs[oficina].prepare("INSERT OR REPLACE INTO programacion_oficial VALUES(1,?,?)").bind(hoy,JSON.stringify(doc)).run();
  }
  await pc.goto(base+"/?oficina=rancagua");
  const destino='.ride[data-key="cur:'+slotIndex+'"]';
  const otro='.ride[data-key="cur:'+(slotIndex+1)+'"]';
  await pc.waitForFunction(()=>document.querySelector("#estadoConexion")?.textContent.includes("En tiempo real"));
  await pc.locator(destino+" .gps-line").waitFor({state:"visible"});
  assert.match(await pc.innerText(destino+" .gps-line"),/Programado/);
  await api("turnos?oficina=santiago",admin,{accion:"editar",destino:"cur",slotIndex,fecha:hoy,
   cambios:{busNum:"368",horaLlegada:"17:51",horaReal:"18:20"}});
  await pc.locator(destino+" .copy").waitFor({state:"visible"});
  assert.match(await pc.innerText(destino+" .paso-oficina"),/20 min de atraso/);
  assert.ok(await pc.locator(otro+" .previous").isHidden());
  await pc.click(destino+" .time");
  assert.match(await pc.innerText("#viajeMarcas"),/Santiago · Terminal Sur/);
  assert.match(await pc.innerText("#viajeMarcas"),/Máquina N° 368/);
  await pc.click("#dlgRecorrido .volver-tablero");
  await pc.click(destino+" .copy");
  await pc.waitForFunction(()=>document.querySelector("#conexion").dataset.state==="ok");
  await pc.reload();
  await pc.waitForFunction(sel=>document.querySelector(sel+" [name=busNum]")?.value==="368",destino);
  assert.equal(await pc.inputValue(destino+" [name=horaReal]"),"");
  assert.equal(await pc.inputValue(otro+" [name=busNum]"),"");
  // Una cancelación confirmada se distingue incluso de otro bus simultáneo.
  const db=dbs.rancagua;
  const cambio=JSON.parse(await db.prepare("SELECT datos FROM programacion_oficial").first("datos"));
  cambio.visibles[0].canceladoGPS=true;
  await db.prepare("INSERT OR REPLACE INTO programacion_oficial VALUES(1,?,?)").bind(hoy,JSON.stringify(cambio)).run();
  await api("turnos?oficina=rancagua",admin,{accion:"editar",destino:"cur",slotIndex,fecha:hoy,cambios:{horaReal:"19:31"}});
  await pc.locator(destino+".gps-cancelada").waitFor({state:"visible"});
  assert.equal(await pc.innerText(destino+" .tag"),"Cancelado por FlixBus");
  assert.match(await pc.innerText(destino+" .estado-detalle"),/Revisar salida registrada a las 19:31/);
  assert.ok(await pc.locator(destino+" .restore").isHidden());
  assert.ok(await pc.locator(otro+" .marks").isVisible());
  assert.equal(await pc.innerText("#mCancel"),"1");
  await movil.goto(base+"/?oficina=rancagua");
  await movil.click("#verCanceladosGPS");
  assert.equal(await movil.innerText(destino+" .tag"),"Cancelado por FlixBus");
  assert.ok(await movil.locator(otro).isHidden());
  assert.deepEqual(errors,[]);
 }finally{await browser.close()}
});


test("San Fernando conserva el registro de v2 con sus índices aunque cambie la hora oficial",async()=>{
 const path="turnos?oficina=sanfernando";
 const t=await api(path,admin);
 const original=t.rows.find(r=>r.observacion==="previa");
 assert.ok(original);
 const db=dbs.sanfernando,fecha=t.fecha;
 const hora=original.horaPlan;
 async function publicar(horaPlan,estacion=ESTACIONES.sanfernando.id){
  const row={rideId:"viaje",destino:"stgo",slotIndex:500000000001,horaPlan,tipo:"directo",terminal:"sur"};
  const doc={estacion,fecha,actualizado:Date.now()-5,visibles:[{...row,llegada:null,salida:null,gps:false}],reservas:[row],ausencias:[]};
  await db.prepare("UPDATE piloto SET validado=?").bind(doc.actualizado).run();
  await db.prepare("INSERT OR REPLACE INTO programacion_oficial VALUES(1,?,?)").bind(fecha,JSON.stringify(doc)).run();
  return await api(path,admin);
 }
 const primera=await publicar(hora);
 assert.equal(primera.programacionOficial,true);
 assert.equal(primera.rows[0].slotIndex,original.slotIndex);
 const segunda=await publicar("09:42");
 assert.equal(segunda.rows[0].horaPlan,"09:42");
 assert.equal(segunda.rows[0].observacion,"previa");
 assert.equal(segunda.rows[0].busNum,original.busNum);
 const otra=await publicar("11:11",ESTACIONES.curico.id);
 assert.equal(otra.rows[0].horaPlan,"09:42");
 assert.equal(await dbs.curico.prepare("SELECT count(*) AS n FROM turnos").first("n"),0);
 assert.ok(await dbs.curico.prepare("SELECT count(*) AS n FROM v3_turnos").first("n"));
});

test("Cancelación de FlixBus en cada oficina, simultáneos y reactivación sin tocar marcaciones",async()=>{
 for(const o of Object.keys(nombres)){
  const db=dbs[o],path="turnos?oficina="+o;
  const {fecha}=await api(path,admin);
  const destino=o==="santiago"?"cur":"stgo";
  const slotIndex=756000000000;
  const reserva={destino,horaPlan:"07:00",slotIndex,rideId:"test-cancelado-"+o,
   tipo:destino==="cur"?"":"directo",terminal:destino==="cur"?"":"sur"};
  const reservas=[reserva,{...reserva,rideId:"test-simultaneo-"+o,slotIndex:slotIndex+1}];
  const publicar=async canceladoGPS=>{
   // San Fernando solo admite lecturas más nuevas que la última que validó.
   const anterior=await db.prepare("SELECT validado FROM piloto WHERE id=1").first("validado");
   if(anterior>=Date.now())await delay(anterior-Date.now()+2);
   const ts=Date.now();
   const doc={fecha,estacion:ESTACIONES[o].id,actualizado:ts,reservas,ausencias:[],
    visibles:reservas.map((r,i)=>({...r,gps:false,salida:null,llegada:null,...(canceladoGPS&&i===0?{canceladoGPS:true}:{})}))};
   await db.batch([db.prepare("UPDATE piloto SET validado=?").bind(ts),
    db.prepare("INSERT OR REPLACE INTO programacion_oficial VALUES(1,?,?)").bind(fecha,JSON.stringify(doc))]);
   return (await api(path,admin)).rows.filter(r=>r.oficial);
  };
  const [primera]=await publicar(false);
  assert.equal(primera.horaPlan,"07:00",o);
  const edit={accion:"editar",fecha,destino,slotIndex:primera.slotIndex};
  const registro={horaReal:"07:02",horaLlegada:"06:52",busNum:"80",observacion:"registrada"};
  await api(path,admin,{...edit,cambios:registro});
  const actividad=async()=>(await api(path+"&accion=actividad",admin)).actividad;
  const antes=await actividad();
  const [cancelada,otra]=await publicar(true);
  assert.ok(cancelada.cancelado&&cancelada.canceladoGPS,o);
  assert.equal(otra.cancelado,false);
  assert.equal(otra.busNum,"");
  for(const [k,v] of Object.entries(registro))assert.equal(cancelada[k],v,o);
  assert.deepEqual(await actividad(),antes);
  const [vuelta]=await publicar(false);
  assert.equal(vuelta.cancelado,false);
  assert.equal(vuelta.horaReal,registro.horaReal);
  await api(path,admin,{...edit,cambios:{cancelado:true,motivo:"Manual"}});
  await publicar(true);
  const [manual]=await publicar(false);
  assert.equal(manual.cancelado,true);
  assert.equal(manual.motivo,"Manual");
  assert.ok(!manual.canceladoGPS);
 }
});
