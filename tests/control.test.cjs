const test=require("node:test"),assert=require("node:assert/strict"),fs=require("node:fs"),vm=require("node:vm");
const {DatabaseSync}=require("node:sqlite");
const js=fs.readFileSync("public/js/tablero.js","utf8");
test("El JS del tablero es sintácticamente válido",()=>{new vm.Script(js)});
test("Estados, hora de Chile y diferencia de minutos",()=>{
 const fragment=js.slice(0,js.indexOf('$("formNota").addEventListener'));
 const ctx=vm.createContext({Intl,Date,Map,Set,console,matchMedia:()=>({matches:true})});
 const checks=vm.runInContext(fragment+'\n({min:minutes("05:35"),bad:minutes("25:10"),lag:delay({horaPlan:"09:35",horaReal:"09:47"}),cancel:estado({cancelado:true}),removed:estado({eliminado:true}),out:estado({horaReal:"09:47"}),fecha:fechaChile(new Date("2026-11-22T03:10:00Z"))})',ctx);
 assert.equal(checks.min,335);assert.equal(checks.bad,null);assert.equal(checks.lag,12);assert.equal(checks.cancel,"cancelado");assert.equal(checks.removed,"eliminado");assert.equal(checks.out,"despachado");assert.equal(checks.fecha,"22-11-2026");
});
test("Tablero · distingue la última consulta, el cálculo de FlixBus y la salida del operador",()=>{
 const fragment=js.slice(0,js.indexOf('$("formNota").addEventListener'));
 const reloj=Date.parse("2026-12-23T15:45:00Z");
 const ctx=vm.createContext({Intl,Date:class extends Date{static now(){return reloj}},Map,Set,console,matchMedia:()=>({matches:true})});
 const ver=vm.runInContext(fragment+`
  fecha="23-12-2026";
  const r={destino:"cur",slotIndex:42,horaPlan:"12:35",oficial:true,horaReal:""};
  const g={...r,gps:true,salida:{tipo:"ESTIMATED",hora:"12:52",segundos:1043,actualizado:Date.parse("2026-12-23T15:15:24Z")}};
  g.llegada={...g.salida,segundos:1343};
  gpsSnapshot={fecha,actualizado:Date.now(),rows:[g]};
  const dato=()=>gpsVigente()?gpsIndex(gpsSnapshot.rows).get(gpsKey(r)):null;
  const texto=partesGPS(r,dato()),etiqueta=avisoSinSalida(r,dato().salida);
  const otra=gpsIndex(gpsSnapshot.rows).get(gpsKey({...r,slotIndex:43}));
  const confirmado=avisoSinSalida(r,{...g.salida,tipo:"ACTUAL"});
  const marcada=partesGPS({...r,horaReal:"12:55"},g);
  const fraccion=partesGPS({...r,horaPlan:"12:49"},{salida:{tipo:"ESTIMATED",hora:"13:15",segundos:1590}});
  gpsSnapshot.actualizado-=600000;
  ({texto,etiqueta,otra,confirmado,marcada,fraccion,real:r.horaReal,vencido:partesGPS(r,dato()),local:avisoSinSalida(r,dato()?.salida)})
 `,ctx);
 assert.equal(ver.texto.estimada,"Salida estimada 12:52 (+17 min)");
 assert.equal(ver.texto.detalle," · Llegada estimada 12:52 (+22 min)");
 assert.equal(ver.etiqueta,"Estimada 12:52");
 assert.equal(ver.otra,undefined);
 assert.equal(ver.confirmado,"Falta marcar salida");
 assert.equal(ver.marcada,null);
 assert.equal(ver.fraccion.estimada,"Salida estimada 13:15 (+26 min)");
 assert.equal(ver.fraccion.detalle,"");
 assert.equal(ver.real,"");
 assert.equal(ver.vencido.estimada,undefined);
 assert.match(ver.vencido.detalle,/Sin estimación reciente/);
 assert.equal(ver.local,"10 min sin marcar");
});
test("Migraciones SQLite, semilla de 86 horarios y auditoría diaria",()=>{
 const db=new DatabaseSync(":memory:");
 try{
 for(const f of fs.readdirSync("migrations").filter(x=>x.endsWith(".sql")&&!x.startsWith("0007")).sort())db.exec(fs.readFileSync("migrations/"+f,"utf8"));
 assert.equal(db.prepare("SELECT COUNT(*) n FROM horarios WHERE grupo='semana'").get().n,86);
 assert.equal(db.prepare("SELECT COUNT(*) n FROM horarios WHERE grupo='domingo'").get().n,0);
 db.prepare("INSERT INTO horarios VALUES('stgo',999,'domingo','08:00','directo','sur')").run();
 assert.equal(db.prepare("SELECT COUNT(*) n FROM horarios WHERE grupo='domingo'").get().n,1);
 db.prepare("DELETE FROM horarios WHERE destino='stgo' AND slot_index=999").run();
 const insert=db.prepare("INSERT INTO turnos(fecha,destino,slot_index,hora_plan,updated_at,updated_by) VALUES(?,?,?,?,?,?)");
 insert.run("21-11-2026","stgo",0,"05:35","2026-11-21T12:00:00Z","operador1");
 insert.run("22-11-2026","stgo",1,"08:00","2026-11-22T12:00:00Z","operador2");
 db.prepare("UPDATE turnos SET bus_num='123',updated_by='operador2' WHERE fecha='22-11-2026'").run();
 const events=db.prepare("SELECT * FROM actividad_dia WHERE fecha='22-11-2026' ORDER BY id").all();
 assert.equal(events.length,2);assert.equal(JSON.parse(events[1].anterior).busNum,"");assert.equal(JSON.parse(events[1].nuevo).busNum,"123");assert.equal(events[1].usuario,"operador2");
 for(const table of ["turnos","actividad_dia"])db.prepare("DELETE FROM "+table+" WHERE (substr(fecha,7,4)||substr(fecha,4,2)||substr(fecha,1,2)) < ?").run("20261122");
 assert.equal(db.prepare("SELECT COUNT(*) n FROM turnos").get().n,1);assert.equal(db.prepare("SELECT COUNT(*) n FROM actividad_dia").get().n,2);
 }finally{db.close()}
});

