// Start from the isolated launcher: node Launch-TechnoAI.mjs --browser-test.
import {spawn} from "node:child_process";
import assert from "node:assert/strict";
import {mkdtemp,readdir,readFile,rm,writeFile} from "node:fs/promises";
import {existsSync,realpathSync} from "node:fs";
import {basename,join,resolve,sep} from "node:path";
import {tmpdir} from "node:os";
import {DEMO_PDF} from "./launch-isolation.mjs";

const work=process.env.TECHNOAI_TEST_WORKSPACE;
const mode=process.env.TECHNOAI_BROWSER_MODE;
const live=process.env.TECHNOAI_BROWSER_LIVE_P1==="1";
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
const child=spawn(browser,["--headless=new","--disable-gpu","--no-first-run","--disable-extensions","--remote-debugging-port=0","--user-data-dir="+dir,"--disable-background-networking","--disable-background-mode","--disable-features=msEdgeStartupBoost","--disable-component-update","about:blank"],{stdio:["ignore","ignore","pipe"],windowsHide:true});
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
  let holdProjectList=mode==="demo"&&!live, heldProjectList=null, rejectUpload=false, uploadRequests=0, runRequests=0;
  const stageRequests=[];
  const drawingRequests=[];
  let drawingStep=null, drawingReload=false;
  let holdBatch=false, heldBatch=null;
  const reply=(requestId,payload,status=200)=>call("Fetch.fulfillRequest",{requestId,responseCode:status,
    responseHeaders:[{name:"Content-Type",value:"application/json"}],body:Buffer.from(JSON.stringify(payload)).toString("base64")});
  const testFailure=(requestId,detail)=>reply(requestId,{detail},503);
  ws.onmessage=e=>{const m=JSON.parse(e.data);
    if(m.method==="Fetch.requestPaused"){
      const {requestId,request}=m.params;
      const url=new URL(request.url);
      const allowed=url.origin===appOrigin;
      if(allowed && url.pathname==="/backend/ws/projects" && request.method==="GET" && holdProjectList){
        holdProjectList=false;heldProjectList=requestId;return;
      }
      if(allowed && url.pathname.endsWith("/run") && request.method==="POST"){
        runRequests++;
        if(holdBatch){holdBatch=false;heldBatch=requestId;return;}
      }
      if(allowed && !live && url.pathname.endsWith("/steps/1/question-attachment") && request.method==="GET"){
        void reply(requestId,{fields:[{label:"Масса детали",value:2.5,unit:"кг"}],snapshot:"a".repeat(64)}).catch(()=>{});
        return;
      }
      if(allowed && /\/steps\/\d+\/(ask-question|agent-ask)$/.test(url.pathname) && request.method==="POST"){
        stageRequests.push({requestId,path:url.pathname,body:request.postData?JSON.parse(request.postData):null});
        if (live) {
          const onlyDemoQuestion = stageRequests.length===1 && url.pathname.endsWith("/steps/2/ask-question")
            && stageRequests[0].body?.include_fields===false;
          void (onlyDemoQuestion ? call("Fetch.continueRequest",{requestId})
            : call("Fetch.failRequest",{requestId,errorReason:"BlockedByClient"})).catch(()=>{});
        }
        return; // Only the explicit live P1 mode may forward one synthetic-data question.
      }
      if(allowed && url.pathname.endsWith("/drawing-vision") && request.method==="POST"){
        drawingRequests.push({requestId,body:request.postData?JSON.parse(request.postData):null});
        return; // A synthetic result only: never forward this request to an external model.
      }
      if(allowed && drawingReload && url.pathname.endsWith("/steps/1") && request.method==="GET"){
        drawingReload=false;
        void reply(requestId,drawingStep).catch(()=>{});
        return;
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
  const call=(method,params={})=>new Promise((resolve,reject)=>{const id=++seq;const finish=()=>clearTimeout(timer);const timer=setTimeout(()=>{slots.delete(id);reject(new Error("CDP "+method+" timed out"));},method==="Page.navigate"?20000:5000);slots.set(id,{resolve:v=>{finish();resolve(v)},reject:e=>{finish();reject(e)}});ws.send(JSON.stringify({id,method,params}));});
  const runJS=async(expression)=>{const r=await call("Runtime.evaluate",{expression,returnByValue:true});if(r.exceptionDetails)throw new Error(JSON.stringify(r.exceptionDetails));return r.result.value;};
  await call("Fetch.enable",{patterns:[{urlPattern:"http*"}]});
  await call("Runtime.enable");
  await call("Page.enable");
  const viewport=(width,height)=>call("Emulation.setDeviceMetricsOverride",{width,height,deviceScaleFactor:1,mobile:false});
  const visible=(phrase)=>runJS("document.body.innerText.includes("+JSON.stringify(phrase)+")");
  const clickText=(selector,phrase)=>runJS("((q,t)=>{const e=[...document.querySelectorAll(q)].find(b=>b.textContent.trim()===t);if(!e)return false;e.click();return true;})("+JSON.stringify(selector)+","+JSON.stringify(phrase)+")");
  const typeValue=(selector,value)=>runJS("((selector,value)=>{const el=document.querySelector(selector);if(!el)return false;const Proto=el.tagName==='TEXTAREA'?HTMLTextAreaElement:HTMLInputElement;Object.getOwnPropertyDescriptor(Proto.prototype,'value').set.call(el,value);el.dispatchEvent(new Event('input',{bubbles:true}));return true;})("+JSON.stringify(selector)+","+JSON.stringify(value)+")");
  const sameSize=()=>runJS("document.documentElement.scrollWidth<=document.documentElement.clientWidth+1");
  let captureDir;
  async function checkLayout(width,height,tag){
    await viewport(width,height);
    await eventually(()=>runJS("window.innerWidth==="+width));
    if(!(await sameSize()))throw new Error("Horizontal overflow: "+tag);
    if(process.env.TECHNOAI_QA_IMAGES==="1"){
      if(!captureDir){
        captureDir=await mkdtemp(join(tmpdir(),"technoai-qa-"));
        console.log("QA screenshots: "+captureDir);
      }
      const capture=await call("Page.captureScreenshot",{format:"png",fromSurface:true});
      await writeFile(join(captureDir,"workbench-"+tag+".png"),Buffer.from(capture.data,"base64"));
    }
  }
  const intakeCounts=()=>runJS("Array.from(document.querySelectorAll('.intake-counts dd'),d=>Number(d.textContent))");
  const inFiles=()=>runJS("document.querySelector('.view h1')?.textContent==='Файлы проекта'");
  async function checkIntake(width,height,theme){
    await checkLayout(width,height,"intake-"+theme+"-"+width);
    assert.equal(await runJS("document.documentElement.dataset.theme"),theme);
    const order=await runJS(`(()=>{
      const box=q=>document.querySelector(q).getBoundingClientRect();
      const sheet=box(".intake"),route=box(".intake-route"),stage=box(".stages");
      const warnings=[...document.querySelectorAll(".dash>.pq,.dash>.notes")];
      const checked=".dash-top,.dash-top button,.intake-sheet,.intake-counts,.intake-params,.dash>.pq,.dash>.notes,.view";
      return {
        aligned:innerWidth<=480?sheet.bottom<=route.top:sheet.right<=route.left||sheet.bottom<=route.top,
        stagesBelow:route.bottom<=stage.top,
        warningsBetween:warnings.every(n=>n.getBoundingClientRect().top>=route.bottom&&n.getBoundingClientRect().bottom<=stage.top),
        overflow:[...document.querySelectorAll(checked)].filter(n=>n.scrollWidth>n.clientWidth+1).map(n=>n.className)
      };
    })()`);
    assert.deepEqual(order,{aligned:true,stagesBelow:true,warningsBetween:true,overflow:[]},"Intake order and horizontal fit at "+width);
  }
  const clickRole=(phrase)=>runJS("(t=>{const e=[...document.querySelectorAll('button,a,[role=button]')].find(b=>b.textContent.trim().includes(t)&&!b.disabled);if(!e)return false;e.click();return true;})("+JSON.stringify(phrase)+")");
  const typeInto=(selector,value)=>runJS("((s,v)=>{const el=document.querySelector(s);if(!el)return false;el.focus();Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value').set.call(el,v);el.dispatchEvent(new Event('input',{bubbles:true}));return true;})("+JSON.stringify(selector)+","+JSON.stringify(value)+")");
  const openStage=n=>runJS("(()=>{const picker=document.querySelector('.stage-picker');if(!picker)return false;if(!picker.open)picker.querySelector('summary').click();const button=picker.querySelector('[data-stage=\""+n+"\"]');if(!button)return false;button.click();return true})()");
  const currentStage=n=>runJS("document.querySelector('.stage-picker [aria-current=step]')?.dataset.stage==='"+n+"'");
  await call("Page.navigate",{url:appUrl});
  await checkLayout(1440,900,"start");
  if(live){
    const tap = q => runJS("(q=>{const e=document.querySelector(q);if(!e||e.disabled)return false;e.click();return true})("+JSON.stringify(q)+")");
    const findRole = label => eventually(()=>clickRole(label));
    const input="#start-order-title";
    await eventually(()=>visible("Сохранённых проектов пока нет."));
    await eventually(()=>runJS("!!document.querySelector("+JSON.stringify(input)+")"));
    const name=await runJS("(()=>{const l=[...document.querySelectorAll('label')].find(x=>x.textContent.trim()==='Название проекта');return l?.control?.id?'#'+CSS.escape(l.control.id):null})()");
    assert.ok(name && await typeInto(name,"Учебный вал"));
    const {root}=await call("DOM.getDocument");
    const {nodeId}=await call("DOM.querySelector",{nodeId:root.nodeId,selector:"input[type=file]"});
    assert.ok(nodeId);
    await call("DOM.setFileInputFiles",{nodeId,files:[fixture]});
    await eventually(()=>visible(DEMO_PDF));
    await findRole("Создать проект");
    await findRole("Рассчитать черновики");
    await eventually(()=>visible("Пересчитать черновики"),45000);
    await eventually(()=>tap(".side-nav .partnav"));
    await eventually(()=>currentStage(1));
    assert.ok(await openStage(2));
    await eventually(()=>currentStage(2));
    await eventually(()=>tap(".stage-chat-trigger"));
    assert.ok(await typeValue(".stage-question-form textarea","Что проверить перед черновым точением наружной поверхности вала? Назови два пункта без числовых норм."));
    await eventually(()=>tap(".stage-question-send"));
    await eventually(()=>runJS("!!document.querySelector('.stage-chat-model, .stage-chat-log [role=alert]')"),70000);
    if(await runJS("!!document.querySelector('.stage-chat-log [role=alert]')")) throw new Error("Live assistant returned an error");
    assert.equal(stageRequests.length,1);
    assert.equal(stageRequests[0].body.include_fields,false);
    assert.equal(stageRequests[0].body.allow_external,true);
    const model=await runJS("document.querySelector('.stage-chat-model').textContent.trim()");
    assert.ok(model && !model.includes("Справка TechnoAI"));
    assert.ok(await runJS("/точен|поверхност/i.test(document.querySelector('.stage-chat-exchange p:last-child span').textContent)"));
    assert.ok(await tap(".stage-chat-head button"));
    await findRole("Добавить операцию");
    assert.ok(await typeInto(".ops-edit .orow:last-child input.text","Черновое точение вала"));
    assert.equal(await runJS("document.querySelector('.ops-foot button.primary').disabled"),true);
    assert.ok(await runJS("(()=>{const s=document.querySelector('.ops-edit .orow:last-child select');if(!s)return false;s.value='turn';s.dispatchEvent(new Event('change',{bubbles:true}));return s.value==='turn'})()"));
    await findRole("Сохранить маршрут");
    await eventually(()=>runJS("!document.body.innerText.includes('Маршрут изменён и ещё не сохранён')"));
    await call("Page.reload");
    await eventually(()=>tap(".side-nav .partnav"));
    await eventually(()=>runJS("!!document.querySelector('.stage-picker [aria-current=step]')"));
    if(!await currentStage(2))assert.ok(await openStage(2));
    await eventually(()=>runJS("[...document.querySelectorAll('.ops-edit input.text')].filter(e=>e.value==='Черновое точение вала'&&e.closest('.orow').querySelector('select').value==='turn').length===1"));
    await findRole("Сводная Тшт и Тпз");
    await eventually(()=>visible("Документы выгрузятся с пометкой"));
    await call("Browser.setDownloadBehavior",{behavior:"allow",downloadPath:dir});
    await findRole("Скачать сводную XLSX");
    const downloaded=await eventually(async()=>{
      const entries=await readdir(dir);
      return entries.find(name=>name.endsWith(".xlsx"));
    });
    const data=await readFile(join(dir,downloaded));
    assert.equal(data.subarray(0,2).toString(),"PK");
    const verify=spawn(process.env.TECHNOAI_TEST_PYTHON,["-B","-c",[
      "import sys,openpyxl",
      "w=openpyxl.load_workbook(sys.argv[1],read_only=True,data_only=True)",
      "sheet=list(w['Тшт и Тпз'].values)",
      "rows=[r for r in sheet if len(r)>2 and r[2]=='Черновое точение вала']",
      "assert 'ЧЕРНОВИК' in sheet[1][1] and len(rows)==1 and all(rows[0][i] in (None,'') for i in (7,8,9))",
      "assert any(r[0]==rows[0][0] and r[4]=='Требует сверки' for r in w['Покрытие деталей'].values)",
    ].join("\n"),join(dir,downloaded)],{stdio:"inherit",windowsHide:true});
    await new Promise((ok,no)=>{verify.once("error",no);verify.once("exit",code=>code===0?ok():no(new Error("Downloaded XLSX failed verification")));});
    assert.deepEqual(browserExceptions,[]);
    console.log("BROWSER_LIVE_P1_OK: stage 2 real model, saved operation after reload, downloaded draft XLSX verified");
  } else if(mode==="demo"){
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
    assert.ok(await runJS("(()=>{const zone=document.querySelector('input[type=file]').closest('.drop');if(!zone||!window.qaPickedFile)return false;const dataTransfer=new DataTransfer();dataTransfer.items.add(window.qaPickedFile);dataTransfer.items.add(new File(['not pdf'],'broken.pdf',{type:'application/pdf'}));delete window.qaPickedFile;zone.dispatchEvent(new DragEvent('dragover',{dataTransfer,bubbles:true,cancelable:true}));zone.dispatchEvent(new DragEvent('drop',{dataTransfer,bubbles:true,cancelable:true}));return true})()"));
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
    await eventually(()=>visible("Черновики ещё не рассчитаны"));
    await eventually(()=>visible("broken.pdf: Это не PDF."));
    assert.deepEqual(await intakeCounts(),[1,1],"Do not count the rejected file");
    await checkIntake(390,800,"light");
    await viewport(1440,900);
    assert.equal(runRequests,0,"Upload does not run calculations");
    assert.ok(await clickText(".intake header button","Файлы проекта"));
    await eventually(inFiles);
    assert.ok(await clickText(".side-nav .nav .lbl","Обзор проекта"));
    await eventually(()=>visible("Черновики ещё не рассчитаны"));
    // The upload toast must clear and leave the actual batch button clickable on phones.
    await eventually(()=>runJS("!document.querySelector('.toast')"),9000);
    await checkIntake(320,640,"light");
    const point=await runJS(`(()=>{
      const button=[...document.querySelectorAll(".pq button")].find(b=>b.textContent==="Открыть ТЗ");
      const rect=button.getBoundingClientRect(),x=rect.left+rect.width/2,y=rect.top+rect.height/2;
      return document.elementFromPoint(x,y)===button?{x,y}:null;
    })()`);
    assert.ok(point,"The warning action must be reachable after the toast");
    for(const type of ["mousePressed","mouseReleased"])await call("Input.dispatchMouseEvent",{type,...point,button:"left",clickCount:1});
    await eventually(()=>runJS("document.querySelector('.view h1')?.textContent==='Техническое задание'"));
    assert.ok(await clickText(".side-nav .nav .lbl","Обзор проекта"));
    await eventually(()=>visible("Черновики ещё не рассчитаны"));
    await viewport(1440,900);
    const created=await get("ws/projects");
    assert.equal(created.length,1);
    assert.equal(created[0].name,name);
    assert.ok(await runJS("(()=>{const b=document.querySelector('button[aria-label=\"Все проекты\"]');if(!b)return false;b.click();return true})()"));
    await eventually(()=>visible("Недавние проекты"));
    assert.equal(await clickRole(name),true);
    await eventually(()=>runJS("!!document.querySelector('button[aria-label=\"Все проекты\"]')"));
    await eventually(()=>visible("Рассчитать черновики по всем деталям"));
    assert.deepEqual(await intakeCounts(),[1,1]);
    await checkIntake(820,800,"light");
    await checkIntake(1440,900,"light");
    console.log("START_UPLOAD_OK: disabled, picker, remove, drag/drop, explicit create, name and project list");

    // Desktop rail and theme are independent preferences; the mobile menu stays expanded.
    const tap = selector => runJS("(q=>{const el=document.querySelector(q);if(!el)return false;el.click();return true})("+JSON.stringify(selector)+")");
    async function checkStageAssistant(){
      const trigger=".stage-chat-trigger", panel=".stage-chat-panel", form=".stage-question-form";
      const field=form+" textarea", submit=form+" .stage-question-send";
      const include=form+" .stage-question-attach";
      const checkCard=".wiz-right .ai-card";
      const included=()=>runJS("document.querySelector('.stage-question-attach').getAttribute('aria-pressed')==='true'");
      const describedBy=()=>runJS("document.getElementById(document.querySelector('.stage-question-send').getAttribute('aria-describedby'))?.textContent");
      const draftText=()=>runJS("document.querySelector('.stage-question-form textarea').value");
      const focusSend=()=>runJS("(()=>{const b=document.querySelector('.stage-question-send');b.focus();return document.activeElement===b})()");
      const buttonDisabled=q=>runJS("document.querySelector("+JSON.stringify(q)+").disabled");
      const chatOpen=()=>runJS("document.querySelector('.stage-chat-trigger')?.getAttribute('aria-expanded')==='true'");
      const press=async(key,code,vk)=>{
        for(const type of ["keyDown","keyUp"]) await call("Input.dispatchKeyEvent",{type,key,code,windowsVirtualKeyCode:vk,
          ...(type==="keyDown"&&(key===" "||key==="Enter")?{text:key==="Enter"?"\r":" "}:{})});
      };
      const escape=()=>press("Escape","Escape",27);
      const triggerFocus=()=>runJS("document.activeElement===document.querySelector('.stage-chat-trigger')");
      for(const [w,h] of [[1440,900],[1150,770],[390,640],[320,568]]){
        await viewport(w,h);
        await eventually(()=>runJS("innerWidth==="+w));
        const layout=await runJS(`(()=>{
          const view=document.querySelector('.view'),box=q=>document.querySelector(q).getBoundingClientRect();
          view.scrollTop=0;const top=box('.stage-chat-trigger');
          view.scrollTop=view.scrollHeight;const bottom=box('.stage-chat-trigger'), main=box('.wiz-main'), buttons=box('.stage-footer .wh-nav');
          const next=document.querySelector('.stage-footer [data-next-stage]'), edge=next.getBoundingClientRect();
          return {firstDisabled:document.querySelector('.stage-footer [data-prev-stage]').disabled,
            centered:Math.abs(main.left+main.right-buttons.left-buttons.right)<2,
            fixed:top.top===bottom.top&&top.left===bottom.left&&bottom.right<=innerWidth-8&&bottom.bottom<=innerHeight-8,
            nextReachable:next.contains(document.elementFromPoint(edge.left+edge.width/2,edge.top+edge.height/2)),
            scrollsVertically:view.scrollWidth<=view.clientWidth+1&&(view.scrollHeight===view.clientHeight||view.scrollTop>0)};
        })()`);
        assert.equal(layout.firstDisabled,true);
        assert.equal(layout.centered,true,"Footer centered beneath main data at "+w);
        assert.equal(layout.fixed,true,"Launcher fixed in viewport at "+w);
        assert.equal(layout.nextReachable,true,"Footer next button not covered at "+w);
        assert.equal(layout.scrollsVertically,true,"Step fits at "+w);
      }
      await runJS("document.querySelector('.view').scrollTop=0");
      await viewport(1440,900);
      await eventually(()=>runJS("innerWidth===1440"));
      assert.equal(await runJS("(()=>{const b=document.querySelector('.stage-chat-trigger');b.focus();return document.activeElement===b})()"),true);
      await press(" ","Space",32);
      await eventually(chatOpen,5000);
      assert.equal(await runJS("document.activeElement===document.querySelector('.stage-chat-head h3')"),true);
      assert.equal(await runJS("document.querySelector('.stage-chat-head p').textContent.includes('Этап 1: Заготовка')"),true);
      assert.equal(await included(),false);
      assert.match(await describedBy(),/^Во внешний ИИ: вопрос и этап\. Без файлов и истории\.$/);
      assert.equal(await buttonDisabled(submit),true,"Blank question cannot be submitted");
      assert.ok(await tap(submit));
      assert.ok(await typeValue(field,"   "));
      assert.equal(await buttonDisabled(submit),true,"Whitespace cannot be submitted");
      assert.ok(await typeValue(field,"Черновик"));
      await eventually(async()=>!await buttonDisabled(submit));
      await runJS("(()=>{const f=document.querySelector('.stage-question-form textarea');f.focus();f.setSelectionRange(f.value.length,f.value.length)})()");
      await press("Enter","Enter",13);
      await eventually(async()=>await draftText()==="Черновик\n");
      assert.ok(await tap(include));
      assert.equal(await included(),true);
      await eventually(()=>visible("Точный список вложения"));
      assert.match(await describedBy(),/этап и значения полей из списка\. Без файлов и истории\./);
      await escape();
      await eventually(triggerFocus);
      assert.equal(await chatOpen(),false);
      assert.ok(await tap(trigger));
      await eventually(chatOpen);
      assert.equal(await draftText(),"Черновик\n","Close and reopen preserve the draft");
      assert.equal(await included(),true,"Close and reopen preserve the explicit choice");
      assert.ok(await typeValue(field,"  Мой вопрос о заготовке  "));
      assert.equal(await included(),true,"Editing a draft does not change the attachment choice");
      assert.ok(await tap(include));
      assert.match(await describedBy(),/вопрос и этап\. Без файлов и истории\./);
      await sleep(100);
      assert.equal(stageRequests.length,0,"Opening, closing, typing, Enter in the draft and changing the attachment do not send");
      await runJS("(()=>{const b=document.querySelector('.stage-question-send');b.click();b.click()})()");
      const first=await eventually(()=>stageRequests[0]);
      assert.deepEqual(first.body,{question:"Мой вопрос о заготовке",allow_external:true,include_fields:false});
      assert.ok(first.path.endsWith("/steps/1/ask-question"));
      assert.equal(stageRequests.length,1,"Double activation sends a single question");
      await eventually(()=>runJS("document.querySelector('.stage-question-send')?.getAttribute('aria-label')==='ИИ отвечает…'"));
      assert.equal(await buttonDisabled(submit),true);
      assert.equal(await buttonDisabled(include),true);
      assert.equal(await buttonDisabled(field),true);
      assert.ok(await tap(submit));
      assert.equal(stageRequests.length,1,"Pending composer cannot send");
      assert.ok(await tap(panel+" .stage-chat-head button"));
      await eventually(triggerFocus);
      await reply(first.requestId,{answer:"Тестовый ответ. <img src=qa-should-not-load>\n"+"Пояснение по заготовке. ".repeat(110)});
      assert.ok(await tap(trigger));
      await eventually(()=>visible("Тестовый ответ."));
      assert.equal(await runJS("!!document.querySelector('.stage-chat-log img')"),false,"Answer stays plain text");
      assert.equal(await draftText(),"");
      assert.equal(await included(),false);

      const fieldHeight=()=>runJS("document.querySelector('.stage-question-form textarea').getBoundingClientRect().height");
      await viewport(320,568);
      await eventually(()=>runJS("innerWidth===320"));
      const single=await fieldHeight();
      for(const [text,extraPx] of [["Одна\nДве",20],["Одна\nДве\nТри",40],["Одна\nДве\nТри\nЧетыре\nПять",40]]){
        assert.ok(await typeValue(field,text));
        assert.ok(Math.abs((await fieldHeight())-single-extraPx)<=2,"Composer grows only to 3 lines");
      }
      assert.equal(await runJS("(()=>{const f=document.querySelector('.stage-question-form textarea');return f.scrollHeight>f.clientHeight})()"),true);
      assert.ok(await typeValue(field,""));
      assert.equal(await fieldHeight(),single);

      for(const theme of ["light","dark"]){
        await viewport(1440,900);
        assert.ok(await tap(".side-head .theme button:nth-child("+(theme==="light"?1:2)+")"));
        await eventually(()=>runJS("document.documentElement.dataset.theme==="+JSON.stringify(theme)));
        for(const [w,h] of [[1440,900],[390,640],[320,568],[640,360],[390,360]]){
          await checkLayout(w,h,"stage-chat-"+theme+"-"+w+"x"+h);
          for(const attached of [false,true]){
          if(await included()!==attached) assert.ok(await tap(include));
          if(attached) {
            await eventually(()=>visible("Точный список вложения"));
            assert.ok(await visible("2.5 кг"));
            await checkLayout(w,h,"stage-chat-fields-"+theme+"-"+w+"x"+h);
          }
          const fits=await runJS(`(()=>{
            const node=q=>document.querySelector(q),box=q=>node(q).getBoundingClientRect();
            const p=box('.stage-chat-panel'),close=box('.stage-chat-head button'),form=node('.stage-question-form');
            form.scrollTop=form.scrollHeight;
            const send=box('.stage-question-send'), attach=box('.stage-question-attach'), field=box('.stage-question-compose textarea');
            const note=box('.stage-question-share');
            const hit=(q,b)=>node(q).contains(document.elementFromPoint(b.left+b.width/2,b.top+b.height/2));
            const log=node('.stage-chat-log'),view=node('.view'),old=view.scrollTop;
            log.scrollTop=0;const canReadStart=log.scrollTop===0;
            log.scrollTop=log.scrollHeight;
            return p.left>=8&&p.right<=innerWidth-8&&p.top>=8&&p.bottom<innerHeight&&
              close.width>=44&&close.top>=p.top&&send.width>=44&&send.height>=44&&attach.width>=44&&attach.height>=44&&
              send.bottom<=p.bottom&&send.top>=p.top&&attach.right<=field.left&&field.right<=send.left&&
              note.top>=send.bottom&&note.bottom<=p.bottom&&form.scrollWidth<=form.clientWidth+1&&
              canReadStart&&log.scrollTop>0&&log.clientHeight>=55&&view.scrollTop===old&&
              hit('.stage-chat-head button',close)&&hit('.stage-question-attach',attach)&&hit('.stage-question-send',send);
          })()`);
          assert.ok(fits,"Chat has readable answer, independent scroll, and reachable close/send at "+w+"x"+h+" "+theme+"; attached="+attached);
          }
          assert.ok(await tap(include));
        }
      }
      await viewport(1440,900);
      assert.ok(await typeValue(field,"Вопрос перед правкой"));
      assert.ok(await tap(include));
      assert.ok(await typeValue(field,"Новый вопрос с полями\nПеренос для проверки\nИ ещё строка"));
      assert.equal(await included(),true);
      await eventually(()=>visible("Точный список вложения"));
      assert.match(await describedBy(),/значения полей/);
      await sleep(100);
      assert.equal(stageRequests.length,1,"Editing new text did not repeat the successful request");
      await viewport(390,360);
      await eventually(()=>runJS("innerWidth===390&&innerHeight===360"));
      assert.ok(await focusSend());
      assert.equal(await runJS("document.querySelector('.stage-question-send').matches(':focus-visible')"),true);
      await press(" ","Space",32);
      const second=await eventually(()=>stageRequests[1]);
      assert.deepEqual(second.body,{question:"Новый вопрос с полями\nПеренос для проверки\nИ ещё строка",allow_external:true,include_fields:true,attachment_snapshot:"a".repeat(64)});
      await testFailure(second.requestId,"Тестовая ошибка чата.");
      await eventually(()=>runJS("document.querySelector('.stage-chat-log [role=alert]')?.textContent.includes('Тестовая ошибка чата.')"));
      assert.equal(await draftText(),"Новый вопрос с полями\nПеренос для проверки\nИ ещё строка");
      assert.equal(await included(),true);
      assert.equal(await buttonDisabled(submit),false,"Retry is available only through the button");
      assert.equal(await runJS("document.querySelector('.stage-question-send').getAttribute('aria-label')"),"Повторить отправку");
      assert.ok(await visible("Тестовый ответ."));
      const errorShown=()=>runJS(`(()=>{
        const node=q=>document.querySelector(q),box=q=>node(q).getBoundingClientRect();
        const panel=box('.stage-chat-panel'),log=box('.stage-chat-log'),alert=box('.stage-chat-log [role=alert]');
        const arrow=box('.stage-question-send'),note=box('.stage-question-share');
        return alert.top>=log.top-1&&alert.top+Math.min(alert.height,38)<=log.bottom+1&&
          arrow.top>=panel.top&&note.bottom<=panel.bottom&&
          node('.stage-question-send').contains(document.elementFromPoint(arrow.left+arrow.width/2,arrow.top+arrow.height/2));
      })()`);
      for(const [w,h] of [[390,360],[640,360],[320,568]]){
        await viewport(w,h);
        await eventually(()=>runJS("innerWidth==="+w+"&&innerHeight==="+h));
        await eventually(errorShown,5000);
        await checkLayout(w,h,"stage-chat-error-fields-dark-"+w+"x"+h);
      }
      await viewport(1440,900);
      await eventually(()=>runJS("innerWidth===1440"));

      const stepPath=first.path.replace(/^\/backend\//,"").replace(/\/ask-question$/,"");
      const view=await get(stepPath);
      const linked=view.fields.find(f=>f.id);
      assert.ok(linked,"Demo step has a field for the review link");
      assert.ok(await clickText(checkCard+" button","Проверить поля с ИИ"));
      await eventually(()=>runJS("!!document.querySelector('dialog.ai-consent[open]')"));
      await escape();
      await eventually(()=>runJS("!document.querySelector('dialog.ai-consent[open]')"));
      assert.equal(await chatOpen(),true,"Native confirmation owns Escape when on top");
      assert.equal(stageRequests.length,2,"Opening/canceling review does not send anything");
      await escape();
      await eventually(triggerFocus);
      assert.ok(await clickText(checkCard+" button","Проверить поля с ИИ"));
      await eventually(()=>runJS("!!document.querySelector('dialog.ai-consent[open]')"));
      assert.ok(await clickText("dialog.ai-consent button","Отправить на проверку"));
      const review=await eventually(()=>stageRequests[2]);
      assert.ok(review.path.endsWith("/steps/1/agent-ask"));
      await eventually(()=>visible("ИИ проверяет поля…"));
      await reply(review.requestId,{
        view:{...view,remarks:[{field:linked.id,text:"Тестовое замечание к полю."}],
          drawing_vision:{pages_analyzed:1,total_pages:1,warnings:["Тестовое предупреждение чертежа."],fields:[
            {label:"Тестовый размер",value:"54",unit:"мм",page:1,evidence:"Цитата с чертежа",confidence:"clear"}
          ]}},
        model:"fixture",result:{applied:[],rejected:[]},
      });
      await eventually(()=>runJS("document.querySelector('.ai-card .stage-ai-remarks')?.textContent.includes('Тестовое замечание к полю.')"));
      await checkLayout(1440,900,"stage-review-dark-1440");
      const drawing=".wiz-main .stage-data-block.card";
      assert.ok(await visible("Тестовое предупреждение чертежа."));
      assert.ok(await tap(drawing+" summary"));
      await eventually(async()=>!await visible("Тестовое предупреждение чертежа."));
      assert.ok(await visible("Чертёж: распознано ИИ, нужна сверка"));
      assert.ok(await tap(drawing+" summary"));
      await eventually(()=>visible("Тестовое предупреждение чертежа."));
      const linkedBlock="document.getElementById("+JSON.stringify("f-"+linked.id)+").closest('.stage-data-block')";
      assert.ok(await runJS("(()=>{const b="+linkedBlock+";b.querySelector('summary').click();return !b.open})()"));
      assert.ok(await tap(checkCard+" .stage-ai-remarks .remark-link"));
      assert.equal(await runJS(linkedBlock+".open"),true,"A review link reopens a collapsed block");
      assert.equal(await runJS("document.activeElement.closest('.frow')?.id"),"f-"+linked.id);
      assert.ok(await clickText(checkCard+" button","Проверить поля с ИИ"));
      await eventually(()=>runJS("!!document.querySelector('dialog.ai-consent[open]')"));
      assert.ok(await clickText("dialog.ai-consent button","Отправить на проверку"));
      const failedReview=await eventually(()=>stageRequests[3]);
      await testFailure(failedReview.requestId,"Тестовая ошибка проверки.");
      await eventually(()=>visible("Тестовая ошибка проверки."));
      assert.ok(await runJS("document.querySelector('.ai-card .stage-ai-remarks h4')?.textContent==='Сохранённые замечания'"));
      assert.equal(await visible("Замечаний нет."),false);
      assert.ok(await clickText(checkCard+" button","Проверить поля с ИИ"));
      await eventually(()=>runJS("!!document.querySelector('dialog.ai-consent[open]')"));
      assert.ok(await clickText("dialog.ai-consent button","Отправить на проверку"));
      const emptyReview=await eventually(()=>stageRequests[4]);
      await reply(emptyReview.requestId,{view:{...view,remarks:[]},model:"fixture",result:{applied:[],rejected:[]}});
      await eventually(()=>visible("Замечаний нет."));

      assert.ok(await tap(trigger));
      await eventually(chatOpen);
      holdBatch=true;
      assert.ok(await tap(".side-project .run"));
      await eventually(()=>heldBatch);
      assert.equal(await runJS("document.querySelector('.stage-chat').inert"),true,"Chat obeys the batch interaction guard");
      assert.equal(await buttonDisabled(submit),true,"Send is disabled during batch");
      assert.ok(await tap(submit));
      assert.equal(stageRequests.length,5);
      await testFailure(heldBatch,"Тестовое завершение пакета.");
      await eventually(()=>runJS("!document.querySelector('.stage-chat').inert"));
      assert.ok(await visible("Тестовый ответ."),"Review and batch state did not replace the chat");
      assert.ok(await tap(submit));
      const late=await eventually(()=>stageRequests[5]);
      assert.deepEqual(late.body,second.body,"Retry uses the same draft and attachment state");
      assert.ok(await openStage(2));
      await eventually(()=>currentStage(2));
      assert.ok(await tap(trigger));
      await eventually(chatOpen);
      await reply(late.requestId,{answer:"Ответ от прежнего этапа"});
      await sleep(100);
      assert.equal(await runJS("document.querySelector('.stage-question-form textarea').value"),"");
      assert.equal(await included(),false);
      assert.equal(await visible("Тестовый ответ."),false);
      assert.equal(await visible("Ответ от прежнего этапа"),false);
      await escape();
      await eventually(triggerFocus);
      await viewport(1440,900);
      assert.ok(await tap(".side-head .theme button:first-child"));
      await eventually(()=>runJS("document.documentElement.dataset.theme==='light'"));
      console.log("STAGE_ASSISTANT_OK: four widths, two themes, fixed launcher, centered nav, compact composer/explicit send/retry/isolation, linked review and batch guard");
    }
    const railWidth = () => runJS("document.querySelector('.side').getBoundingClientRect().width");
    const markBeforeTheme=()=>runJS("(()=>{const mark=document.querySelector('.side-brand-theme .brand-mark');const theme=document.querySelector('.side-brand-theme .theme');if(!mark||!theme)return false;const a=mark.getBoundingClientRect(),b=theme.getBoundingClientRect();return a.width>0&&a.right<b.left&&Math.abs((a.top+a.bottom)-(b.top+b.bottom))<2})()");
    assert.equal(await railWidth(),264);
    assert.equal(await markBeforeTheme(),true);
    assert.ok(await tap(".side-head .theme button:nth-child(2)"));
    await eventually(()=>runJS("document.documentElement.dataset.theme==='dark'"));
    await checkIntake(320,640,"dark");
    await checkIntake(390,800,"dark");
    await checkIntake(1440,900,"dark");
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
    await viewport(390,800);
    assert.equal(await runJS("(()=>{const b=document.querySelector('.intake-route button');if(!b||b.disabled)return false;b.click();b.click();return true})()"),true);
    await eventually(()=>visible("Пересчитать черновики"),60000);

    await checkIntake(390,800,"light");
    await viewport(1440,900);
    const projects=await get("ws/projects");
    assert.equal(projects.length,1,"Expected one project in a fresh test database");
    const overview=await get("ws/projects/"+encodeURIComponent(projects[0].id));
    assert.equal(runRequests,1,"Only one run request on double activation");
    assert.equal(await runJS("document.querySelector('.intake-route p').textContent"),"Сверено "+overview.stats.steps_confirmed+" из "+overview.stats.steps_total+" этапов");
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
    await eventually(()=>runJS("!!document.querySelector('.stage-picker [aria-current=step]')"));
    await checkLayout(820,800,"demo-step");
    await checkLayout(390,800,"demo-step-phone");
    assert.ok(await openStage(1));
    await eventually(()=>currentStage(1));
    await checkStageAssistant();
    assert.ok(await openStage(1));
    await eventually(()=>currentStage(1));
    await checkLayout(390,800,"demo-step-phone");
    const drawingButton=".drawing-vision-compact button";
    const drawingMainBox=()=>runJS("Array.from(['.wiz-head','.wiz-body','.wiz-main'],s=>document.querySelector(s).getBoundingClientRect().toJSON())");
    const beforeDrawing=await drawingMainBox();
    assert.ok(await tap(drawingButton));
    await eventually(()=>runJS("!!document.querySelector('dialog.ai-consent[open]')"));
    assert.deepEqual(await drawingMainBox(),beforeDrawing,"Opening consent must not move the stage layout");
    assert.ok(await clickText("dialog.ai-consent button","Отмена"));
    await eventually(()=>runJS("!document.querySelector('dialog.ai-consent[open]')"));
    assert.equal(drawingRequests.length,0,"Cancellation must not send a drawing");

    const field=(label,value)=>({label,value,confidence:"uncertain",page:1,evidence:"Цитата из учебного чертежа"});
    const drawing_vision={pages_analyzed:1,total_pages:1,warnings:["Тестовое распознавание"],
      fields:[field("Наружный диаметр", "40 мм"),field("Техническое требование", "Д".repeat(220)),field("Материал","Сталь")]};
    const drawingPart=overview.parts[0].id;
    drawingStep={...await get("ws/projects/"+encodeURIComponent(projects[0].id)+"/parts/"+encodeURIComponent(drawingPart)+"/steps/1"),drawing_vision};
    assert.ok(await tap(drawingButton));
    await eventually(()=>runJS("!!document.querySelector('dialog.ai-consent[open]')"));
    assert.ok(await clickText("dialog.ai-consent button","Передать PDF и распознать"));
    await eventually(()=>drawingRequests.length===1);
    assert.deepEqual(drawingRequests[0].body,{allow_external:true});
    drawingReload=true;
    await reply(drawingRequests[0].requestId,{drawing_vision});
    await eventually(()=>visible("Тестовое распознавание"));
    for (const width of [390,820,1280,1366,1440]) {
      await checkLayout(width,800,"drawing-ocr-"+width);
      const fit=await runJS(`(()=>{
        const list=document.querySelector(".drawing-vision-fields");
        const rows=[...list.children], box=list.getBoundingClientRect();
        const rectangles=rows.map(row=>row.getBoundingClientRect());
        const buttons=[...document.querySelectorAll('button[aria-haspopup="dialog"]')]
          .filter(b=>b.textContent.trim()==="Распознать чертёж ИИ"&&b.getClientRects().length);
        return rows.length===3&&buttons.length===1&&rectangles.every((r,i)=>
          Math.abs(r.width-box.width)<1&&(!i||r.top>=rectangles[i-1].bottom))&&
          rows.every(row=>row.scrollWidth<=row.clientWidth+1&&row.querySelector("button.src"));
      })()`);
      assert.ok(fit,"OCR fields and sources must fit and stack at "+width+"px");
    }
    await viewport(390,800);
    assert.ok(await tap(".drawing-vision summary"));
    await eventually(()=>runJS("!document.querySelector('.drawing-vision').open"));
    assert.ok(await tap(".drawing-vision summary"));
    await eventually(()=>runJS("document.querySelector('.drawing-vision').open"));
    console.log("DRAWING_LAYOUT_OK: consent, OCR result and source links at 390–1440 px");
    assert.ok(await tap(".stage-picker summary"));
    assert.ok(await runJS("(()=>{const menu=document.querySelector('.stage-menu').getBoundingClientRect();return menu.left>=0&&menu.right<=window.innerWidth&&menu.height>0})()"));
    if(!(await openStage(8))) throw new Error("Cannot navigate to stage eight");
    await eventually(()=>currentStage(8));
    assert.equal(await runJS("document.querySelector('.stage-footer [data-next-stage]').textContent.trim()"),"К сводной");
    assert.ok(await tap(".stage-footer [data-next-stage]"));
    await eventually(()=>visible("Выпуск документов"));
    assert.equal(await runJS("!!document.querySelector('.stage-chat-trigger')"),false,"Assistant is available only on stages");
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
    await eventually(inFiles);
    const noPdf=(await get("ws/projects")).find(p=>p.name==="Проект без PDF");
    assert.ok(noPdf);
    assert.equal((await get("ws/projects/"+encodeURIComponent(noPdf.id))).files[0].name,longFileName);
    assert.deepEqual((await get("ws/projects/"+encodeURIComponent(noPdf.id))).parts,[]);
    console.log("START_STATES_OK: pending/error/empty list, upload failure/retry, archive/restore, non-PDF, long file names, both themes, responsive 1440/1024/820/390/320");
    assert.deepEqual(browserExceptions,[]);
    console.log("BROWSER_OK: empty catalog, PDF upload, persisted project, eight stages, recalculation, XLSX, 1440/820 px");
  } else {
  // Новый проект из комплекта: 4 детали, автопроход, шаги, склад и оборудование.
  await eventually(()=>visible("Открыть комплект задания"));
  await clickRole("Открыть комплект задания");
  await eventually(()=>visible("Рассчитать черновики по всем деталям"));
  assert.deepEqual(await intakeCounts(),[9,4]);
  for(const part of ["Вал 1","Вал 2","Корпус 1","Корпус 2"]) if(!(await visible(part)))throw new Error("Part missing: "+part);
  await clickRole("Рассчитать черновики по всем деталям");
  await eventually(()=>visible("Пересчитать черновики"),60000);
  await eventually(()=>runJS("document.querySelectorAll('.stages .stepper li').length===8&&document.querySelectorAll('.stage-parts .sp-row').length===4"));
  assert.ok(await clickText(".partnav .lbl","Вал 2"));
  await eventually(()=>runJS("document.querySelector('.wh-part')?.textContent==='Вал 2'"));
  assert.equal(await runJS("document.querySelectorAll('.side .partnav').length"),4,"All four parts remain in the sidebar");
  assert.equal(await runJS("[...document.querySelectorAll('.wiz-left h3')].some(h=>h.textContent==='Другие детали')"),false,
    "The stage must not repeat the sidebar's part list");
  await clickText(".partnav .lbl","Вал 1");
  await eventually(()=>runJS("document.querySelectorAll('.stage-picker .stage-choice').length===8"));
  assert.ok(await openStage(3));
  await eventually(()=>visible("Почему выбрала программа"));
  if(!(await visible("Подтвердить этап"))&&!(await visible("Сверить готовые поля")))throw new Error("Primary step button not shown");
  if(!(await currentStage(3)))throw new Error("Current stage not marked");
  await checkLayout(1440,900,"step");
  // Long supplier IDs and imported titles must fit the actual stage UI, not widen its scroll area.
  for(const width of [1440, 1150, 820, 320]){
    await viewport(width,900);
    await eventually(()=>runJS("window.innerWidth==="+width));
    const overflow=await runJS(`(()=> {
      const pairs=[['.wiz-main .group .stage-data-title','.stage-data-title'],
        ['.wiz-main .choice .cur, .wiz-main .choice .reason','.fval'],
        ['.wiz-main .fmeta .src span','.fmeta']];
      const entries=pairs.map(([selector, parent])=>{
        const el=document.querySelector(selector);
        return el && {el, box:el.closest(parent), saved:[...el.childNodes]};
      }).filter(Boolean);
      const failures=[];
      for(const {el} of entries)el.textContent='ДлинныйАртикулПоставщика0123456789'.repeat(7);
      for(const {el,box} of entries){
        const bounds=box.getBoundingClientRect();
        const range=document.createRange(); range.selectNodeContents(el);
        if([...range.getClientRects()].some(r=>r.right>bounds.right+1 || r.left<bounds.left-1))
          failures.push(el.className || el.tagName);
      }
      for(const {el,saved} of entries)el.replaceChildren(...saved);
      return {count:entries.length, failures};
    })()`);
    assert.ok(overflow.count>=2,"Stage fixture must have both an operation title and equipment content");
    assert.deepEqual(overflow.failures,[],"Text overflows its stage field at "+width+"px");
    assert.equal(await runJS("document.querySelector('.view').scrollWidth<=document.querySelector('.view').clientWidth+1"),true,
      "Stage workspace overflows horizontally at "+width+"px");
  }
  await viewport(1440,900);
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
  const route=()=>runJS("document.querySelector('.ops-edit').closest('.stage-data-block').open");
  const routeToggle="document.querySelector('.ops-edit').closest('.stage-data-block').querySelector('summary')";
  assert.equal(await route(),true);
  assert.ok(await runJS(routeToggle+".click();true"));
  await eventually(async()=>!(await route()));
  assert.equal(await runJS("document.querySelector('.ops-edit').getBoundingClientRect().height"),0,
    "Collapsed route occupies no space");
  assert.ok(await runJS(routeToggle+".focus();document.activeElement==="+routeToggle));
  for(const type of ["keyDown","keyUp"]) await call("Input.dispatchKeyEvent",{type,key:" ",code:"Space",windowsVirtualKeyCode:32,
    ...(type==="keyDown"?{text:" "}:{})});
  await eventually(route);
  assert.equal(await runJS("document.querySelector('.ops-edit .orow input.text').value"),third,
    "The unsaved route order survives closing and reopening");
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
  await eventually(()=>visible("16К20"));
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
  if(resolve(dir).startsWith(resolve(work)+sep+"technoai-smoke-")) {
    try { await rm(dir,{recursive:true,force:true,maxRetries:3,retryDelay:200}); }
    catch (error) {
      // Let the parent retry cleanup; don't mask the browser test result.
      if (process.platform !== "win32" || !["EBUSY","EPERM"].includes(error.code)) throw error;
      console.warn("Temporary browser profile is still locked; the launcher will retry cleanup.");
    }
  }
}
