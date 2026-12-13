// Run from the project root after starting the local application.
import {spawn} from "node:child_process";
import {mkdtemp,readFile,rm,mkdir,writeFile} from "node:fs/promises";
import {existsSync} from "node:fs";
import {tmpdir} from "node:os";
import {join,resolve,sep} from "node:path";
const dir=await mkdtemp(join(tmpdir(),"technoai-smoke-"));
const browser=[process.env.TECHNOAI_TEST_BROWSER,"C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe","C:/Program Files/Google/Chrome/Application/chrome.exe"].find(p=>p&&existsSync(p));
if(!browser)throw new Error("Edge/Chrome not installed");
const appUrl="http://127.0.0.1:"+(process.env.TECHNOAI_WEB_PORT||3000)+"/";
let browserError="";
const child=spawn(browser,["--headless=new","--disable-gpu","--no-first-run","--disable-extensions","--remote-debugging-port=0","--user-data-dir="+dir,"--disable-background-networking","--disable-component-update",appUrl],{stdio:["ignore","ignore","pipe"],windowsHide:true});
child.stderr.on("data",b=>{browserError=(browserError+b.toString()).slice(-2500)});
child.on("error",e=>{browserError=e.message});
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
  const targets=await eventually(async()=>{const r=await fetch(host+"/json/list",{signal:AbortSignal.timeout(2000)}); if(!r.ok)return null;const t=await r.json();return t.some(x=>x.type==="page"&&x.url.startsWith(appUrl))?t:null;},14000);
  const url=targets.find(t=>t.type==="page"&&t.url.startsWith(appUrl)).webSocketDebuggerUrl;
  ws=new WebSocket(url); const slots=new Map(), browserExceptions=[];let seq=0, confirmLeave=false, dialogs=0;
  ws.onmessage=e=>{const m=JSON.parse(e.data);if(m.method==="Page.javascriptDialogOpening"){dialogs++;void call("Page.handleJavaScriptDialog",{accept:confirmLeave}).catch(()=>{});}if(m.method==="Runtime.exceptionThrown")browserExceptions.push(m.params.exceptionDetails.text);if(m.id&&slots.has(m.id)){const r=slots.get(m.id);slots.delete(m.id);m.error?r.reject(m.error):r.resolve(m.result);}};
  await Promise.race([new Promise((ok,no)=>{ws.onopen=ok;ws.onerror=no;}),sleep(6000).then(()=>{throw new Error("CDP websocket failed to connect");})]);
  console.log("Browser smoke: debugger connected");
  const call=(method,params={})=>new Promise((resolve,reject)=>{const id=++seq;const finish=()=>clearTimeout(timer);const timer=setTimeout(()=>{slots.delete(id);reject(new Error("CDP "+method+" timed out"));},5000);slots.set(id,{resolve:v=>{finish();resolve(v)},reject:e=>{finish();reject(e)}});ws.send(JSON.stringify({id,method,params}));});
  const runJS=async(expression)=>{const r=await call("Runtime.evaluate",{expression,returnByValue:true});if(r.exceptionDetails)throw new Error(JSON.stringify(r.exceptionDetails));return r.result.value;};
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
  const third=await runJS("document.querySelectorAll('.ops-edit .orow input.text')[2].value");
  await runJS("document.querySelector('.move-menu button').click()");
  await eventually(()=>runJS("document.querySelector('.ops-edit .orow input.text').value==="+JSON.stringify(third)+"&&document.querySelector('.ops-edit .orow input.num').value==='005'"));
  await checkLayout(1100,800,"step-1100");
  await checkLayout(820,800,"step-820");
  await viewport(1440,900);
  // Маршрут переставлен и не сохранён: программа спрашивает, уходить ли без сохранения. Отвечаем «да».
  await runJS("window.confirm=()=>true");
  await clickText(".side .nav .lbl","Склад инструмента");
  await eventually(()=>visible("Склад инструмента")&&runJS("!!document.querySelector('input[type=search],.search input')"));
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
  console.log("BROWSER_OK: start, project of 4 parts, autopass, stepper 1-8, step 3 proposals and primary button, route reorder menu, 1440/1100/820 px, stock search, machine search, light/dark themes");
} finally {
  if(browserError && process.env.TECHNOAI_TEST_DEBUG==="1")console.log("Headless diagnostics:",browserError);
  ws?.close(); child.kill();
  if(resolve(dir).startsWith(resolve(tmpdir())+sep+"technoai-smoke-")){
    // Only the fresh browser profile created above, never a user's profile.
    try{await rm(dir,{recursive:true,force:true,maxRetries:3,retryDelay:120});}catch{}
  }
}