test("Revisión ligera: lectura sin cambios y cambios atómicos de turnos y horarios",()=>{
 const db=new DatabaseSync(":memory:");
 try{
 for(const f of fs.readdirSync("migrations").filter(x=>x.endsWith(".sql")).sort())db.exec(fs.readFileSync("migrations/"+f,"utf8"));
 const rev=()=>db.prepare("SELECT revision FROM sync_estado WHERE id=1").get().revision;
 const initial=rev();assert.equal(rev(),initial);
 db.prepare("INSERT INTO turnos(fecha,destino,slot_index,hora_plan,updated_at,updated_by) VALUES('22-11-2026','stgo',0,'05:35','2026-11-22T12:00:00Z','operador')").run();
 assert.equal(rev(),initial+1);
 db.prepare("UPDATE turnos SET bus_num='123'").run();assert.equal(rev(),initial+2);
 db.prepare("UPDATE horarios SET tipo='directo' WHERE destino='stgo' AND slot_index=0").run();assert.equal(rev(),initial+3);
 db.prepare("DELETE FROM turnos WHERE fecha='22-11-2026'").run();assert.equal(rev(),initial+4);
 db.prepare("UPDATE sync_estado SET limpieza='22-11-2026' WHERE id=1").run();assert.equal(rev(),initial+4);
 }finally{db.close()}
});

test("Programación de domingo y metadatos fijos",()=>{
 const db=new DatabaseSync(":memory:");try{
 for(const f of fs.readdirSync("migrations").filter(x=>x.endsWith(".sql")).sort())db.exec(fs.readFileSync("migrations/"+f,"utf8"));
 const count=(destino)=>db.prepare("SELECT count(*) n FROM horarios WHERE grupo='domingo' AND destino=?").get(destino).n;
 assert.equal(count("stgo"),39);assert.equal(count("cur"),30);assert.equal(count("scrz"),5);
 assert.equal(db.prepare("SELECT count(*) n FROM horarios WHERE grupo='semana' AND destino='stgo' AND terminal='san-borja'").get().n,4);
 assert.equal(db.prepare("SELECT count(*) n FROM horarios WHERE grupo='semana' AND destino='stgo' AND tipo='indirecto'").get().n,6);
 db.exec(fs.readFileSync("migrations/0007_horarios_operativos.sql","utf8"));assert.equal(count("stgo"),39);
 }finally{db.close()}
});

test("Móvil: mueve al historial la salida real confirmada y PC conserva todo",()=>{
 const fragment=js.slice(0,js.indexOf('$("formNota").addEventListener'));
 const ctx=vm.createContext({Intl,Date,Map,Set,console,matchMedia:()=>({matches:true})});
 const checks=vm.runInContext(fragment+`
 const r={destino:"stgo",slotIndex:1,busNum:"123",horaLlegada:"08:00",horaReal:"08:05",eliminado:false};
 const falta={...r,horaReal:""};
 const a=salidaConfirmada(falta),c=historialVisible(r);
 serverRows.set(key(r),r);
 const b=salidaConfirmada(r),d=historialVisible(r);
 anteriores=true;const e=historialVisible(r);
 serverRows.set(key(r),falta);const f=historialVisible(r);
 mobile.matches=false;const g=historialVisible(r),h=historialVisible(falta);
 ({a,b,c,d,e,f,g,h})
 `,ctx);
 assert.equal(checks.a,false);assert.equal(checks.b,true);assert.equal(checks.c,true);assert.equal(checks.d,false);assert.equal(checks.e,true);assert.equal(checks.f,false);assert.equal(checks.g,true);assert.equal(checks.h,true);
});

