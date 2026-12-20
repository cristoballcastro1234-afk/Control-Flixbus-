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
 let reloj=now;
 t.mock.method(Date,"now",()=>reloj);
 const run=()=>gps.scheduled({},env);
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

test("Configuración de Workers, cinco identificadores D1 únicos y cron de cinco minutos",()=>{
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
 for(const flag of ["PILOT_GPS_ENABLED","PILOT_AUTO_HORARIOS"])assert.ok(gps.includes(flag+' = "false"'));
 for(const lista of ["PILOT_GPS_OFICINAS","PILOT_AUTO_OFICINAS"])assert.ok(gps.includes(lista+' = ""'));
 assert.ok(gps.includes('crons = ["*/5 * * * *"]'));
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
