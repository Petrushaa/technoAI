// Start from the isolated launcher: node Launch-TechnoAI.mjs --browser-test.
import {spawn} from "node:child_process";
import assert from "node:assert/strict";
import {mkdtemp,readFile,rm,mkdir,writeFile} from "node:fs/promises";
import {existsSync,realpathSync} from "node:fs";
import {basename,join,resolve,sep} from "node:path";
import {DEMO_PDF} from "./launch-isolation.mjs";

const work=process.env.TECHNOAI_TEST_WORKSPACE;
const mode=process.env.TECHNOAI_BROWSER_MODE;
const port=Number(process.env.TECHNOAI_WEB_PORT);
if (!work || realpathSync(work)!==realpathSync(process.cwd()) || !basename(work).startsWith("technoai-check-") ||
    process.env.TECHNOAI_REVIEW_DB!==join(work,"data","reviews.sqlite3") ||
    !["demo","kit"].includes(mode) || !Number.isInteger(port) || port<1024 || port>65535) {
  throw new Error("Run the browser test with node Launch-TechnoAI.mjs --browser-test (temporary DB required)");
}
if(typeof WebSocket!=="function") throw new Error("Browser smoke requires Node.js 22+");
const fixture=process.env.TECHNOAI_BROWSER_FIXTURE;
if(mode==="demo" && (fixture!==join(work,"demo",DEMO_PDF) || !existsSync(fixture))) {
  throw new Error("Missing test PDF in the isolated workspace");
}
const browser=[process.env.TECHNOAI_TEST_BROWSER,"C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe",
  "C:/Program Files/Google/Chrome/Application/chrome.exe","/usr/bin/chromium","/usr/bin/google-chrome"].find(p=>p&&existsSync(p));