test("La salida sin máquina espera la confirmación del servidor y se puede corregir",()=>{
 const ctx=vm.createContext({Intl,Date,Map,Set,console,matchMedia:()=>({matches:true})});
 const fragment=js.slice(0,js.indexOf('$("formNota").addEventListener'));
 const estados=vm.runInContext(fragment+`
 const r={destino:"stgo",slotIndex:22,busNum:"",horaLlegada:"13:59",horaReal:""};
 serverRows.set(key(r),r);
 const visibles=[historialVisible(r)];
 const marcado={...r,horaReal:"14:10"};
 jobs.push(marcado);visibles.push(historialVisible(marcado));
 serverRows.set(key(r),marcado);visibles.push(historialVisible(marcado));
 jobs.shift();visibles.push(historialVisible(marcado));
 anteriores=true;visibles.push(historialVisible(marcado));
 serverRows.set(key(r),r);visibles.push(historialVisible(r));
 anteriores=false;visibles.push(historialVisible(r));
 mobile.matches=false;visibles.push(historialVisible(marcado));
 visibles
 `,ctx);
 assert.deepEqual(Array.from(estados),[true,true,true,false,true,false,true,true]);
});

test("Todos en móvil ordena las salidas de distintos destinos por hora",()=>{
 const fragment=js.slice(0,js.indexOf('$("formNota").addEventListener'));
 const ctx=vm.createContext({Intl,Date,Map,Set,console,matchMedia:()=>({matches:true})});
 const checks=vm.runInContext(fragment+`
 const r=[{destino:"stgo",horaPlan:"14:00",slotIndex:19},{destino:"cur",horaPlan:"14:10",slotIndex:10},{destino:"scrz",horaPlan:"15:49",slotIndex:6},{destino:"stgo",horaPlan:"9:35",slotIndex:11}];
 const sorted=ordenarServicios(r);
 const all=filasDelGrupo(sorted,"todos").map(x=>x.horaPlan).join(",");
 const cur=filasDelGrupo(sorted,"cur").map(x=>x.horaPlan).join(",");
 const mobileAll=listaMovil();prefiereColumnas=true;const mobileSelected=listaMovil();
 prefiereColumnas=false;printing=true;const printAll=listaMovil();printing=false;mobile.matches=false;const pc=listaMovil();
 ({all,cur,mobileAll,mobileSelected,printAll,pc})
 `,ctx);
 assert.equal(checks.all,"9:35,14:00,14:10,15:49");assert.equal(checks.cur,"14:10");
 assert.equal(checks.mobileAll,true);assert.equal(checks.mobileSelected,false);assert.equal(checks.printAll,false);assert.equal(checks.pc,false);
});

test("Recorrido y terminal se distinguen por separado en las cinco oficinas",()=>{
 const fragment=js.slice(0,js.indexOf('$("formNota").addEventListener'));
 const ctx=vm.createContext({Intl,Date,Map,Set,console,matchMedia:()=>({matches:false})});
 const {ruta,buscar}=vm.runInContext(fragment+`
  ({ruta:(o,r)=>{oficinaActual=o;return datosRuta(r)},
    buscar:(q,r)=>{search=q;return buscarRegistro(r)}})
 `,ctx);
 const directo={oficial:true,destino:"stgo",terminal:"san-borja",tipo:"directo",via:[]};
 const via={...directo,tipo:"indirecto",terminal:"sur",via:["San Fernando","Terminal de Rancagua"]};
 for(const o of ["sanfernando","santiago","curico","rancagua","santacruz"]){
  assert.deepEqual({...ruta(o,directo)},{tipo:"directo",terminal:"san-borja",detalle:""});
  assert.deepEqual({...ruta(o,via)},{tipo:"indirecto",terminal:"sur",detalle:"San Fernando – Rancagua Terminal"});
  assert.equal(buscar("directo",via),false);
  assert.equal(buscar("Indirecto",via),true);
  assert.equal(buscar("San Borjas",directo),true);
  assert.equal(buscar("Rancagua",via),true);
  assert.equal(buscar("Terminal de Rancagua",via),true);
  assert.equal(buscar("Rancagua Terminal",via),true);
  assert.equal(ruta(o,{...via,via:[],oficial:false}).detalle,"Paradas sin confirmar");
 }
 assert.equal(ruta("curico",{...via,via:["San Fernando"]}).detalle,"San Fernando");
 assert.equal(ruta("sanfernando",{...via,via:["Terminal de Rancagua"]}).detalle,"Rancagua Terminal");
 assert.equal(ruta("santiago",{destino:"cur",via:[...via.via].reverse()}).detalle,"Rancagua Terminal – San Fernando");
 assert.equal(ruta("curico",{...via,via:[]}).detalle,"Paradas sin confirmar");
 assert.equal(ruta("santacruz",{destino:"stgo",manual:true}).detalle,"Terminal sin confirmar");
 assert.deepEqual({...ruta("santiago",{destino:"cur",via:["San Fernando"]})},
  {tipo:"indirecto",terminal:"",detalle:"San Fernando"});
 assert.equal(ruta("santiago",{destino:"cur",oficial:true,via:[]}).tipo,"");
});

