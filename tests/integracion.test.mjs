import {test,before,after} from "node:test";
import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
import {Miniflare,convertV4MiniflareOptions} from "miniflare";
import {buildSync} from "esbuild";
import {setTimeout as delay} from "node:timers/promises";
import {ESTACIONES} from "../shared/programa.mjs";

const nombres={sanfernando:"PILOT_DB",santiago:"PILOT_SANTIAGO",curico:"PILOT_CURICO",rancagua:"PILOT_RANCAGUA",santacruz:"PILOT_SANTACRUZ"};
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
  {...runtime,name:"pages",scriptPath:".wrangler/piloto/index.js",d1Databases:Object.values(nombres),
   serviceBindings:{ASSETS:req=>{
    const path=new URL(req.url).pathname;
    const file={"/":"/index.html","/login":"/login.html","/js/tablero.js":path,"/css/tablero.css":path}[path];
    if(!file)return new Response("",{status:404});
    const type=file.endsWith(".html")?"text/html":file.endsWith(".js")?"text/javascript":"text/css";
    return new Response(readFileSync("public"+file),{headers:{"content-type":type+"; charset=utf-8"}});
   }},
   durableObjects:{REALTIME:realtime},bindings:{SESSION_SECRET:crypto.randomUUID(),SETUP_TOKEN:"test-only"}},
  {...runtime,name:"realtime",scriptPath:"worker/realtime.mjs",durableObjects:{REALTIME:{className:"OfficeHub",useSQLite:true}}}
 ]}));
 for(const [office,binding] of Object.entries(nombres)){
  const db=dbs[office]=await mf.getD1Database(binding,"pages");
  await sql(db,"pilot/"+(office==="sanfernando"?"sanfernando":"nueva-oficina")+"-consola.sql");
  await sql(db,"pilot/identidad/"+office+".sql");
 }
 const setup={accion:"setup",usuario:"admin",password};
 await api("auth","",setup,403);
 admin=(await api("auth","",{...setup,claveActivacion:"test-only"})).cookie;
 await api("auth",admin,{accion:"crear-usuario",usuario:"operador",oficina:"curico",password});
 operador=await login("operador");
});
after(async()=>{await mf?.dispose()});

test("Pages limita la aplicación al piloto e impide sesiones incluso en vistas previas de otros proyectos",async()=>{
 // dispatchFetch ejecuta el Worker local, sin acceder a los hosts indicados.
 for(const host of ["control-flixbus.pages.dev","v3-multioficina-piloto.control-flixbus.pages.dev","otrocontrol-flixbus-piloto.pages.dev","control-flixbus-piloto.pages.dev.ejemplo.test"]){
  for(const ruta of ["/login","/api/auth?accion=estado","/api/turnos","/api/realtime"]){
   const resp=await mf.dispatchFetch("https://"+host+ruta,{headers:{Cookie:admin}});
   assert.equal(resp.status,404);
   assert.equal(resp.headers.get("set-cookie"),null);
   assert.equal(await resp.text(),"");
  }
 }
 for(const host of ["control-flixbus-piloto.pages.dev","prueba.control-flixbus-piloto.pages.dev"]){
  const resp=await mf.dispatchFetch("https://"+host+"/api/auth?accion=estado");
  assert.equal(resp.status,200);
  assert.equal((await resp.json()).configurado,true);
 }
});