if(!browser)throw new Error("Edge/Chrome not installed (set TECHNOAI_TEST_BROWSER if installed elsewhere)");
const appUrl="http://127.0.0.1:"+port+"/";
const appOrigin=new URL(appUrl).origin;
const dir=await mkdtemp(join(work,"technoai-smoke-"));
let browserError="";
const child=spawn(browser,["--headless=new","--disable-gpu","--no-first-run","--disable-extensions","--remote-debugging-port=0","--user-data-dir="+dir,"--disable-background-networking","--disable-component-update","about:blank"],{stdio:["ignore","ignore","pipe"],windowsHide:true});
child.stderr.on("data",b=>{browserError=(browserError+b.toString()).slice(-2500)});
child.on("error",e=>{browserError=e.message});
const browserDone=new Promise(done=>{child.once("close",done);child.once("error",done)});
console.log("Browser smoke: starting temporary headless profile");
const sleep=(ms)=>new Promise(resolve=>setTimeout(resolve,ms));
async function eventually(fn,ms=30000){const at=new Error().stack.split("\n")[2];
  const limit=Date.now()+ms; let last;
  while(Date.now()<limit){try{const x=await fn();if(x)return x}catch(e){last=e}await sleep(250)}
  throw new Error("Timeout: "+(last?.message||"condition not met")+" at "+at);
}
let ws;
try{
  const host=await eventually(async()=>{
    const [port]=(await readFile(join(dir,"DevToolsActivePort"),"utf8")).split(/\r?\n/);
    return port&&"http://127.0.0.1:"+port;
  });
  console.log("Browser smoke: debug endpoint discovered");
  const targets=await eventually(async()=>{const r=await fetch(host+"/json/list",{signal:AbortSignal.timeout(2000)}); if(!r.ok)return null;const t=await r.json();return t.some(x=>x.type==="page"&&x.url.startsWith("about:blank"))?t:null;},14000);
  const url=targets.find(t=>t.type==="page"&&t.url.startsWith("about:blank")).webSocketDebuggerUrl;
  ws=new WebSocket(url); const slots=new Map(), browserExceptions=[];let seq=0, confirmLeave=false, dialogs=0;
  ws.onmessage=e=>{const m=JSON.parse(e.data);
    if(m.method==="Fetch.requestPaused"){
      const {requestId,request}=m.params;
      const allowed=new URL(request.url).origin===appOrigin;
      void call(allowed?"Fetch.continueRequest":"Fetch.failRequest",allowed?{requestId}:{requestId,errorReason:"BlockedByClient"}).catch(()=>{});
      return;
    }
if(m.method==="Page.javascriptDialogOpening"){dialogs++;void call("Page.handleJavaScriptDialog",{accept:confirmLeave}).catch(()=>{});}if(m.method==="Runtime.exceptionThrown")browserExceptions.push(m.params.exceptionDetails.text);if(m.id&&slots.has(m.id)){const r=slots.get(m.id);slots.delete(m.id);m.error?r.reject(m.error):r.resolve(m.result);}};
  await Promise.race([new Promise((ok,no)=>{ws.onopen=ok;ws.onerror=no;}),sleep(6000).then(()=>{throw new Error("CDP websocket failed to connect");})]);
  console.log("Browser smoke: debugger connected");
  const call=(method,params={})=>new Promise((resolve,reject)=>{const id=++seq;const finish=()=>clearTimeout(timer);const timer=setTimeout(()=>{slots.delete(id);reject(new Error("CDP "+method+" timed out"));},5000);slots.set(id,{resolve:v=>{finish();resolve(v)},reject:e=>{finish();reject(e)}});ws.send(JSON.stringify({id,method,params}));});
  const runJS=async(expression)=>{const r=await call("Runtime.evaluate",{expression,returnByValue:true});if(r.exceptionDetails)throw new Error(JSON.stringify(r.exceptionDetails));return r.result.value;};
  await call("Fetch.enable",{patterns:[{urlPattern:"http*"}]});
  await call("Runtime.enable");
  await call("Page.enable");
  const viewport=(width,height)=>call("Emulation.setDeviceMetricsOverride",{width,height,deviceScaleFactor:1,mobile:false});
  const visible=(phrase)=>runJS("document.body.innerText.includes("+JSON.stringify(phrase)+")");
  const clickText=(selector,phrase)=>runJS("((q,t)=>{const e=[...document.querySelectorAll(q)].find(b=>b.textContent.trim()===t);if(!e)return false;e.click();return true;})("+JSON.stringify(selector)+","+JSON.stringify(phrase)+")");
  const typeValue=(selector,value)=>runJS("((selector,value)=>{const el=document.querySelector(selector);if(!el)return false;const Proto=el.tagName==='TEXTAREA'?HTMLTextAreaElement:HTMLInputElement;Object.getOwnPropertyDescriptor(Proto.prototype,'value').set.call(el,value);el.dispatchEvent(new Event('input',{bubbles:true}));return true;})("+JSON.stringify(selector)+","+JSON.stringify(value)+")");
  const sameSize=()=>runJS("document.documentElement.scrollWidth<=document.documentElement.clientWidth+1");
  async function checkLayout(width,height,tag){
    await viewport(width,height);
    await eventually(()=>runJS("window.innerWidth==="+width));
    if(!(await sameSize()))throw new Error("Horizontal overflow: "+tag);
    if(process.env.TECHNOAI_QA_IMAGES==="1"){
      await mkdir("runtime",{recursive:true});
      const capture=await call("Page.captureScreenshot",{format:"png",fromSurface:true});
      await writeFile("runtime/workbench-"+tag+".png",Buffer.from(capture.data,"base64"));
    }
  }
  const clickRole=(phrase)=>runJS("(t=>{const e=[...document.querySelectorAll('button,a,[role=button]')].find(b=>b.textContent.trim().includes(t)&&!b.disabled);if(!e)return false;e.click();return true;})("+JSON.stringify(phrase)+")");
  const typeInto=(selector,value)=>runJS("((s,v)=>{const el=document.querySelector(s);if(!el)return false;el.focus();Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value').set.call(el,v);el.dispatchEvent(new Event('input',{bubbles:true}));return true;})("+JSON.stringify(selector)+","+JSON.stringify(value)+")");
  await call("Page.navigate",{url:appUrl});
  await checkLayout(1440,900,"start");
  if(mode==="demo"){
    // Real UI on a fresh profile and empty catalog: upload the bundled synthetic PDF.
    await eventually(()=>visible("Новый проект"));
    assert.equal(await visible("Открыть комплект задания"),false);
    assert.equal(await runJS("document.querySelector('.start-create button').disabled"),true);
    const {root}=await call("DOM.getDocument");
    const {nodeId}=await call("DOM.querySelector",{nodeId:root.nodeId,selector:"input[type=file]"});
    assert.ok(nodeId,"No file input on the start screen");
    await call("DOM.setFileInputFiles",{nodeId,files:[fixture]});
    await eventually(()=>visible(DEMO_PDF));
    assert.equal(await clickRole("Создать проект"),true);
    await eventually(()=>visible("Рассчитать черновики по всем деталям"));
    assert.equal(await clickRole("Рассчитать черновики по всем деталям"),true);
    await eventually(()=>visible("Пересчитать черновики"),60000);

    const get=async path=>{
      const response=await fetch(appUrl+"backend/"+path,{signal:AbortSignal.timeout(6000)});
      assert.ok(response.ok,path+" response "+response.status);
      return response.json();
    };
    const projects=await get("ws/projects");
    assert.equal(projects.length,1,"Expected one project in a fresh test database");
    const overview=await get("ws/projects/"+encodeURIComponent(projects[0].id));
    assert.equal(overview.parts.length,1);
    assert.equal(overview.parts[0].steps.length,8);
    assert.ok(overview.files.some(file=>file.name===DEMO_PDF && file.role==="Чертёж"));

    const xlsx=await fetch(appUrl+"backend/ws/projects/"+encodeURIComponent(projects[0].id)+"/export/summary.xlsx",
      {signal:AbortSignal.timeout(6000)});
    assert.ok(xlsx.ok,"Project XLSX response "+xlsx.status);
    assert.equal(Buffer.from(await xlsx.arrayBuffer()).subarray(0,2).toString(),"PK");
    await call("Page.reload");
    await eventually(()=>visible("Пересчитать черновики"));
    await eventually(()=>runJS("!!document.querySelector('.partnav .lbl')"));
    await runJS("document.querySelector('.partnav .lbl').click()");
    await eventually(()=>runJS("document.querySelectorAll('.stepper li').length===8"));
    await checkLayout(820,800,"demo-step");
    assert.deepEqual(browserExceptions,[]);
    console.log("BROWSER_OK: empty catalog, PDF upload, persisted project, eight stages, recalculation, XLSX, 1440/820 px");
  } else {
  // Новый проект из комплекта: 4 детали, автопроход, шаги, склад и оборудование.
  await eventually(()=>visible("Открыть комплект задания"));
  await clickRole("Открыть комплект задания");
  await eventually(()=>visible("Рассчитать черновики по всем деталям"));
  for(const part of ["Вал 1","Вал 2","Корпус 1","Корпус 2"]) if(!(await visible(part)))throw new Error("Part missing: "+part);
  await clickRole("Рассчитать черновики по всем деталям");
  await eventually(()=>visible("Пересчитать черновики"),60000);
  await eventually(()=>runJS("document.querySelectorAll('.stages .stepper li').length===8&&document.querySelectorAll('.stage-parts .sp-row').length===4"));
  await clickText(".partnav .lbl","Вал 1");
  await eventually(()=>runJS("document.querySelectorAll('.stepper li').length===8"));
  await runJS("[...document.querySelectorAll('.stepper button')].find(b=>b.textContent.includes('Оборудование')).click()");
  await eventually(()=>visible("Почему выбрала программа"));
  if(!(await visible("Подтвердить этап"))&&!(await visible("Сверить готовые поля")))throw new Error("Primary step button not shown");
  if(!(await runJS("document.querySelector('.stepper li.cur')?.textContent.includes('Этап 3')")))throw new Error("Current stage not marked");
  await checkLayout(1440,900,"step");
  await runJS("[...document.querySelectorAll('.stepper button')].find(b=>b.textContent.includes('Этап 2')).click()");
  await eventually(()=>runJS("document.querySelectorAll('.ops-edit .grip').length>2"));
  if(await runJS("!!document.querySelector('.strip')"))throw new Error("Duplicate step strip is back");
  const pointer=type=>runJS("(()=>{const g=document.querySelectorAll('.ops-edit .grip')[2];g.dispatchEvent(new PointerEvent('"+type+"',{bubbles:true,pointerId:1,button:0,clientX:5,clientY:5}));return true})()");
  await pointer("pointerdown"); await sleep(50); await pointer("pointerup");
  await eventually(()=>runJS("!!document.querySelector('.move-menu')"));
  const original=await runJS("[...document.querySelectorAll('.ops-edit .orow input.text')].map(e=>e.value)");
  const third=original[2];
  await runJS("document.querySelector('.move-menu button').click()");
  await eventually(()=>runJS("document.querySelector('.ops-edit .orow input.text').value==="+JSON.stringify(third)+"&&document.querySelector('.ops-edit .orow input.num').value==='005'"));
  await checkLayout(1100,800,"step-1100");
  await checkLayout(820,800,"step-820");
  await viewport(1440,900);
  // При повторном выборе того же этапа отказ от изменений должен восстановить сохранённый маршрут.
  await runJS("[...document.querySelectorAll('.stepper button')].find(b=>b.textContent.includes('Этап 2')).click()");
  await eventually(()=>runJS("!!document.querySelector('dialog[open]')"));
  await clickText("dialog button","Перейти без сохранения");
  await eventually(()=>runJS("JSON.stringify([...document.querySelectorAll('.ops-edit .orow input.text')].map(e=>e.value))==="+JSON.stringify(JSON.stringify(original))));
  await typeInto(".ops-edit .orow input.text","Несохранённое название для проверки");
  await eventually(()=>visible("Маршрут изменён и ещё не сохранён"));
  await clickText(".side .nav .lbl","Склад инструмента");
  await eventually(()=>runJS("!!document.querySelector('dialog[open]')"));
  await clickText("dialog button","Перейти без сохранения");
  await eventually(()=>runJS("!!document.querySelector('input[type=search],.search input')"));
  await typeInto(".search input","метчик m12");
  await eventually(()=>runJS("/Найдено\\s*\\d+/.test(document.body.innerText)&&document.body.innerText.includes('МЕТЧИК')"));
  await clickText(".side .nav .lbl","Оборудование");
  await eventually(()=>runJS("document.querySelector('.part-head h1')?.textContent.includes('Оборудование предприятия')"));
  await typeInto(".search input","16к20");
  await eventually(()=>visible("16К20"));
  for(const theme of ["Светлая","Тёмная"]){
    await clickRole(theme);
    const want=theme==="Светлая"?"light":"dark";
    await eventually(()=>runJS("document.documentElement.dataset.theme==="+JSON.stringify(want)));
  }
  if(browserExceptions.length)throw new Error("Page exceptions: "+browserExceptions.join(" / "));
  console.log("BROWSER_OK: start, project of 4 parts, autopass, stepper 1-8, step 3 proposals and primary button, route reorder/discard, 1440/1100/820 px, stock search, machine search, light/dark themes");
  }
} finally {
  if(browserError && process.env.TECHNOAI_TEST_DEBUG==="1")console.log("Headless diagnostics:",browserError);
  if(ws?.readyState===WebSocket.OPEN){
    try{ws.send(JSON.stringify({id:Number.MAX_SAFE_INTEGER,method:"Browser.close"}));}catch{}
  }
  await Promise.race([browserDone,sleep(1000)]);
  if(child.exitCode===null && child.signalCode===null && child.pid && process.platform==="win32"){
    await new Promise(resolve=>{
      const killer=spawn("taskkill.exe",["/PID",String(child.pid),"/T","/F"],{stdio:"ignore",windowsHide:true});
      killer.once("error",resolve);killer.once("close",resolve);
    });
  }
  if(child.exitCode===null && child.signalCode===null)child.kill();
  ws?.close();
  await Promise.race([browserDone,sleep(1000)]);
  if(resolve(dir).startsWith(resolve(work)+sep+"technoai-smoke-"))
    await rm(dir,{recursive:true,force:true,maxRetries:5,retryDelay:200});
}