test("Guía PC: resumen y registros pendientes sin ocultar despachos",()=>{
 const fragment=js.slice(0,js.indexOf('$("formNota").addEventListener'));
 const ctx=vm.createContext({Intl,Date,Map,Set,console,matchMedia:()=>({matches:false})});
 const result=vm.runInContext(fragment+`
 const r={destino:"stgo",slotIndex:1,busNum:"123",horaLlegada:"08:00",horaReal:"08:05"};
 const rows=[r,{...r,horaReal:""},{...r,cancelado:true,horaReal:""},{...r,eliminado:true},{...r,busNum:""}];
 ({summary:resumenDestino(rows),pending:rows.map(pendienteRegistro),allVisible:rows.slice(0,3).every(historialVisible),pc:!listaMovil()&&!columnasTelefono()&&destinosPanel().length===3})
 `,ctx);
 assert.equal(JSON.stringify(result.summary),JSON.stringify({total:4,sinSalida:1,despachados:2,cancelados:1}));
 assert.equal(JSON.stringify(result.pending),JSON.stringify([false,true,false,false,false]));
 assert.equal(result.allVisible,true);assert.equal(result.pc,true);
});

test("Cancelados confirmados pasan a salidas anteriores solo en móvil y se pueden reactivar",()=>{
 const fragment=js.slice(0,js.indexOf('$("formNota").addEventListener'));
 const ctx=vm.createContext({Intl,Date,Map,Set,console,matchMedia:()=>({matches:true})});
 const result=vm.runInContext(fragment+`
const r={destino:"stgo",slotIndex:1,busNum:"",horaLlegada:"",horaReal:"",eliminado:false,cancelado:false};const k=key(r);
serverRows.set(k,r);
const pendiente=historialVisible(r);
const esperando=historialVisible({...r,cancelado:true});
serverRows.set(k,{...r,cancelado:true});const cancelado=historialVisible({...r,cancelado:true});
anteriores=true;const anterior=historialVisible({...r,cancelado:true});
serverRows.set(k,r);const reactivado=historialVisible(r);
anteriores=false;const vuelve=historialVisible(r);
mobile.matches=false;const pc=historialVisible({...r,cancelado:true});
({pendiente,esperando,cancelado,anterior,reactivado,vuelve,pc,interval:schedulePoll.toString().includes("12000")});
`,ctx);
 assert.equal(JSON.stringify(result),JSON.stringify({pendiente:true,esperando:true,cancelado:false,anterior:true,reactivado:false,vuelve:true,pc:true,interval:true}));
});

test("Una lectura anterior al guardado de una llegada no repite el envío ni desconecta el tablero",async()=>{
 const fragment=js.slice(0,js.indexOf('$("formNota").addEventListener'));
 const ctx=vm.createContext({Intl,Date,Map,Set,console,document:{hidden:false},matchMedia:()=>({matches:false})});
 const result=await vm.runInContext(fragment+`
 ;(async()=>{
  fecha=fechaChile(official());loaded=online=true;revision=10;
  usuarioActual="operador";oficinaActual="sanfernando";
  const fila={destino:"cur",slotIndex:42,oficial:true,horaPlan:"12:35",horaLlegada:""};
  serverRows.set(key(fila),fila);
  jobs.push({accion:"editar",fecha,destino:fila.destino,slotIndex:fila.slotIndex,cambios:{horaLlegada:"12:45"}});
  let responder,envios=0,relecturas=0;
  render=conexion=()=>{};
  requestRefresh=()=>{relecturas++};
  api=async (url,body)=>{
   if(body){envios++;return {ok:true}}
   return new Promise(resolve=>{responder=resolve});
  };
  const lectura=refresh();
  await pump();
  responder({fecha,now:Date.now(),revision:10,sinCambios:true,usuario:usuarioActual,oficina:oficinaActual});
  await lectura;
  return {online,failed,llegada:serverRows.get(key(fila)).horaLlegada,pendientes:jobs.length,envios,relecturas};
 })()
 `,ctx);
 assert.deepEqual({...result},{online:true,failed:"",llegada:"12:45",pendientes:0,envios:1,relecturas:1});
});
