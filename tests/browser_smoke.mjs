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
async function eventually(fn,ms=30000){
  const limit=Date.now()+ms; let last;
  while(Date.now()<limit){try{const x=await fn();if(x)return x}catch(e){last=e}await sleep(250)}
  throw new Error("Timeout: "+(last?.message||"condition not met"));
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
  try{await eventually(()=>runJS("document.querySelectorAll('.part-table tbody tr').length===4"),20000);}
  catch(e){console.log("Catalog diagnostics",await runJS("({body:document.body.innerText.slice(0,1000),scripts:[...document.scripts].filter(x=>x.src).length})"),browserExceptions);throw e;}
  await checkLayout(1440,900,"catalog-desktop");
  await checkLayout(390,844,"catalog-mobile");
  await checkLayout(320,800,"catalog-narrow");
  await viewport(1440,900);
  await runJS("Array.from(document.querySelectorAll('.filter-row button')).find(e=>e.textContent.startsWith('В работе')).click();true");
  await eventually(()=>runJS("Array.from(document.querySelectorAll('.filter-row button')).some(e=>e.getAttribute('aria-pressed')==='true'&&e.textContent.startsWith('В работе')) && [...document.querySelectorAll('.part-table tbody tr')].every(e=>e.dataset.phase==='working')"));
  await clickText(".filter-row button","Сбросить");
  await eventually(()=>runJS("document.querySelectorAll('.part-table tbody tr').length===4"));
  await typeValue(".quick-search input","Корпус 2 ВЧ45");
  await eventually(()=>runJS("document.querySelectorAll('.part-table tbody tr').length===1"));
  if(!(await clickText(".row-title","Корпус 2")))throw new Error("Card open failed");
  await eventually(()=>visible("Карточка детали").then(v=>v||visible("Показать чертёж")));
  await clickText(".part-tabs button","Чертёж и факты");
  await eventually(()=>visible("4,1 кг"));
  if(!(await visible("Отливка по чертежу")))throw new Error("Drawing facts are missing");
  await clickText(".part-tabs button","Маршрут");
  await clickText(".operation-actions button","Показать чертёж");
  await eventually(()=>runJS("document.querySelector('.source-drawer')?.open===true"));
  await runJS("document.querySelector('[aria-label=\x22Закрыть источник\x22]').click(); true");
  await eventually(()=>runJS("!document.querySelector('.source-drawer')"));
  await clickText(".card-tools .back","К деталям");
  await eventually(()=>runJS("document.querySelector('.quick-search input')?.value==='Корпус 2 ВЧ45' && document.querySelectorAll('.part-table tbody tr').length===1"));
  await typeValue(".quick-search input","деталь которой нет");
  await eventually(()=>visible("Детали не найдены"));
  await clickText(".empty button","Показать все детали");
  await eventually(()=>runJS("document.querySelectorAll('.part-table tbody tr').length===4"));
  await clickText(".row-title","Вал 1");
  await eventually(()=>runJS("Boolean(document.querySelector('[data-operation=turn]'))"));
  await clickText(".part-tabs button","Чертёж и факты");
  await eventually(()=>visible("40xh8x2x9g"));
  await clickText(".part-tabs button","Маршрут");
  await runJS("document.querySelector('[data-operation=turn]').click();true");
  await eventually(()=>visible("Учебный пример"));
  await checkLayout(1440,900,"operation-desktop");
  await clickText(".operation-detail button","Учебный пример");
  await eventually(async()=>await visible("3,564")&&await visible("4,164"));
  await typeValue("#review label:nth-of-type(2) textarea","Тестовая несохранённая заметка");
  await eventually(()=>visible("Не сохранено"));
  await clickText(".card-tools .back","К деталям");
  await eventually(()=>visible("Тестовая несохранённая заметка").then(v=>v||runJS("document.querySelector('#review label:nth-of-type(2) textarea')?.value==='Тестовая несохранённая заметка'")));
  if(dialogs<1)throw new Error("Missing unsaved-operation confirmation");
  confirmLeave=true;
  await clickText(".card-tools .back","К деталям");
  await eventually(()=>runJS("document.querySelectorAll('.part-table tbody tr').length===4"));
  await viewport(390,844);
  await clickText(".side-nav button","Склад");
  await eventually(()=>visible("Склад инструмента"));
  await typeValue(".search input","шлиц");
  await clickText(".search button","Поиск");
  await eventually(()=>visible("Остаток:"));
  await clickText(".side-nav button","Припуск");
  await eventually(()=>visible("Проверка межоперационного припуска"));
  for (const [i,val] of ["70","70.2","66.1","66.2"].entries())await typeValue(".fields label:nth-child("+(i+1)+") input",val);
  await clickText(".panel button","Проверить");
  await eventually(()=>visible("1,9–2,05 мм"));
  if(!(await sameSize()))throw new Error("Mobile tool page overflows");
  await clickText(".side-nav button","Справочные нормы");
  await eventually(()=>visible("Оценить по картам"));
  await clickText("button","Сверить пример §1.6");
  await eventually(async()=>await visible("93,86")&&await visible("97,26"));
  if(browserExceptions.length)throw new Error("Page exceptions: "+browserExceptions.join(" / "));
  console.log("BROWSER_OK: catalog/search/empty results, 1440/390/320 px, filter persistence, PDF drawer, drawing data, confirmation, Excel, times, stock and allowance");

} finally {
  if(browserError && process.env.TECHNOAI_TEST_DEBUG==="1")console.log("Headless diagnostics:",browserError);
  ws?.close(); child.kill();
  if(resolve(dir).startsWith(resolve(tmpdir())+sep+"technoai-smoke-")){
    // Only the fresh browser profile created above, never a user's profile.
    try{await rm(dir,{recursive:true,force:true,maxRetries:3,retryDelay:120});}catch{}
  }
}
