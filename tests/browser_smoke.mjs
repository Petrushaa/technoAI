// Start from the isolated launcher: node Launch-TechnoAI.mjs --browser-test.
import {spawn} from "node:child_process";
import assert from "node:assert/strict";
import {inflateRawSync} from "node:zlib";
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
  let holdProjectList=mode==="demo", heldProjectList=null, rejectUpload=false, uploadRequests=0, rejectFiles=false, mockedFiles=null;
  let externalStepRequests=0, stepReadFault="", heldStepReads=[];
  let faultCatalog="", heldCatalog=null;
  const testResponse=(requestId,responseCode,json)=>call("Fetch.fulfillRequest",{requestId,responseCode,
    responseHeaders:[{name:"Content-Type",value:"application/json"}],body:Buffer.from(JSON.stringify(json)).toString("base64")});
  const testFailure=(requestId,detail)=>testResponse(requestId,503,{detail});
  ws.onmessage=e=>{const m=JSON.parse(e.data);
    if(m.method==="Fetch.requestPaused"){
      const {requestId,request}=m.params;
      const url=new URL(request.url);
      const allowed=url.origin===appOrigin;
      if(allowed && request.method==="POST" && /\/(drawing-vision|ai-draft|agent-ask)$/.test(url.pathname)){
        externalStepRequests++;void call("Fetch.failRequest",{requestId,errorReason:"BlockedByClient"}).catch(()=>{});return;
      }
      if(allowed && request.method==="GET" && url.pathname.includes("/parts/") && url.pathname.endsWith("/steps/3")){
        if(stepReadFault==="fail"){stepReadFault="";void testFailure(requestId,"Проверка чтения этапа.").catch(()=>{});return;}
        if(stepReadFault==="hold"){heldStepReads.push(requestId);return;}
      }
      if(allowed && request.method==="GET" && url.pathname==="/backend/plant/stock" && faultCatalog){
        const fault=faultCatalog;faultCatalog="";
        if(fault==="hold"){heldCatalog=requestId;return;}
        void testFailure(requestId,"Проверка чтения каталога.").catch(()=>{});return;
      }
      if(allowed && url.pathname==="/backend/ws/projects" && request.method==="GET" && holdProjectList){
        holdProjectList=false;heldProjectList=requestId;return;
      }
      if(allowed && url.pathname.split("/").length===6 && url.pathname.startsWith("/backend/ws/projects/") &&
          url.pathname.endsWith("/files") && request.method==="GET"){
        if(rejectFiles){rejectFiles=false;void testFailure(requestId,"Проверка чтения файлов.").catch(()=>{});return;}
        if(mockedFiles){const payload=mockedFiles;mockedFiles=null;void testResponse(requestId,200,payload).catch(()=>{});return;}
      }
      if(allowed && url.pathname==="/backend/ws/projects/upload" && request.method==="POST"){
        uploadRequests++;
        if(rejectUpload){rejectUpload=false;void testFailure(requestId,"Проверка: сервер временно недоступен.").catch(()=>{});return;}
      }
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
  const openStage=n=>runJS("(()=>{const picker=document.querySelector('.stage-picker');if(!picker)return false;if(!picker.open)picker.querySelector('summary').click();const button=picker.querySelector('[data-stage=\""+n+"\"]');if(!button)return false;button.click();return true})()");
  const currentStage=n=>runJS("document.querySelector('.stage-picker [aria-current=step]')?.dataset.stage==='"+n+"'");
  const workspaceFits=()=>runJS("(()=>{const v=document.querySelector('.view');return v.scrollWidth<=v.clientWidth+1})()");
  async function checkCatalog(width,height,tag){
    await checkLayout(width,height,tag);
    assert.ok(await workspaceFits(),"Only the table may scroll horizontally at "+width+" in "+tag);
    assert.ok(await runJS("(()=>{const el=document.querySelector('.catalog-table');return el?.getAttribute('role')==='region'&&el.tabIndex===0})()"));
    if(width<=390){
      assert.ok(await runJS("(()=>{const el=document.querySelector('.catalog-table');el.focus();el.scrollLeft=100;return document.activeElement===el&&el.scrollLeft>0&&getComputedStyle(el).overflowX==='auto'})()"),"The table has a usable keyboard-focusable scroll area");
    }
  }
  async function checkRelease(){
    await clickText(".side .nav .lbl","Сводная Тшт и Тпз");
    await eventually(()=>runJS("document.querySelector('.release-status .st')?.textContent==='Черновик'"));
    assert.equal(await visible("Документы требуют проверки технологом."),true);
    const links=await runJS("[...document.querySelectorAll('.work-release a[download]')].map(a=>a.href)");
    assert.ok(links.length>=2);
    assert.ok(new URL(links[0]).pathname.endsWith("/export/summary.xlsx"));
    assert.ok(new URL(links[1]).pathname.endsWith("/export.xlsx"));
    for(const url of links.slice(0,2)){
      const response=await fetch(url,{signal:AbortSignal.timeout(6000)});
      assert.ok(response.ok);
      const bytes=Buffer.from(await response.arrayBuffer());
      assert.equal(bytes.subarray(0,2).toString(),"PK");
      let sheet=null;
      for(let pos=0;pos+30<=bytes.length&&bytes.readUInt32LE(pos)===0x04034b50;){
        const size=bytes.readUInt32LE(pos+18), nameLen=bytes.readUInt16LE(pos+26), extra=bytes.readUInt16LE(pos+28);
        const name=bytes.subarray(pos+30,pos+30+nameLen).toString();
        const data=pos+30+nameLen+extra;
        if(name==="xl/worksheets/sheet1.xml"){sheet=inflateRawSync(bytes.subarray(data,data+size)).toString();break;}
        pos=data+size;
      }
      assert.match(sheet??"",/ЧЕРНОВИК, требует проверки технологом/,"UI readiness matches actual XLSX status");
    }
    await checkLayout(320,800,"release-phone");
    assert.ok(await workspaceFits());
    await viewport(1440,900);
    await eventually(()=>runJS("innerWidth===1440"));
  }
  await call("Page.navigate",{url:appUrl});
  await checkLayout(1440,900,"start");
  if(mode==="demo"){
    // Real UI on a fresh profile and empty catalog: upload the bundled synthetic PDF.
    await eventually(()=>runJS("document.querySelector('#start-order-title')?.textContent==='Новый заказ'"));
    await eventually(()=>runJS("document.querySelector('.start-top img.brand-mark')?.naturalWidth===48"));
    assert.equal(await runJS("document.querySelector('link[rel=icon]')?.getAttribute('href')"),"/technoai-mark.svg");
    await eventually(()=>heldProjectList);
    await eventually(()=>visible("Загружаю проекты"));
    await testFailure(heldProjectList,"Проверка списка");
    await eventually(()=>visible("Не удалось загрузить список проектов."));
    assert.equal(await clickRole("Повторить"),true);
    await eventually(()=>visible("Сохранённых проектов пока нет."));
    assert.equal(await visible("Открыть комплект задания"),false);
    async function checkStart(width,height,tag){
      await checkLayout(width,height,tag);
      assert.equal(await runJS("(()=>{const shell=document.querySelector('.start-shell');const button=[...document.querySelectorAll('button')].find(b=>b.textContent.trim()==='Выбрать файлы');const r=button?.getBoundingClientRect();return shell.scrollWidth<=shell.clientWidth+1&&r?.width>0&&r.top>=0&&r.bottom<=innerHeight})()"),true,"Upload action must fit at "+width);
    }
    await checkStart(1440,900,"start-desktop");
    await checkStart(1024,768,"start-1024");
    await checkStart(820,800,"start-820");
    await checkStart(390,640,"start-phone");
    assert.equal(await clickRole("К проектам"),true);
    assert.equal(await runJS("document.activeElement?.id==='start-projects'"),true);
    await runJS("document.querySelector('.start-shell').scrollTop=0");
    await checkStart(320,600,"start-320");
    assert.ok(await runJS("(()=>{const button=document.querySelector('.start-top button[aria-label=\"Тёмная тема\"]');button.focus();return document.activeElement===button})()"));
    await call("Input.dispatchKeyEvent",{type:"keyDown",key:" ",code:"Space",windowsVirtualKeyCode:32,text:" "});
    await call("Input.dispatchKeyEvent",{type:"keyUp",key:" ",code:"Space",windowsVirtualKeyCode:32});
    await eventually(()=>runJS("document.documentElement.dataset.theme==='dark'"));
    await checkStart(320,600,"start-320-dark");
    await runJS("document.querySelector('.start-top .theme button:first-child').click()");
    await eventually(()=>runJS("document.documentElement.dataset.theme==='light'"));
    await viewport(1440,900);
    const get=async path=>{
      const response=await fetch(appUrl+"backend/"+path,{signal:AbortSignal.timeout(6000)});
      assert.ok(response.ok,path+" response "+response.status);
      return response.json();
    };
    const createDisabled=()=>runJS("[...document.querySelectorAll('button')].find(b=>b.textContent.trim()==='Создать проект')?.disabled");
    const name="Проверка загрузки проекта";
    const nameSelector=await runJS("(()=>{const label=[...document.querySelectorAll('label')].find(l=>l.textContent.trim()==='Название проекта');return label?.control?.id?'#'+CSS.escape(label.control.id):null})()");
    assert.ok(nameSelector,"A labelled project-name input is required");
    assert.equal(await typeInto(nameSelector,name),true);
    assert.equal(await createDisabled(),true);
    const {root}=await call("DOM.getDocument");
    const {nodeId}=await call("DOM.querySelector",{nodeId:root.nodeId,selector:"input[type=file]"});
    assert.ok(nodeId,"No file input on the start screen");
    await runJS("document.querySelector('input[type=file]').addEventListener('change',e=>{window.qaPickedFile=e.target.files[0]},{capture:true,once:true})");
    await call("DOM.setFileInputFiles",{nodeId,files:[fixture]});
    await eventually(()=>visible(DEMO_PDF));
    assert.equal(await createDisabled(),false);
    assert.ok(await runJS("(name=>{const b=[...document.querySelectorAll('button')].find(b=>b.getAttribute('aria-label')==='Убрать '+name);if(!b)return false;b.click();return true})("+JSON.stringify(DEMO_PDF)+")"));
    await eventually(async()=>await createDisabled()===true);
    assert.equal(await visible(DEMO_PDF),false);
    assert.ok(await runJS("(()=>{const zone=document.querySelector('input[type=file]').closest('.drop');if(!zone||!window.qaPickedFile)return false;const dataTransfer=new DataTransfer();dataTransfer.items.add(window.qaPickedFile);delete window.qaPickedFile;zone.dispatchEvent(new DragEvent('dragover',{dataTransfer,bubbles:true,cancelable:true}));zone.dispatchEvent(new DragEvent('drop',{dataTransfer,bubbles:true,cancelable:true}));return true})()"));
    await eventually(()=>visible(DEMO_PDF));
    assert.equal(await createDisabled(),false);
    assert.deepEqual(await get("ws/projects"),[],"Selecting a file must not create a project");
    rejectUpload=true;
    assert.equal(await runJS("(()=>{const b=[...document.querySelectorAll('button')].find(b=>b.textContent.trim()==='Создать проект');if(!b)return false;b.click();b.click();return true})()"),true);
    await eventually(()=>visible("Проверка: сервер временно недоступен."));
    assert.equal(uploadRequests,1,"Double activation must send one request");
    assert.equal(await visible(DEMO_PDF),true,"The selected file survives a failed upload");
    assert.equal(await runJS("document.querySelector("+JSON.stringify(nameSelector)+").value"),name);
    assert.equal(await clickRole("Создать проект"),true);
    await eventually(()=>visible("Рассчитать черновики по всем деталям"));
    const created=await get("ws/projects");
    assert.equal(created.length,1);
    assert.equal(created[0].name,name);
    assert.ok(await runJS("(()=>{const b=document.querySelector('button[aria-label=\"Все проекты\"]');if(!b)return false;b.click();return true})()"));
    await eventually(()=>visible("Недавние проекты"));
    assert.equal(await clickRole(name),true);
    await eventually(()=>runJS("!!document.querySelector('button[aria-label=\"Все проекты\"]')"));
    await eventually(()=>visible("Рассчитать черновики по всем деталям"));
    console.log("START_UPLOAD_OK: disabled, picker, remove, drag/drop, explicit create, name and project list");

    const oneRunAction=()=>runJS("(()=>{const buttons=[...document.querySelectorAll('.app button')].filter(b=>b.getClientRects().length&&/^(Рассчитать|Пересчитать) (все )?черновики/.test(b.getAttribute('aria-label')||b.textContent.trim()));return buttons.length===1&&buttons[0].matches('.ov-main-action')})()");
    const overviewStage=n=>runJS("(n=>{const b=document.querySelector('[data-overview-stage='+JSON.stringify(String(n))+']');if(!b)return false;b.click();return true})("+n+")");
    const railMode=()=>runJS("(()=>{const grid=document.querySelector('.ov-stage-list');return getComputedStyle(grid).display==='none'?0:getComputedStyle(grid).gridTemplateColumns.split(' ').length})()");
    const overviewFits=()=>runJS("(()=>{const view=document.querySelector('.view');return view.scrollWidth<=view.clientWidth+1&&document.documentElement.scrollWidth<=document.documentElement.clientWidth+1})()");
    assert.equal(await oneRunAction(),true);
    assert.equal(await runJS("document.querySelector('.ov-progress progress').max"),8);
    assert.equal(await railMode(),8);
    assert.equal(await overviewStage(3),true);
    await eventually(()=>runJS("document.querySelector('[data-overview-stage=\"3\"]')?.getAttribute('aria-current')==='step'&&document.querySelector('.ov-parts h2')?.textContent==='Оборудование'"));
    assert.equal(await runJS("document.querySelectorAll('.ov-part-list button').length"),1);
    assert.equal(await visible("Без размера партии не считается Тшт-к. Черновики можно рассчитать."),true);
    assert.equal(await clickRole("Задать партию"),true);
    await eventually(()=>runJS("document.activeElement?.id==='batch'"));
    assert.equal(await clickRole("Обзор проекта"),true);
    await eventually(()=>runJS("!!document.querySelector('.ov-stage-list')"));
    for(const [width,height] of [[1440,900],[1024,768],[901,800],[900,800],[820,800],[390,740],[320,640]]){
      await viewport(width,height);
      await eventually(()=>runJS("window.innerWidth==="+width));
      assert.equal(await overviewFits(),true,"Layout overflow at "+width);
    }
    await viewport(820,800);
    await eventually(()=>runJS("window.innerWidth===820"));
    assert.equal(await railMode(),4);
    await viewport(320,640);
    await eventually(()=>runJS("window.innerWidth===320"));
    const startTrigger=".ov-stage-toggle";
    assert.equal(await railMode(),0);
    await runJS("document.querySelector('.mobile-menu').click()");
    await eventually(()=>runJS("document.querySelector('.app').classList.contains('side-open')"));
    await runJS("document.querySelector('.side .theme button:nth-child(2)').click()");
    await eventually(()=>runJS("document.documentElement.dataset.theme==='dark'"));
    await runJS("document.querySelector('.side-head .only-narrow').click()");
    assert.equal(await overviewFits(),true);
    assert.ok(await runJS("(()=>{const b=document.querySelector('.ov-stage-toggle');b.focus();return document.activeElement===b})()"));
    await call("Input.dispatchKeyEvent",{type:"keyDown",key:" ",code:"Space",windowsVirtualKeyCode:32,text:" "});
    await call("Input.dispatchKeyEvent",{type:"keyUp",key:" ",code:"Space",windowsVirtualKeyCode:32});
    await eventually(async()=>await railMode()===1);
    assert.equal(await runJS("document.querySelectorAll('.ov-stage-list button').length"),8);
    assert.equal(await overviewFits(),true);
    await call("Input.dispatchKeyEvent",{type:"keyDown",key:"Escape",code:"Escape",windowsVirtualKeyCode:27});
    await call("Input.dispatchKeyEvent",{type:"keyUp",key:"Escape",code:"Escape",windowsVirtualKeyCode:27});
    await eventually(async()=>await railMode()===0);
    assert.equal(await runJS("document.activeElement===document.querySelector('.ov-stage-toggle')"),true);
    await runJS("document.querySelector('.ov-stage-toggle').click()");
    await eventually(async()=>await railMode()===1);
    await runJS("document.querySelector('.ov-stage-choice').focus()");
    await call("Input.dispatchKeyEvent",{type:"keyDown",key:"Escape",code:"Escape",windowsVirtualKeyCode:27});
    await call("Input.dispatchKeyEvent",{type:"keyUp",key:"Escape",code:"Escape",windowsVirtualKeyCode:27});
    await eventually(async()=>await railMode()===0);
    assert.equal(await runJS("document.activeElement===document.querySelector("+JSON.stringify(startTrigger)+")"),true);
    await runJS("document.querySelector('.ov-stage-toggle').click()");
    await eventually(async()=>await railMode()===1);
    assert.equal(await overviewStage(8),true);
    await eventually(()=>runJS("document.querySelector('.ov-parts h2')?.textContent==='Норма времени Тшт и Тпз'&&document.activeElement===document.querySelector('.ov-stage-toggle')"));
    assert.equal(await railMode(),0);
    await viewport(1440,900);
    await eventually(()=>runJS("window.innerWidth===1440"));
    await runJS("document.querySelector('.side .theme button:first-child').click()");
    await eventually(()=>runJS("document.documentElement.dataset.theme==='light'"));
    console.log("OVERVIEW_LAYOUT_OK: one action, batch focus, 8/4/disclosed stages, keyboard and both themes, 320 to 1440 px");

    // Desktop rail and theme are independent preferences; the mobile menu stays expanded.
    const tap = selector => runJS("(q=>{const el=document.querySelector(q);if(!el)return false;el.click();return true})("+JSON.stringify(selector)+")");
    const railWidth = () => runJS("document.querySelector('.side').getBoundingClientRect().width");
    const markBeforeTheme=()=>runJS("(()=>{const mark=document.querySelector('.side-brand-theme .brand-mark');const theme=document.querySelector('.side-brand-theme .theme');if(!mark||!theme)return false;const a=mark.getBoundingClientRect(),b=theme.getBoundingClientRect();return a.width>0&&a.right<b.left&&Math.abs((a.top+a.bottom)-(b.top+b.bottom))<2})()");
    assert.equal(await railWidth(),264);
    assert.equal(await markBeforeTheme(),true);
    assert.ok(await tap(".side-head .theme button:nth-child(2)"));
    await eventually(()=>runJS("document.documentElement.dataset.theme==='dark'"));
    const toggleSpot=()=>runJS("(()=>{const b=document.querySelector('.side-toggle').getBoundingClientRect();return [Math.round(b.left+b.width/2),Math.round(b.top+b.height/2)]})()");
    const expandedToggle=await toggleSpot();
    const sidebarEdges=()=>runJS("(()=>{const s=document.querySelector('.side').getBoundingClientRect();return [Math.round(s.left),Math.round(s.right)]})()");
    const checkExpanded=async()=>{
      const [left,right]=await sidebarEdges();
      assert.equal(expandedToggle[0],right-31,"Collapse button should be at the right edge");
      assert.equal(await runJS("Math.round(document.querySelector('.side .brand-mark').getBoundingClientRect().left)"),left+14,"Logo should be upper left");
    };
    await checkExpanded();
    const clickToggleSpot=async([x,y])=>{
      await call("Input.dispatchMouseEvent",{type:"mousePressed",x,y,button:"left",clickCount:1});
      await call("Input.dispatchMouseEvent",{type:"mouseReleased",x,y,button:"left",clickCount:1});
    };
    await clickToggleSpot(expandedToggle);
    await eventually(async()=>await railWidth()===66);
    const compactToggle=await toggleSpot();
    assert.deepEqual(compactToggle,[(await sidebarEdges())[0]+31,expandedToggle[1]],"Compact toggle stays above the logo at the same height");
    assert.equal(await runJS("document.querySelector('.side-toggle').getBoundingClientRect().bottom<document.querySelector('.side .brand-mark').getBoundingClientRect().top"),true);
    assert.equal(await runJS("document.activeElement===document.querySelector('.side-toggle')"),true);
    assert.equal(await runJS("getComputedStyle(document.querySelector('.side-head .theme')).display"),"none");
    assert.equal(await runJS("document.documentElement.dataset.theme"),"dark");
    await clickToggleSpot(compactToggle);
    await eventually(async()=>await railWidth()===264);
    assert.deepEqual(await toggleSpot(),expandedToggle);
    assert.equal(await runJS("document.querySelector('.side-toggle').getAttribute('aria-expanded')"),"true");
    assert.equal(await markBeforeTheme(),true);
    await clickToggleSpot(expandedToggle);
    await eventually(async()=>await railWidth()===66);
    await eventually(()=>runJS("document.querySelector('.side-brand-theme img.brand-mark')?.naturalWidth===48"));
    assert.equal(await runJS("document.querySelector('.side-brand-theme').innerText.trim()"),"");
    assert.equal(await runJS("document.querySelector('.side-toggle').getAttribute('aria-expanded')"),"false");
    assert.equal(await runJS("!!document.querySelector('.side .brand, .main > header, .main .cmdk')"),false);
    assert.ok(await tap(".side-nav .partnav"));
    await eventually(()=>currentStage(1));
    assert.equal(await runJS("document.querySelectorAll('.stage-picker .stage-choice').length"),8);
    assert.ok(await runJS("document.querySelector('.wiz-head').getBoundingClientRect().height <= 70"));
    assert.equal(await runJS("getComputedStyle(document.querySelector('.wiz-head')).position"),"static");
    assert.equal(await runJS("(()=>{const s=document.querySelector('.stage-picker summary');s.focus();return document.activeElement===s})()"),true);
    await call("Input.dispatchKeyEvent",{type:"keyDown",key:"Enter",code:"Enter",windowsVirtualKeyCode:13});
    await call("Input.dispatchKeyEvent",{type:"keyUp",key:"Enter",code:"Enter",windowsVirtualKeyCode:13});
    await eventually(()=>runJS("document.querySelector('.stage-picker').open"),5000);
    await runJS("document.querySelector('.stage-choice').focus()");
    await call("Input.dispatchKeyEvent",{type:"keyDown",key:"Escape",code:"Escape",windowsVirtualKeyCode:27});
    await eventually(()=>runJS("!document.querySelector('.stage-picker').open&&document.activeElement===document.querySelector('.stage-picker summary')"));
    if(!(await openStage(2))) throw new Error("Cannot navigate from stage dropdown");
    await eventually(()=>currentStage(2));
    await viewport(1440,320);
    await eventually(()=>runJS("window.innerHeight===320&&document.querySelector('.view').scrollHeight-document.querySelector('.view').clientHeight>80"));
    await runJS("document.querySelector('.view').scrollTo({top:270,behavior:'instant'})");
    await eventually(()=>runJS("document.querySelector('.wiz-head').getBoundingClientRect().bottom<=document.querySelector('.view').getBoundingClientRect().top"),5000);
    assert.ok(await tap(".stage-footer [data-prev-stage]"));
    await eventually(()=>currentStage(1));
    assert.equal(await runJS("document.querySelector('.view').scrollTop"),0);
    await viewport(1440,900);
    await eventually(()=>runJS("window.innerHeight===900"));
    assert.equal(await runJS("!!document.querySelector('.main > header, .main .cmdk')"),false);
    assert.equal(await sameSize(),true);
    await call("Page.reload");
    await eventually(async()=>await railWidth()===66);
    await eventually(()=>runJS("document.documentElement.dataset.theme==='dark'"));
    await checkLayout(820,800,"mobile-collapsed-desktop");
    assert.equal(await railWidth(),0);
    assert.ok(await tap(".mobile-menu"));
    await eventually(async()=>await railWidth()>=240);
    assert.equal(await markBeforeTheme(),true);
    assert.equal(await runJS("document.activeElement===document.querySelector('.side-head .only-narrow')"),true);
    assert.ok(await tap(".side .theme button:first-child"));
    await eventually(()=>runJS("document.documentElement.dataset.theme==='light'"));
    await runJS("window.dispatchEvent(new KeyboardEvent('keydown',{key:'Escape',bubbles:true}))");
    await eventually(async()=>await railWidth()===0);
    assert.equal(await runJS("document.activeElement===document.querySelector('.mobile-menu')"),true);
    await viewport(1440,900);
    await eventually(async()=>await railWidth()===66);
    assert.ok(await tap(".side-toggle"));
    await eventually(async()=>await railWidth()===264);
    console.log("SIDEBAR_OK: 264/66 px, opening a part from the rail, persisted theme and width, mobile menu and Escape focus");
    assert.equal(await clickRole("Рассчитать черновики по всем деталям"),true);
    await eventually(()=>visible("Пересчитать черновики"),60000);

    const projects=await get("ws/projects");
    assert.equal(projects.length,1,"Expected one project in a fresh test database");
    const overview=await get("ws/projects/"+encodeURIComponent(projects[0].id));
    assert.equal(overview.parts.length,1);
    assert.equal(overview.parts[0].steps.length,8);
    assert.ok(overview.files.some(file=>file.name===DEMO_PDF && file.role==="Чертёж"));
    const detailQuestion=overview.problems.find(q=>q.part&&q.step!==2&&q.field);
    assert.ok(detailQuestion,"The calculated demo must expose a linked detail question");
    assert.equal(await overviewStage(detailQuestion.step),true);
    const questionCount=overview.problems.filter(q=>q.step===detailQuestion.step).length;
    await eventually(()=>runJS("document.querySelector('.ov-stage-choice[aria-current=step]')?.textContent.includes("+JSON.stringify("вопросов: "+questionCount)+")"));
    await eventually(()=>runJS("document.querySelectorAll('.ov-question-list button').length>0"));
    assert.ok(await runJS("(label=>{const b=[...document.querySelectorAll('.ov-question-list button')].find(x=>x.querySelector('b')?.textContent===label);if(!b)return false;b.click();return true})("+JSON.stringify(detailQuestion.label)+")"));
    await eventually(()=>currentStage(detailQuestion.step));
    await eventually(()=>runJS("!!document.activeElement?.closest('#'+CSS.escape("+JSON.stringify("f-"+detailQuestion.field)+"))"));
    const navProject = label => runJS("(label=>{const b=[...document.querySelectorAll('.side-nav button')].find(x=>(x.getAttribute('aria-label')||'').startsWith(label));if(!b)return false;b.click();return true})("+JSON.stringify(label)+")");
    assert.ok(await navProject("Вопросы:"));
    await eventually(()=>runJS("document.querySelector('.work-questions h1')?.textContent==='Вопросы по проекту'"));
    assert.equal(await runJS("document.querySelector('.work-questions .work-panel h2')?.textContent.startsWith('Параметры проекта')"),true);
    assert.ok(await runJS("(label=>{const row=[...document.querySelectorAll('.work-question-list >li')].find(x=>x.querySelector('.work-question-context strong')?.textContent===label);if(!row)return false;row.querySelector('button').click();return true})("+JSON.stringify(detailQuestion.label)+")"));
    await eventually(()=>currentStage(detailQuestion.step));
    await eventually(()=>runJS("!!document.activeElement?.closest('#'+CSS.escape("+JSON.stringify("f-"+detailQuestion.field)+"))"));
    assert.ok(await navProject("Техническое задание"));
    await eventually(()=>runJS("!!document.querySelector('#batch')"));
    const enterBatch=async value=>{
      assert.ok(await runJS("(()=>{const input=document.querySelector('#batch');input.focus();input.select();return document.activeElement===input})()"));
      await call("Input.insertText",{text:value});
      await eventually(()=>runJS("document.querySelector('#batch').value==="+JSON.stringify(value)+"&&!!document.querySelector('.unsaved-note')"));
      await runJS("document.querySelector('#batch').blur()");
    };
    await enterBatch("-7");
    await eventually(()=>runJS("document.querySelector('#batch').getAttribute('aria-invalid')==='true'&&!!document.querySelector('#batch-error[role=alert]')"));
    assert.ok(await navProject("Вопросы:"));
    await eventually(()=>runJS("!!document.querySelector('dialog[open]')"));
    assert.ok(await clickText("dialog button","Остаться"));
    assert.ok(await runJS("!!document.querySelector('#batch-error')"));
    await enterBatch("17");
    await eventually(async()=>(await get("ws/projects/"+encodeURIComponent(projects[0].id))).params.batch===17);
    await eventually(()=>runJS("!document.querySelector('#batch-error')&&document.querySelector('#batch').value==='17'"));
    console.log("PROJECT_DATA_OK: grouped questions, exact field, invalid batch blocks navigation, corrected batch saves");

    await checkRelease();
    await call("Page.reload");
    await eventually(()=>visible("Пересчитать черновики"));
    await eventually(()=>runJS("!!document.querySelector('.partnav .lbl')"));
    await runJS("document.querySelector('.partnav .lbl').click()");
    await eventually(()=>runJS("!!document.querySelector('.stage-picker [aria-current=step]')"));
    if(!(await currentStage(1))){assert.ok(await openStage(1));await eventually(()=>currentStage(1));}
    await eventually(()=>runJS("document.querySelector('.stage-context')?.open===true"));
    await checkLayout(820,800,"demo-step");
    await eventually(()=>runJS("document.querySelector('.stage-context')?.open===false"));
    await checkLayout(390,800,"demo-step-phone");
    assert.ok(await runJS("(()=>{const s=document.querySelector('.stage-context summary');s.focus();return document.activeElement===s})()"));
    await call("Input.dispatchKeyEvent",{type:"keyDown",key:" ",code:"Space",windowsVirtualKeyCode:32,text:" "});
    await call("Input.dispatchKeyEvent",{type:"keyUp",key:" ",code:"Space",windowsVirtualKeyCode:32});
    await eventually(()=>runJS("document.querySelector('.stage-context').open"));
    assert.equal(await runJS("[...document.querySelectorAll('.wiz button')].filter(b=>b.textContent.trim()==='Распознать чертёж ИИ').length"),1);
    assert.ok(await clickText(".stage-context button","Распознать чертёж ИИ"));
    await eventually(()=>runJS("!!document.querySelector('.stage-vision-consent')"));
    assert.equal(await visible("Страницы и текст PDF будут переданы во внешний ИИ-сервис."),true);
    assert.ok(await clickText(".stage-vision-consent button","Отмена"));
    await eventually(()=>runJS("!document.querySelector('.stage-vision-consent')&&document.activeElement?.textContent.trim()==='Распознать чертёж ИИ'"));
    assert.equal(externalStepRequests,0,"Opening and cancelling consent must not send PDF or data to AI");
    const drawingReturnTop=await runJS("(()=>{const v=document.querySelector('.view');const b=document.querySelector('[data-pdf-return=stage-drawing]');b.focus();v.scrollTop=140;const y=v.scrollTop;b.click();return y})()");
    assert.ok(drawingReturnTop>0);
    await eventually(()=>runJS("document.querySelector('.pdf iframe')?.getAttribute('src').endsWith('#page=1')"));
    assert.equal(await runJS("document.querySelector('.pdf-toolbar .pdf-open').getAttribute('href')===document.querySelector('.pdf iframe').getAttribute('src')&&document.querySelector('.pdf-title span').textContent==='Лист 1'"),true);
    await checkLayout(320,800,"pdf-phone");
    assert.ok(await workspaceFits());
    assert.ok(await runJS("document.querySelector('.pdf iframe').getBoundingClientRect().height>=220&&document.querySelector('.pdf-back').getBoundingClientRect().height>=44"),"The drawing takes priority over the header on a phone");
    const pdfSource=await runJS("document.querySelector('.pdf iframe').getAttribute('src')");
    const range=await fetch(appOrigin+pdfSource,{headers:{Range:"bytes=0-31"},signal:AbortSignal.timeout(6000)});
    assert.equal(range.status,206);
    assert.equal(Buffer.from(await range.arrayBuffer()).subarray(0,4).toString(),"%PDF");
    await viewport(390,800);
    await eventually(()=>runJS("innerWidth===390"));
    assert.ok(await clickText(".pdf button","Вернуться"));
    await eventually(()=>currentStage(1));
    await eventually(()=>runJS("document.querySelector('.stage-context').open&&document.activeElement?.dataset.pdfReturn==='stage-drawing'&&Math.abs(document.querySelector('.view').scrollTop-"+drawingReturnTop+")<=1"),5000).catch(async e=>{
      const actual=await runJS("({open:document.querySelector('.stage-context')?.open,focus:document.activeElement?.dataset.pdfReturn,scroll:document.querySelector('.view').scrollTop})");
      throw new Error("PDF return expected open, source focus, and scroll "+drawingReturnTop+"; got "+JSON.stringify(actual),{cause:e});
    });
    await viewport(320,800);
    await eventually(()=>runJS("window.innerWidth===320"));
    for(let n=1;n<=8;n++){
      if(n===3) stepReadFault="fail";
      if(!(await currentStage(n))) assert.ok(await openStage(n),"Open stage "+n);
      if(n===3){
        await eventually(()=>visible("Проверка чтения этапа."));
        stepReadFault="hold";
        assert.ok(await runJS("(()=>{const b=[...document.querySelectorAll('.view button')].find(x=>x.textContent.trim()==='Повторить');if(!b)return false;b.click();b.click();return true})()"));
        await eventually(()=>heldStepReads.length>0);
        await eventually(()=>runJS("[...document.querySelectorAll('.view button')].some(b=>b.disabled&&b.textContent.trim()==='Загружаю этап…')"));
        assert.equal(heldStepReads.length,1,"Double retry must share one request");
        stepReadFault="";
        await call("Fetch.continueRequest",{requestId:heldStepReads[0]});
      }
      await eventually(()=>currentStage(n));
      assert.ok(await runJS("(()=>{const view=document.querySelector('.view');return view.scrollWidth<=view.clientWidth+1&&getComputedStyle(document.querySelector('.wiz-head')).position==='static'})()"),"Stage layout fits at 320 px: "+n);
    }
    await viewport(390,800);
    await eventually(()=>runJS("window.innerWidth===390"));
    console.log("STAGE_WORKBENCH_OK: desktop and phone context, local PDF and Range, AI consent cancelled, one retry, all 8 stages fit at 320 px");
    assert.ok(await tap(".stage-picker summary"));
    assert.ok(await runJS("(()=>{const menu=document.querySelector('.stage-menu').getBoundingClientRect();return menu.left>=0&&menu.right<=window.innerWidth&&menu.height>0})()"));
    if(!(await openStage(8))) throw new Error("Cannot navigate to stage eight");
    await eventually(()=>currentStage(8));
    assert.equal(await runJS("document.querySelector('.stage-footer [data-next-stage]').textContent.trim()"),"К сводной");
    assert.ok(await tap(".stage-footer [data-next-stage]"));
    await eventually(()=>visible("Выпуск документов"));
    console.log("STAGE_NAV_OK: compact header scrolls away, eight stages, keyboard Escape, footer navigation and phone fit");
    await viewport(1440,900);
    assert.ok(await runJS("(()=>{const b=document.querySelector('button[aria-label=\"Все проекты\"]');if(!b)return false;b.click();return true})()"));
    await eventually(()=>visible("Недавние проекты"));
    assert.equal(await clickRole("Открыть корзину"),true);
    await eventually(()=>visible("Корзина пуста."));
    const archiveLabel="Убрать в корзину проект «"+name+"»";
    const openArchive=()=>runJS("(label=>{const b=[...document.querySelectorAll('button')].find(b=>b.getAttribute('aria-label')===label);if(!b)return false;b.focus();b.click();return true})("+JSON.stringify(archiveLabel)+")");
    assert.ok(await openArchive());
    await eventually(()=>runJS("!!document.querySelector('dialog[open][role=alertdialog]')&&document.activeElement?.textContent==='Отмена'"));
    await call("Input.dispatchKeyEvent",{type:"keyDown",key:"Escape",code:"Escape",windowsVirtualKeyCode:27});
    await call("Input.dispatchKeyEvent",{type:"keyUp",key:"Escape",code:"Escape",windowsVirtualKeyCode:27});
    await eventually(()=>runJS("!document.querySelector('dialog[open]')&&document.activeElement?.getAttribute('aria-label')==="+JSON.stringify(archiveLabel)));
    assert.ok(await openArchive());
    assert.equal(await clickRole("Да, убрать в корзину"),true);
    await eventually(()=>visible("Восстановить"));
    assert.equal(await runJS("document.activeElement?.id"),"start-projects");
    assert.deepEqual(await get("ws/projects"),[],"Archived project must leave the active list");
    assert.equal(await clickRole("Восстановить"),true);
    await eventually(()=>visible("Корзина пуста."));
    const restored=await get("ws/projects");
    assert.equal(restored[0].id,created[0].id);
    const longFileName="Д".repeat(115)+".djvu";
    assert.ok(await runJS("(name=>{const zone=document.querySelector('input[type=file]').closest('.drop');const dataTransfer=new DataTransfer();dataTransfer.items.add(new File(['Synthetic attachment'],name,{type:'image/vnd.djvu'}));zone.dispatchEvent(new DragEvent('drop',{dataTransfer,bubbles:true,cancelable:true}));return true})("+JSON.stringify(longFileName)+")"));
    await eventually(()=>visible("Среди файлов нет PDF"));
    await checkStart(320,600,"start-long-name");
    assert.ok(await runJS("(name=>{const f=document.querySelector('.start-file-name'),b=f?.parentElement.querySelector('button');return f?.textContent===name&&f.scrollWidth<=f.clientWidth+1&&f.getBoundingClientRect().right<=b.getBoundingClientRect().left&&getComputedStyle(f).whiteSpace==='normal'})("+JSON.stringify(longFileName)+")"),"At 320 px a long name wraps without covering Remove");
    assert.equal(await typeInto(nameSelector,"Проект без PDF"),true);
    assert.equal(await clickRole("Создать проект"),true);
    await eventually(()=>runJS("document.querySelector('.work-files h1')?.textContent==='Файлы проекта'"));
    const noPdf=(await get("ws/projects")).find(p=>p.name==="Проект без PDF");
    assert.ok(noPdf);
    assert.deepEqual((await get("ws/projects/"+encodeURIComponent(noPdf.id))).parts,[]);
    await viewport(1440,900);
    await eventually(()=>runJS("window.innerWidth===1440&&document.querySelector('.view h1')?.textContent==='Файлы проекта'"));
    assert.ok(await runJS("(()=>{const b=document.querySelector('.side-nav button[aria-label=\"Обзор проекта\"]');if(!b)return false;b.click();return true})()"));
    await eventually(()=>runJS("document.querySelector('.ov-main-action')?.textContent==='Добавить чертежи'"));
    assert.equal(await runJS("!!document.querySelector('.ov-progress')"),false,"Do not show zero-of-zero progress");
    assert.equal(await visible("Нет чертежей"),true);
    assert.equal(await clickRole("К файлам"),true);
    await eventually(()=>runJS("document.querySelector('.view h1')?.textContent==='Файлы проекта'"));
    console.log("OVERVIEW_ACTIONS_OK: run, exact question field, missing drawings redirects to Files");
    await eventually(()=>runJS("!!document.querySelector('.work-file-list')"));
    assert.ok(await navProject("Вопросы:"));
    await eventually(()=>runJS("!!document.querySelector('.work-questions')"));
    rejectFiles=true;
    assert.ok(await clickRole("К файлам"));
    await eventually(()=>visible("Не удалось загрузить список файлов."));
    assert.equal(await visible("Файлов пока нет."),false,"An error must not look like the empty file list");
    assert.ok(await clickRole("Повторить"));
    await eventually(()=>runJS("!!document.querySelector('.work-file-list')&&!document.querySelector('[aria-label=\"Ошибка загрузки списка\"]')"));
    await viewport(390,740);
    await eventually(()=>runJS("window.innerWidth===390"));
    assert.ok(await runJS("(()=>{const main=document.querySelector('.view');const name=document.querySelector('.work-file-name strong');return !!name&&name.scrollWidth<=name.clientWidth+1&&main.scrollWidth<=main.clientWidth+1})()"));
    const addedFile="Проверка повторной загрузки.djvu";
    assert.ok(await runJS("(name=>{const zone=document.querySelector('.work-files .drop');const transfer=new DataTransfer();transfer.items.add(new File(['Synthetic file'],name));zone.dispatchEvent(new DragEvent('drop',{dataTransfer:transfer,bubbles:true,cancelable:true}));return true})("+JSON.stringify(addedFile)+")"));
    await eventually(()=>visible(addedFile));
    const queryRemove="([...document.querySelectorAll('.work-file-remove')].find(b=>b.getAttribute('aria-label')==="+JSON.stringify("Убрать "+addedFile)+"))";
    const fileDialog=()=>runJS("(()=>{const b="+queryRemove+";if(!b||b.disabled)return false;b.focus();b.click();return true})()");
    assert.ok(await fileDialog());
    await eventually(()=>runJS("!!document.querySelector('.work-file-dialog[open]')&&document.activeElement?.textContent==='Отмена'"));
    await call("Input.dispatchKeyEvent",{type:"keyDown",key:"Escape",code:"Escape",windowsVirtualKeyCode:27});
    await call("Input.dispatchKeyEvent",{type:"keyUp",key:"Escape",code:"Escape",windowsVirtualKeyCode:27});
    await eventually(()=>runJS("!document.querySelector('.work-file-dialog[open]')&&document.activeElement==="+queryRemove));
    assert.ok(await fileDialog());
    assert.ok(await clickText(".work-file-dialog button","Убрать"));
    await eventually(()=>runJS("!"+queryRemove+"&&document.activeElement?.id==='work-file-count'"));
    assert.equal((await get("ws/projects/"+encodeURIComponent(noPdf.id)+"/files")).files.some(f=>f.name===addedFile),false);
    await viewport(1440,900);
    await eventually(()=>runJS("window.innerWidth===1440"));
    assert.ok(await navProject("Вопросы:"));
    await eventually(()=>runJS("!!document.querySelector('.work-questions')"));
    mockedFiles={...(await get("ws/projects/"+encodeURIComponent(noPdf.id)+"/files")),own:false};
    assert.ok(await clickRole("К файлам"));
    await eventually(()=>visible("Только чтение."));
    assert.equal(await runJS("!!document.querySelector('.work-files .drop, .work-file-remove')"),false);
    assert.equal(await visible("Чтобы заменить файл, загрузите файл с тем же именем."),false);
    assert.equal(await visible(longFileName),true);
    console.log("PROJECT_FILES_OK: exact Files routing, failed list retry, wrapped names, upload, cancel, delete and read-only state");
    faultCatalog="hold";
    assert.ok(await navProject("Склад инструмента"));
    await eventually(()=>heldCatalog);
    await eventually(()=>runJS("document.querySelector('.catalog-result-status[role=status]')?.textContent==='Загружаю каталог…'"));
    await testFailure(heldCatalog,"Проверка чтения каталога.");
    await eventually(()=>visible("Не удалось загрузить каталог."));
    assert.equal(await visible("Каталог пока пуст"),false);
    assert.ok(await clickText(".catalog-result-status button","Повторить"));
    await eventually(()=>visible("Каталог пока пуст"));
    assert.ok(await clickText(".catalog-controls-top button","Добавить позицию"));
    const stockName="Стружколом "+("ДЕТАЛЬ".repeat(12));
    assert.ok(await typeInto(".work-catalog .drawer input[placeholder]",stockName));
    assert.ok(await clickText(".work-catalog .drawer button","Добавить"));
    await eventually(()=>runJS("!!document.querySelector('.catalog-stock tbody tr')"));
    assert.ok(await typeInto(".catalog-search input","ZZZZ_TEST_ABSENT"));
    await eventually(()=>visible("Ничего не найдено"));
    assert.equal(await visible("Каталог пока пуст"),false);
    assert.ok(await clickText(".catalog-empty button","Сбросить фильтры"));
    await eventually(()=>runJS("!!document.querySelector('.catalog-stock tbody tr')&&document.querySelector('.catalog-search input').value===''"));
    await checkCatalog(320,800,"stock-phone");
    assert.ok(await runJS("(()=>{const b=document.querySelector('.catalog-stock button[aria-label^=\\\"Добавить: \\\"]');b.click();return true})()"));
    await eventually(()=>runJS("document.querySelector('.catalog-stock .qty input').value==='2'"));
    assert.ok(await clickText(".catalog-management summary","Управление складом"));
    assert.ok(await runJS("(()=>{const b=[...document.querySelectorAll('.catalog-actions button')].find(x=>x.textContent==='Вернуть всё как в файле');b.focus();b.click();return true})()"));
    await eventually(()=>runJS("document.querySelector('.catalog-confirm[open]')?.innerText.includes('Все правки')&&document.activeElement?.textContent==='Отмена'"));
    await call("Input.dispatchKeyEvent",{type:"keyDown",key:"Escape",code:"Escape",windowsVirtualKeyCode:27});
    await call("Input.dispatchKeyEvent",{type:"keyUp",key:"Escape",code:"Escape",windowsVirtualKeyCode:27});
    await eventually(()=>runJS("!document.querySelector('.catalog-confirm[open]')&&document.activeElement?.textContent==='Вернуть всё как в файле'&&document.querySelector('.catalog-stock .qty input').value==='2'"));
    await viewport(1440,900);
    await eventually(()=>runJS("innerWidth===1440"));
    assert.ok(await navProject("Справочные таблицы"));
    await eventually(()=>visible("Контрольный пример доступен в программе."));
    await checkLayout(320,800,"reference-phone");
    assert.ok(await workspaceFits());
    assert.equal(await runJS("document.querySelectorAll('.reference-formulas dd').length"),4);
    console.log("CATALOG_RELEASE_OK: loading/error/retry/empty/filter, local table scroll, stock add/quantity/cancel, norms, PDF, both real XLSX draft flags");
    console.log("START_STATES_OK: pending/error/empty list, upload failure/retry, archive/restore, non-PDF, long file names, both themes, responsive 1440/1024/820/390/320");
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
  await eventually(()=>runJS("document.querySelectorAll('.ov-stage-list button').length===8&&document.querySelectorAll('.ov-part-list button').length===4"));
  await clickText(".partnav .lbl","Вал 1");
  await eventually(()=>runJS("document.querySelectorAll('.stage-picker .stage-choice').length===8"));
  assert.ok(await openStage(3));
  await eventually(()=>visible("Почему выбрала программа"));
  if(!(await visible("Подтвердить этап"))&&!(await visible("Сверить готовые поля")))throw new Error("Primary step button not shown");
  if(!(await currentStage(3)))throw new Error("Current stage not marked");
  await checkLayout(1440,900,"step");
  assert.ok(await openStage(6));
  await eventually(()=>currentStage(6));
  await checkLayout(390,800,"stage6-blockers");
  assert.ok(await runJS("(()=>{const b=document.querySelector('.stage-blocker-jump');if(!b)return false;b.click();return true})()"),"The case kit has unresolved actual RPM");
  await eventually(()=>runJS("document.activeElement?.id==='stage-blockers-title'"));
  assert.equal(await runJS("!!document.querySelector('.stage-blockers .remark-link')"),true);
  await viewport(1440,900);
  await eventually(()=>runJS("window.innerWidth===1440"));
  assert.ok(await openStage(2));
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
  assert.ok(await openStage(2));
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
  await eventually(()=>runJS("document.querySelector('.catalog-machines tbody tr')?.innerText.includes('16К20')"));
  assert.ok(await typeInto(".catalog-fit input","-10"));
  await eventually(()=>runJS("document.querySelector('.catalog-controls [role=alert]')?.textContent.includes('Новый фильтр не применён')"));
  assert.ok(await typeInto(".catalog-fit input",""));
  await eventually(()=>runJS("!document.querySelector('.catalog-controls [role=alert]')"));
  assert.ok(await clickText(".catalog-machines tbody button","Изменить"));
  await eventually(()=>runJS("!!document.querySelector('.work-catalog .drawer input')"));
  await checkCatalog(390,800,"machines-phone");
  assert.ok(await clickText(".work-catalog .drawer button","Отмена"));
  assert.ok(await runJS("(()=>{const b=document.querySelector('.catalog-machines button[aria-label=\\\"Открыть источник\\\"]');if(!b)return false;b.click();return true})()"));
  await eventually(()=>runJS("!!document.querySelector('.work-pdf iframe')"));
  const catalogPdf=await runJS("document.querySelector('.work-pdf iframe').getAttribute('src')");
  assert.match(catalogPdf,/#page=[1-9]\d*$/);
  assert.ok(await workspaceFits());
  assert.ok(await clickText(".pdf-toolbar .pdf-back","Вернуться"));
  await eventually(()=>runJS("!!document.querySelector('.catalog-machines tbody tr')"));
  for (const w of [900,901]) await checkCatalog(w,800,"machines-breakpoint-"+w);
  await viewport(1440,900);
  await eventually(()=>runJS("innerWidth===1440"));
  await checkRelease();
  for(const [label,want] of [["Светлая тема","light"],["Тёмная тема","dark"]]){
    const scopedButton="([...document.querySelectorAll('.side .theme button')].find(b=>b.getAttribute('aria-label')==="+JSON.stringify(label)+"))";
    assert.ok(await runJS("(()=>{const b="+scopedButton+";if(!b)return false;b.click();return true})()"),"Missing sidebar theme button: "+label);
    await eventually(()=>runJS("document.documentElement.dataset.theme==="+JSON.stringify(want)+"&&"+scopedButton+"?.getAttribute('aria-pressed')==='true'"));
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