test("Salud del piloto comprueba los enlaces sin exponer horarios, sesiones ni oficinas",async()=>{
 const r=await mf.dispatchFetch("https://control-flixbus-piloto.pages.dev/api/salud");
 assert.equal(r.status,200);
 assert.deepEqual(await r.json(),{ok:true,bases:5,realtimeVinculado:true,horariosHoy:0,recientes:0,confirmando:0});
 const otra=await mf.dispatchFetch("https://otro.pages.dev/api/salud");
 assert.equal(otra.status,404);
 const db=dbs.curico;
 await db.prepare("UPDATE piloto SET oficina='santiago'").run();
 try{
  const fallo=await mf.dispatchFetch("https://piloto.test/api/salud");
  assert.equal(fallo.status,503);assert.equal((await fallo.json()).bases,4);
 }finally{await db.prepare("UPDATE piloto SET oficina='curico'").run()}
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
 await sql(dbs.curico,"pilot/identidad/santiago.sql");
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

import gps from "../worker/gps-piloto.mjs";
import {mk,now} from "./muestras.mjs";
test("Cron piloto sin red, autorización, fallos, respaldo, carrera y pausa global",async t=>{
 const db=dbs.santiago;
 const env=Object.fromEntries(Object.entries(nombres).map(([k,v])=>[v,dbs[k]]));
 const avisos=[],urls=[];
 env.REALTIME={idFromName:o=>o,get:o=>({fetch:async()=>avisos.push(o)})};
 let payload={rides:[mk("r1","santiago","Santa Cruz","SCRZ")]},status=200;
 t.mock.method(globalThis,"fetch",async(url,opts)=>{
  urls.push(url.pathname);
  assert.equal(opts.redirect,"manual");
  if(status===0)throw Error("corte");
  return new Response(JSON.stringify(payload),{status,headers:{"content-type":"application/json","retry-after":"7200"}});
 });
 let reloj=now-180000; // turno de Santiago, minuto 41
 t.mock.method(Date,"now",()=>reloj);
 const run=()=>gps.scheduled({cron:"* * * * *",scheduledTime:reloj},env);
 const leer=()=>db.prepare("SELECT datos FROM programacion_oficial").first("datos");
 const rev=()=>db.prepare("SELECT revision FROM sync_estado").first("revision");
 await run();
 env.PILOT_GPS_ENABLED="true";
 await run();
 env.GPS_API_KEY="test-only";
 await run();
 assert.equal(urls.length,0);
 env.PILOT_GPS_OFICINAS="santiago";
 const config={...env};
 env.PILOT_SANTIAGO=dbs.curico;
 await run();
 assert.equal(urls.length,0);
 Object.assign(env,config);
 await db.prepare("INSERT INTO horarios VALUES('scrz',42,'semana','08:30','','')").run();
 await run();
 assert.deepEqual(urls,["/gis/v2/timetable/"+ESTACIONES.santiago.id+"/departures"]);
 assert.equal(await leer(),null);
 env.PILOT_AUTO_HORARIOS="true";
 env.PILOT_AUTO_OFICINAS="santiago";
 await run();
 const a=await leer(),revision=await rev();
 assert.equal(JSON.parse(a).visibles[0].slotIndex,42);
 assert.deepEqual(avisos,["santiago"]);
 reloj+=300000;
 await run();
 assert.equal(await rev(),revision);
 assert.equal(await leer(),a);
 assert.equal(await db.prepare("SELECT validado FROM piloto").first("validado"),reloj);
 assert.deepEqual(avisos,["santiago"]);
 const original=payload;
 for(const data of [{...original,has_more:true},{...original,pagination:{next:"x"}},{rides:[]},
  {rides:[...original.rides,mk("b","curico","San Fernando","SFN")]}]){
  payload=data;reloj+=300000;await run();assert.equal(await leer(),a);
 }
 payload=original;
 for(const code of [0,206,302,500]){
  status=code;reloj+=300000;await run();assert.equal(await leer(),a);
 }
 status=200;
 payload={rides:[mk("r1","santiago","Santa Cruz","SCRZ","2026-11-20T11:45:00Z")]};
 reloj+=300000;
 await Promise.all([run(),run()]);
 const moved=JSON.parse(await leer()).visibles[0];
 assert.equal(moved.slotIndex,42);
 assert.equal(moved.horaPlan,"08:45");
 assert.equal(await rev(),revision+1);
 assert.deepEqual(avisos,["santiago","santiago"]);
 env.PILOT_GPS_OFICINAS="santiago,curico";
 for(const code of [429,401,403]){
  status=code;reloj+=300000;
  const before=urls.length;
  await run();await run();
  reloj+=60000;await run();reloj-=60000; // pausa también en Curicó
  assert.equal(urls.length,before+1);
  assert.ok(await dbs.sanfernando.prepare("SELECT pausado_hasta FROM piloto").first("pausado_hasta")>=reloj+7200000);
  await dbs.sanfernando.prepare("UPDATE piloto SET pausado_hasta=0").run();
 }
});

test("Limpieza aislada de las cinco bases, conserva hoy y fechas futuras",async()=>{
 const script=buildSync({entryPoints:["worker/limpieza.ts"],format:"esm",bundle:true,write:false}).outputFiles[0].text;
 const limpieza=(await import("data:text/javascript;base64,"+Buffer.from(script).toString("base64"))).default;
 const env=Object.fromEntries(Object.entries(nombres).map(([k,v])=>[v,dbs[k]]));
 const {fecha}=await api("turnos",admin);
 for(const db of Object.values(dbs)){
  for(const dia of ["01-01-1990",fecha,"01-01-2099"])
   await db.prepare("INSERT INTO turnos(fecha,destino,slot_index,hora_plan,updated_at) VALUES(?,'test',1,'08:30','')").bind(dia).run();
 }
 await limpieza.scheduled({},env);
 for(const db of Object.values(dbs)){
  for(const table of ["turnos","actividad_dia"]){
   const fechas=(await db.prepare("SELECT fecha FROM "+table+" WHERE destino='test'").all()).results.map(x=>x.fecha);
   assert.deepEqual(fechas.sort(),[fecha,"01-01-2099"].sort());
  }
 }
});

if(process.env.PILOT_BROWSER==="1")test("Chromium en escritorio y móvil, caída de red y recuperación de guardados",async()=>{
 const {chromium}=await import("playwright");
 const browser=await chromium.launch({executablePath:process.env.CHROMIUM_PATH});
 const errors=[];
 try{
  const base=(await mf.ready).origin;
  const pages=await Promise.all([1440,390].map(async width=>{
   const page=await browser.newPage({viewport:{width,height:900}});
   page.setDefaultTimeout(10000);
   page.on("pageerror",e=>errors.push(e.message));
   await page.goto(base+"/login");
   await page.fill("#usuario","admin");
   await page.fill("#password",password);
   await page.click("#boton");
   await page.waitForFunction(()=>document.querySelector("#estadoConexion")?.textContent.includes("En tiempo real"));
   return page;
  }));
  const [pc,movil]=pages;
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
  assert.equal(await pc.locator(".fila").count(),0);
  await pc.click("#horarios");
  await pc.selectOption("#destinoHorario","cur");
  await pc.click("#cargaHorarios summary");
  await pc.fill("#horasLote","8:30\n08:45");
  pc.once("dialog",dialog=>dialog.accept());
  await pc.click("#guardarLote");
  await pc.waitForFunction(()=>document.querySelector("#msgHorario").textContent.includes("Salidas agregadas en Santa Cruz · 2"));
  await pc.reload();
  await pc.waitForFunction(()=>document.querySelectorAll('.fila[data-destino="cur"]').length===2);
  assert.deepEqual(errors,[]);
 }finally{await browser.close()}
});

test("Configuración de Workers, cinco identificadores D1 únicos y cron escalonado",()=>{
 const gps=readFileSync("wrangler.gps-piloto.toml","utf8");
 const limpieza=readFileSync("wrangler.limpieza.toml","utf8");
 const realtime=readFileSync("wrangler.realtime.toml","utf8");
 const bindings=s=>[...s.matchAll(/binding = "([^"]+)"\ndatabase_name = "([^"]+)"\ndatabase_id = "([^"]+)"/g)].map(m=>m.slice(1));
 assert.equal(new Set(bindings(gps).map(b=>b[2])).size,5);
 assert.deepEqual(bindings(gps).map(b=>b[0]),Object.values(nombres));
 assert.ok(bindings(gps).every(([,name])=>name.startsWith("flixbus-piloto-")));
 assert.deepEqual(bindings(limpieza),bindings(gps));
 for(const s of [gps,limpieza,realtime]){
  assert.match(s,/^name = "flixbus-[a-z]+-piloto"$/m);
  assert.match(s,/^workers_dev = false$/m);
  assert.doesNotMatch(s,/GPS_API_KEY/);
 }
 assert.match(gps,/^keep_vars = true$/m);
 assert.doesNotMatch(gps,/^PILOT_GPS_ENABLED\s*=/m);
 assert.ok(gps.includes('PILOT_GPS_OFICINAS = "'+Object.keys(nombres).join(",")+'"'));
 assert.ok(gps.includes('PILOT_AUTO_HORARIOS = "true"'));
 assert.ok(gps.includes('PILOT_AUTO_OFICINAS = "'+Object.keys(nombres).join(",")+'"'));
 assert.ok(gps.includes('PILOT_GPS_MINUTOS = "5"'));
 assert.ok(gps.includes('crons = ["* * * * *"]'));
 assert.ok(gps.includes('script_name = "flixbus-realtime-piloto"'));
});

for(const office of ["santiago","curico","rancagua","santacruz"]){
 test(office+" · carga atómica, registro y acceso exclusivo del operador",async()=>{
  const usuario="test_"+office;
  await api("auth",admin,{accion:"crear-usuario",usuario,password,oficina:office});
  const cookie=await login(usuario);
  const {fecha,grupo}=await api("turnos",cookie);
  const destino=office==="santiago"?"cur":"stgo";
  const path="horarios?oficina="+office;
  const lote={accion:"importar",oficina:office,grupo,destino,horas:["08:30","08:45"],
   tipo:destino==="stgo"?"directo":"",terminal:destino==="stgo"?"sur":""};
  await api(path,cookie,lote,403);
  await api(path,admin,{...lote,oficina:"sanfernando"},400);
  await api(path,admin,{...lote,horas:["08:30","24:00"]},400);
  await api(path,admin,lote);
  await api(path,admin,{...lote,horas:["08:30","09:00"]},409);
  const {rows}=await api("turnos",cookie);
  const salidas=rows.filter(r=>r.destino===destino);
  assert.deepEqual(salidas.map(r=>r.horaPlan),lote.horas);
  const {slotIndex}=salidas[0];
  await api("turnos",cookie,{accion:"editar",fecha,destino,slotIndex,cambios:{busNum:"22",horaReal:"08:41"}});
  await api(path,admin,{accion:"editar",destino,slotIndex,grupo,horaPlan:"08:35"});
  const final=(await api("turnos",cookie)).rows.find(r=>r.destino===destino&&r.slotIndex===slotIndex);
  assert.equal(final.busNum,"22");assert.equal(final.horaReal,"08:41");assert.equal(final.horaPlan,"08:35");
  await api("turnos?oficina=sanfernando",cookie,null,403);
 });
}

test("El indicador de segunda lectura caduca y nunca expone la huella al tablero",async()=>{
 const db=dbs.rancagua,path="turnos?oficina=rancagua";
 const guardar=ts=>db.prepare("UPDATE piloto SET lote=?").bind("pendiente:"+ts+":"+"a".repeat(64)).run();
 const t=Date.now()-1000;
 await guardar(t);
 try{
  const full=await api(path,admin);
  const consultar=()=>api(path+"&fecha="+full.fecha+"&revision="+full.revision,admin);
  const parcial=await consultar();
  assert.equal(parcial.sinCambios,true);
  for(const datos of [full,parcial]){
   assert.equal(datos.gpsPendiente,t);
   assert.ok(!JSON.stringify(datos).includes("a".repeat(64)));
  }
  assert.equal((await api("turnos?oficina=santiago",admin)).gpsPendiente,null);
  await guardar(t-420000);
  assert.equal((await consultar()).gpsPendiente,null);
 }finally{await db.prepare("UPDATE piloto SET lote=NULL").run()}
});

test("Una pausa vigente en el Worker anterior se respeta al migrar",async t=>{
 const db=dbs.sanfernando;
 const env={PILOT_DB:db,PILOT_GPS_ENABLED:"true",GPS_API_KEY:"test-only",PILOT_GPS_OFICINAS:"sanfernando"};
 let llamadas=0;
 const inicio=now-240000;
 t.mock.method(Date,"now",()=>inicio);
 t.mock.method(globalThis,"fetch",async()=>{llamadas++;return Response.json({rides:[]})});
 await db.prepare("CREATE TABLE gps_control (id INTEGER PRIMARY KEY, pausado_hasta INTEGER)").run();
 await db.prepare("INSERT INTO gps_control VALUES (1,?)").bind(now+3600000).run();
 await gps.scheduled({cron:"* * * * *",scheduledTime:inicio},env);
 assert.equal(llamadas,0);
 await db.prepare("UPDATE gps_control SET pausado_hasta=?").bind(inicio-1).run();
 await gps.scheduled({cron:"* * * * *",scheduledTime:inicio},env);
 assert.equal(llamadas,1);
});

// Reutiliza las muestras unitarias del piloto. Se ejercita el cron completo
// contra cinco D1 locales sin hacer peticiones al proveedor.
test("Primera carga automática sin horarios manuales en las cinco estaciones",async t=>{
 const casos=[
  ["sanfernando","Curicó","CUR","cur"],
  ["santiago","Santa Cruz","SCRZ","scrz"],
  ["curico","San Fernando","SFN","sanf"],
  ["rancagua","Santiago","STSU","stgo"],
  ["santacruz","Rancagua","RNC","rgua"]
 ];
 const env={PILOT_GPS_ENABLED:"true",GPS_API_KEY:"test-only",
  PILOT_GPS_OFICINAS:Object.keys(nombres).join(","),PILOT_AUTO_OFICINAS:Object.keys(nombres).join(",")};
 const mensajes=[],destinos=new Map(),oficinas=new Map();
 env.REALTIME={idFromName:o=>o,get:o=>({fetch:async()=>mensajes.push(o)})};
 for(const [o,ciudad,codigo,destino] of casos){
  const db=env[nombres[o]]=dbs[o];
  await db.batch([db.prepare("DELETE FROM horarios"),db.prepare("DELETE FROM programacion_oficial"),
   db.prepare("UPDATE piloto SET validado=0,lote=NULL,pausado_hasta=0")]);
  destinos.set(o,destino);
  oficinas.set(ESTACIONES[o].id,{o,ciudad,codigo});
 }
 let reloj=now,modo="inicial",peticiones=0;
 t.mock.method(Date,"now",()=>reloj);
 t.mock.method(globalThis,"fetch",async url=>{
  const {o,ciudad,codigo}=oficinas.get(url.pathname.split("/").at(-2));
  peticiones++;
  const hora=modo==="cambio"?"2026-11-20T11:45:00Z":undefined;
  const ride=mk("r1",o,ciudad,codigo,hora);
  if(modo==="sinETA")delete ride.calls[0].departure.deviation;
  if(modo==="incompleto")return Response.json({rides:[ride],pagination:{total:2}});
  return Response.json({rides:[ride]});
 });
 const tick=async()=>{
  const fin=reloj;
  for(reloj=fin-240000;reloj<=fin;reloj+=60000){
   const antes=peticiones;
   await gps.scheduled({cron:"* * * * *",scheduledTime:reloj},env);
   assert.ok(peticiones-antes<=1);
  }
  reloj=fin;
 };
 const leer=async o=>JSON.parse(await dbs[o].prepare("SELECT datos FROM programacion_oficial").first("datos")||"null");
 await tick();
 assert.equal(peticiones,5);
 for(const [o] of casos)assert.equal(await dbs[o].prepare("SELECT lote FROM piloto").first("lote"),null);
 env.PILOT_AUTO_HORARIOS="true";
 await tick();
 await tick();
 for(const [o] of casos){
  assert.equal(await leer(o),null);
  assert.match(await dbs[o].prepare("SELECT lote FROM piloto").first("lote"),/^pendiente:\d+:[a-f0-9]{64}$/);
 }
 reloj+=300000;modo="incompleto";await tick();
 reloj+=300000;modo="inicial";await tick();
 assert.deepEqual(mensajes,[]);
 for(const [o] of casos)assert.equal(await leer(o),null);
 reloj+=300000;modo="cambio";await tick();
 assert.deepEqual(mensajes,[]);
 reloj+=300000;await tick();
 assert.deepEqual(mensajes,Object.keys(nombres));
 for(const [o] of casos){
  const p=await leer(o);
  assert.equal(p.estacion,ESTACIONES[o].id);
  assert.equal(p.visibles.length,1);
  const [r]=p.visibles;
  assert.equal(r.destino,destinos.get(o));
  assert.equal(r.horaPlan,"08:45");
  await dbs[o].prepare("INSERT INTO turnos(fecha,destino,slot_index,hora_plan,bus_num,observacion,updated_at) VALUES(?,?,?,?,?,?,?)")
   .bind(p.fecha,r.destino,r.slotIndex,r.horaPlan,"22",o,new Date(reloj).toISOString()).run();
 }
 reloj+=300000;modo="sinETA";await tick();
 for(const [o] of casos){
  const p=await leer(o),[r]=p.visibles;
  assert.equal(r.horaPlan,"08:30");
  const guardado=await dbs[o].prepare("SELECT bus_num,observacion FROM turnos WHERE fecha=? AND destino=? AND slot_index=?")
   .bind(p.fecha,r.destino,r.slotIndex).first();
  assert.equal(guardado.bus_num,"22");
  assert.equal(guardado.observacion,o);
  assert.equal(await dbs[o].prepare("SELECT count(*) AS n FROM horarios").first("n"),0);
 }
 reloj+=300000;modo="incompleto";await tick();
 assert.equal(mensajes.length,10);
 for(const [o] of casos)assert.equal((await leer(o)).visibles[0].horaPlan,"08:30");
});

test("Curicó · cron, confirmación doble de coincidencias, reordenación y reprogramación independiente",async t=>{
 const db=dbs.curico;
 const env={PILOT_DB:dbs.sanfernando,PILOT_CURICO:db,PILOT_GPS_ENABLED:"true",GPS_API_KEY:"test-only",
  PILOT_GPS_OFICINAS:"curico",PILOT_AUTO_HORARIOS:"true",PILOT_AUTO_OFICINAS:"curico"};
 await db.batch([db.prepare("DELETE FROM horarios"),db.prepare("DELETE FROM programacion_oficial"),
  db.prepare("UPDATE piloto SET validado=0,lote=NULL"),db.prepare("DELETE FROM turnos")]);
 let reloj=now-120000,peticiones=0;
 const rides=["uno","dos"].map(id=>mk(id,"curico","San Fernando","SFN"));
 const contigua=mk("otro-dia","curico","San Fernando","SFN","2026-11-21T03:00:00Z");
 t.mock.method(Date,"now",()=>reloj);
 t.mock.method(globalThis,"fetch",async url=>{
  assert.ok(url.pathname.includes(ESTACIONES.curico.id));
  peticiones++;
  return Response.json({rides:[...rides,contigua]});
 });
 const tick=()=>gps.scheduled({cron:"* * * * *",scheduledTime:reloj},env);
 const leer=async()=>JSON.parse(await db.prepare("SELECT datos FROM programacion_oficial").first("datos")||"null");
 await tick();
 assert.equal(await leer(),null);
 rides.reverse();
 for(let i=0;i<5;i++){reloj+=60000;await tick()}
 assert.equal(peticiones,2);
 const a=await leer();
 assert.equal(a.visibles.length,2);
 const uno=a.visibles.find(r=>r.rideId==="uno");
 assert.notEqual(a.visibles[0].slotIndex,a.visibles[1].slotIndex);
 await db.prepare("INSERT INTO turnos(fecha,destino,slot_index,hora_plan,bus_num,observacion,updated_at) VALUES(?,?,?,?,?,?,?)")
  .bind(a.fecha,uno.destino,uno.slotIndex,uno.horaPlan,"22","nota uno",new Date(reloj).toISOString()).run();
 rides[1].calls[0].departure.scheduled="2026-11-20T11:45:00Z";
 reloj+=300000;await tick();
 const actual=await leer();
 const movido=actual.visibles.find(x=>x.rideId==="uno");
 assert.equal(movido.horaPlan,"08:45");assert.equal(movido.slotIndex,uno.slotIndex);
 assert.equal(actual.visibles.find(x=>x.rideId==="dos").horaPlan,"08:30");
 assert.equal(await db.prepare("SELECT observacion FROM turnos WHERE slot_index=?").bind(movido.slotIndex).first("observacion"),"nota uno");
 rides[1].id=rides[0].id;
 reloj+=300000;await tick();
 assert.deepEqual(await leer(),actual);
});

test("Tablero de Curicó · dos servicios a igual hora muestran estimaciones y registros independientes",async()=>{
 const db=dbs.curico,path="turnos?oficina=curico";
 const {fecha}=await api(path,admin);
 const actualizado=Date.now()-500;
 const reservas=["uno","dos"].map((id,i)=>({rideId:"interno-"+id,destino:"sanf",slotIndex:500000000000+i,horaPlan:"08:30",tipo:"",terminal:""}));
 const visibles=reservas.map((r,i)=>({...r,llegada:null,gps:false,
  salida:{hora:i?"08:40":"08:35",tipo:"ESTIMATED",segundos:i?600:300,actualizado}}));
 const doc={fecha,actualizado,estacion:ESTACIONES.curico.id,visibles,reservas,ausencias:[]};
 await db.batch([db.prepare("UPDATE piloto SET validado=?").bind(actualizado),
  db.prepare("INSERT OR REPLACE INTO programacion_oficial VALUES(1,?,?)").bind(fecha,JSON.stringify(doc))]);
 const tablero=await api(path,admin);
 const rows=tablero.rows.filter(r=>r.oficial);
 assert.deepEqual(rows.map(r=>r.simultanea),["1/2","2/2"]);
 assert.ok(!JSON.stringify(tablero).includes("interno-"));
 for(const [i,r] of rows.entries()){
  assert.equal(tablero.gpsRows.find(t=>t.slotIndex===r.slotIndex).salida.hora,i?"08:40":"08:35");
  await api(path,admin,{accion:"editar",fecha,destino:r.destino,slotIndex:r.slotIndex,cambios:{busNum:i?"33":"22"}});
 }
 assert.deepEqual((await api(path,admin)).rows.filter(r=>r.oficial).map(r=>r.busNum),["22","33"]);
});

test("Intervalo opcional de 10 min · confirma en dos ciclos, evita lecturas repetidas y verifica los índices nuevos",async t=>{
 const db=dbs.santacruz;
 await db.batch([db.prepare("DELETE FROM horarios"),db.prepare("DELETE FROM programacion_oficial"),
  db.prepare("UPDATE piloto SET validado=0,lote=NULL"),db.prepare("DELETE FROM turnos")]);
 let reloj=now+240000,llamadas=0;
 const indices=[];
 const obs={prepare(sql){
  if(/FROM (turnos|horarios) WHERE/.test(sql))indices.push(sql);
  return db.prepare(sql);
 },batch:ss=>db.batch(ss)};
 const env={PILOT_DB:dbs.sanfernando,PILOT_SANTACRUZ:obs,PILOT_GPS_ENABLED:"true",
  GPS_API_KEY:"test-only",PILOT_GPS_MINUTOS:"10",PILOT_GPS_OFICINAS:"santacruz",
  PILOT_AUTO_HORARIOS:"true",PILOT_AUTO_OFICINAS:"santacruz"};
 const rides=[mk("r1","santacruz","Rancagua","RNC")];
 t.mock.method(Date,"now",()=>reloj);
 t.mock.method(globalThis,"fetch",async()=>{llamadas++;return Response.json({rides})});
 const run=(cron="*/2 * * * *")=>gps.scheduled({cron,scheduledTime:reloj},env);
 const leer=async()=>JSON.parse(await db.prepare("SELECT datos FROM programacion_oficial").first("datos")||"null");
 await run("* * * * *");assert.equal(llamadas,0);
 await run();assert.equal(await leer(),null);
 assert.match(await db.prepare("SELECT lote FROM piloto").first("lote"),/^pendiente10:/);
 for(let i=0;i<5;i++){reloj+=120000;await run()}
 assert.equal(llamadas,2);
 const original=await leer();
 assert.equal(original.minutos,10);
 assert.equal(indices.length,4);
 indices.length=0;
 reloj+=600000;await run();
 assert.deepEqual(await leer(),original);
 const r=original.visibles[0];
 await db.prepare("INSERT INTO turnos(fecha,destino,slot_index,hora_plan,bus_num,updated_at) VALUES(?,?,?,?,?,?)")
  .bind(original.fecha,r.destino,r.slotIndex,r.horaPlan,"22",new Date(reloj).toISOString()).run();
 rides[0].calls[0].departure.scheduled="2026-11-20T11:45:00Z";
 reloj+=600000;await run();
 assert.equal((await leer()).visibles[0].slotIndex,r.slotIndex);
 assert.equal((await leer()).visibles[0].horaPlan,"08:45");
 assert.equal(indices.length,0);
 rides.push(mk("r2","santacruz","Rancagua","RNC"));
 reloj+=600000;await run();
 assert.equal(indices.length,2);
 const final=await leer();
 assert.equal(final.visibles.length,2);
 assert.equal(await db.prepare("SELECT bus_num FROM turnos WHERE slot_index=?").bind(r.slotIndex).first("bus_num"),"22");
 assert.notEqual(final.visibles[0].slotIndex,final.visibles[1].slotIndex);
});

test("El tablero respeta la espera de diez minutos y oculta una confirmación vencida",async()=>{
 const path="turnos?oficina=rancagua",db=dbs.rancagua;
 const guardar=ts=>db.prepare("UPDATE piloto SET lote=?").bind("pendiente10:"+ts+":"+"a".repeat(64)).run();
 const ts=Date.now()-540000;
 await guardar(ts);
 try{
  const d=await api(path,admin);
  assert.equal(d.gpsPendiente,ts);
  assert.equal(d.gpsPendienteHasta,ts+720000);
  await guardar(ts-240000);
  assert.equal((await api(path,admin)).gpsPendienteHasta,null);
 }finally{await db.prepare("UPDATE piloto SET lote=NULL").run()}
});

test("Diagnóstico previo a primera carga sin sobrescribir confirmaciones ni exponer datos de servicio",async t=>{
 const db=dbs.curico;
 await db.batch([db.prepare("DELETE FROM programacion_oficial"),db.prepare("UPDATE piloto SET validado=0,lote=NULL")]);
 const env={PILOT_DB:dbs.sanfernando,PILOT_CURICO:db,PILOT_GPS_ENABLED:"true",GPS_API_KEY:"test-only",
  PILOT_GPS_OFICINAS:"curico",PILOT_AUTO_HORARIOS:"true",PILOT_AUTO_OFICINAS:"curico"};
 const reloj=now-120000;
 t.mock.method(Date,"now",()=>reloj);
 const ride=mk("a","curico","Santiago","UNKNOWN");
 t.mock.method(globalThis,"fetch",async()=>Response.json({rides:[ride]}));
 const ejecutar=()=>gps.scheduled({cron:"* * * * *",scheduledTime:reloj},env);
 const leer=()=>db.prepare("SELECT lote FROM piloto").first("lote");
 await ejecutar();
 assert.equal(await leer(),"revision:20-11-2026:terminal");
 const pendiente="pendiente:"+reloj+":"+"a".repeat(64);
 await db.prepare("UPDATE piloto SET lote=?").bind(pendiente).run();
 await ejecutar();
 assert.equal(await leer(),pendiente);
 assert.equal(await db.prepare("SELECT count(*) n FROM programacion_oficial").first("n"),0);
});

test("Jornada especial del 25 de diciembre: dos lecturas completas sustituyen el respaldo y no alteran turnos",async t=>{
 // Simulación aislada del calendario, sin llamadas al proveedor ni horarios reales.
 const db=dbs.sanfernando;
 await db.batch([db.prepare("DELETE FROM horarios"),db.prepare("DELETE FROM programacion_oficial"),
  db.prepare("UPDATE piloto SET validado=0,lote=NULL,pausado_hasta=0"),
  db.prepare("INSERT INTO horarios VALUES('cur',42,'semana','05:30','',''),('cur',43,'semana','07:30','',''),('scrz',44,'semana','08:30','','')")]);
 const env={PILOT_DB:db,PILOT_GPS_ENABLED:"true",GPS_API_KEY:"test-only",
  PILOT_GPS_OFICINAS:"sanfernando",PILOT_AUTO_HORARIOS:"true",PILOT_AUTO_OFICINAS:"sanfernando"};
 let reloj=Date.parse("2026-12-25T03:00:00Z"),peticiones=0;
 const bus=mk("feriado","sanfernando","Curicó","CUR","2026-12-25T12:00:00Z");
 delete bus.calls[0].departure.deviation;
 let respuesta={rides:[bus]};
 t.mock.method(Date,"now",()=>reloj);
 t.mock.method(globalThis,"fetch",async()=>{peticiones++;return Response.json(respuesta)});
 const tick=()=>gps.scheduled({cron:"* * * * *",scheduledTime:reloj},env);
 const leer=async()=>JSON.parse(await db.prepare("SELECT datos FROM programacion_oficial").first("datos")||"null");
 await tick();
 assert.equal(await leer(),null);
 reloj+=300000;await tick();
 const inicial=await leer();
 assert.equal(inicial?.fecha,"25-12-2026");
 assert.equal(inicial.visibles[0].horaPlan,"09:00");
 const slot=inicial.visibles[0].slotIndex;
 assert.notEqual(slot,42);
 assert.equal(peticiones,2);
 await db.prepare("INSERT INTO turnos(fecha,destino,slot_index,hora_plan,bus_num,updated_at) VALUES(?,'cur',?,'09:00','22','prueba')").bind(inicial.fecha,slot).run();
 const avanzar=async()=>{reloj+=600000;await tick()};
 reloj=Date.parse("2026-12-25T03:10:00Z");
 bus.status={deviation:{deviation_class:"CANCELLED"}};
 respuesta={rides:[bus],partial:true};
 await avanzar();
 assert.deepEqual(await leer(),inicial);
 respuesta={rides:[bus]};
 await avanzar();
 assert.equal((await leer()).visibles[0].canceladoGPS,true);
 delete bus.status;
 bus.calls[0].departure.scheduled="2026-12-25T12:20:00Z";
 await avanzar();
 const reactivada=(await leer()).visibles[0];
 assert.equal(reactivada.slotIndex,slot);
 assert.equal(reactivada.horaPlan,"09:20");
 assert.ok(!reactivada.canceladoGPS);
 assert.equal(await db.prepare("SELECT bus_num FROM turnos WHERE fecha=? AND destino='cur' AND slot_index=?").bind(inicial.fecha,slot).first("bus_num"),"22");
 assert.equal(await db.prepare("SELECT COUNT(*) AS n FROM horarios").first("n"),3);
});
