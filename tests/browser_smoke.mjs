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
  if(process.env.TECHNOAI_TEST_EMPTY==="1"){
    await eventually(()=>visible("Локальный комплект не подключён"));
    await checkLayout(390,844,"catalog-empty");
    if(await visible("Открыть пример: Вал 1"))throw new Error("Example shown without catalog drawing");
    await typeValue(".quick-search input","Вал 1");
    if(await visible("Детали не найдены"))throw new Error("Empty kit shown as empty search");
    const pdfPath=join(dir,"test-text.pdf");
    const stream="BT /F1 14 Tf 20 100 Td (Synthetic text drawing) Tj ET\n";
    const objects=["<< /Type /Catalog /Pages 2 0 R >>","<< /Type /Pages /Count 1 /Kids [3 0 R] >>",
      "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 300 200] /Contents 4 0 R /Resources << /Font << /F1 5 0 R >> >> >>",
      "<< /Length "+stream.length+" >>\nstream\n"+stream+"endstream","<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>"];
    let pdf="%PDF-1.4\n";
    const offsets=objects.map((body,i)=>{const offset=pdf.length;pdf+=(i+1)+" 0 obj\n"+body+"\nendobj\n";return offset;});
    const xref=pdf.length;
    pdf+="xref\n0 6\n0000000000 65535 f \n"+offsets.map(n=>String(n).padStart(10,"0")+" 00000 n \n").join("")+
      "trailer\n<< /Size 6 /Root 1 0 R >>\nstartxref\n"+xref+"\n%%EOF\n";
    await writeFile(pdfPath,pdf);
    const {root}=await call("DOM.getDocument");
    const {nodeId}=await call("DOM.querySelector",{nodeId:root.nodeId,selector:'input[aria-label="Загрузить чертёж PDF"]'});
    if(!nodeId)throw new Error("Accessible PDF upload missing");
    await call("DOM.setFileInputFiles",{nodeId,files:[pdfPath]});
    await eventually(()=>visible("test-text.pdf"));
    await eventually(()=>runJS("Boolean(document.querySelector('iframe[src^=blob]'))"));
    await eventually(async()=>await visible("Данные для сверки")&&await visible("Не распознано"));
    if(await visible("В PDF не удалось получить текст для распознавания"))throw new Error("Partial recognition treated as no text");
    if(await visible("Открыть черновой маршрут"))throw new Error("Unsupported route offered for partial PDF");
    await clickText(".side-nav button","Разработка");
    await eventually(()=>runJS("Boolean(document.querySelector('.engineering form input[type=file]'))"));
    const formRoot=await call("DOM.getDocument");
    const formFile=await call("DOM.querySelector",{nodeId:formRoot.root.nodeId,selector:".engineering form input[type=file]"});
    await call("DOM.setFileInputFiles",{nodeId:formFile.nodeId,files:[pdfPath]});
    await eventually(()=>visible("Данные для сверки"));
    if(await runJS("!Array.from(document.querySelectorAll('.engineering form button')).find(e=>e.textContent==='Построить черновой маршрут')?.disabled"))
      throw new Error("Incomplete drawing can start a stored project");
    await clickText(".engineering form summary","Условия заказа · необязательно");
    await typeValue(".engineering form textarea","Учебные условия");
    const silent=join(dir,"no-text.pdf"), invalid=join(dir,"invalid.pdf");
    await writeFile(silent,pdf.replace("Synthetic text drawing"," ".repeat("Synthetic text drawing".length)));
    await writeFile(invalid,"not a PDF");
    await call("DOM.setFileInputFiles",{nodeId:formFile.nodeId,files:[silent]});
    await eventually(()=>visible("В PDF не удалось получить текст для распознавания"));
    if(!(await runJS("document.querySelector('.engineering form textarea').value==='Учебные условия'")))
      throw new Error("Replacing a PDF lost the order inputs");
    await call("DOM.setFileInputFiles",{nodeId:formFile.nodeId,files:[invalid]});
    await eventually(()=>runJS("Boolean(document.querySelector('.engineering form [role=alert]'))"));
    if(await visible("В PDF не удалось получить текст для распознавания"))throw new Error("Invalid PDF treated as PDF without text");
    if(browserExceptions.length)throw new Error("Page exceptions: "+browserExceptions.join(" / "));
    console.log("BROWSER_EMPTY_OK: empty kit, search, 390 px, synthetic text PDF");
  }else{
  try{await eventually(()=>runJS("document.querySelectorAll('.part-table tbody tr').length===4"),20000);}
  catch(e){console.log("Catalog diagnostics",await runJS("({body:document.body.innerText.slice(0,1000),scripts:[...document.scripts].filter(x=>x.src).length})"),browserExceptions);throw e;}
  await checkLayout(1440,900,"catalog-desktop");
  await eventually(()=>runJS("document.querySelector('[role=switch][aria-checked=false]')?.textContent.includes('Тёмная тема')"));
  const lightPanel = await runJS("getComputedStyle(document.querySelector('.catalog')).backgroundColor");
  await runJS("document.querySelector('[role=switch]').click(); true");
  await eventually(()=>runJS("document.documentElement.dataset.theme==='dark'&&document.querySelector('[role=switch]').ariaChecked==='true'"));
  if(await runJS("getComputedStyle(document.querySelector('.catalog')).backgroundColor")===lightPanel)throw new Error("Dark theme did not recolor the catalog");
  await checkLayout(390,844,"dark-catalog-mobile");
  await call("Page.reload");
  await eventually(()=>runJS("document.documentElement.dataset.theme==='dark'&&document.querySelector('[role=switch]')?.ariaChecked==='true'"),20000);
  await runJS("document.querySelector('[role=switch]').click(); true");
  await eventually(()=>runJS("!document.documentElement.dataset.theme&&document.querySelector('[role=switch]').ariaChecked==='false'"));
  console.log("THEME_OK: light, dark, persistence and mobile");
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
  await eventually(()=>visible("Сверьте данные чертежа"));
  await eventually(()=>visible("4,1 кг"));
  if(!(await visible("Отливка по чертежу")))throw new Error("Drawing facts are missing");
  await clickText(".drawing-action button","Открыть черновой маршрут");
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
  await viewport(390,844);
  await runJS("document.querySelector('.page-head input[type=file]').focus();true");
  await call("Input.dispatchKeyEvent",{type:"rawKeyDown",key:"Tab",code:"Tab",windowsVirtualKeyCode:9});
  await call("Input.dispatchKeyEvent",{type:"keyUp",key:"Tab",code:"Tab",windowsVirtualKeyCode:9});
  await eventually(()=>runJS("document.activeElement?.textContent.trim()==='Открыть пример: Вал 1'"));
  await call("Input.dispatchKeyEvent",{type:"keyDown",key:"Enter",code:"Enter",text:"\r",windowsVirtualKeyCode:13});
  await call("Input.dispatchKeyEvent",{type:"keyUp",key:"Enter",code:"Enter",windowsVirtualKeyCode:13});
  await eventually(()=>runJS("document.querySelector('h1')?.textContent==='Вал 1' && document.querySelector('.metadata')?.textContent.includes('00, рис. 1')"));
  await eventually(()=>runJS(`Boolean(document.querySelector('iframe[src^="/backend/source/"]'))`));
  await eventually(()=>visible("Сверьте исполнение 00"));
  await eventually(()=>visible("40xh8x2x9g"));
  await checkLayout(1440,900,"workflow-drawing");
  await clickText(".drawing-action button","Открыть черновой маршрут");
  await eventually(()=>runJS("Boolean(document.querySelector('[data-operation=turn]')?.getBoundingClientRect().width)"));
  await runJS("document.querySelector('[data-operation=turn]').click();true");
  await eventually(()=>visible("Оборудование: кандидаты"));
  if(await visible("Учебный пример"))throw new Error("Time form is visible in the setup stage");
  await checkLayout(1366,900,"operation-setup-desktop");
  if(!(await clickText(".pilot-overview button","Выбрать станок и инструмент")))throw new Error("Pilot resource action missing");
  await eventually(()=>runJS("document.activeElement===document.querySelector('#pilot-resources select')"));
  if(!(await runJS("document.querySelectorAll('#op-review select').length===0")))throw new Error("Duplicate pilot resource controls");
  await runJS("document.querySelector('[aria-controls=op-time]').click(); true");
  await runJS("document.querySelector('#pilot-cutting').open=true;document.querySelector('#pilot-geometry').open=true;true");
  await eventually(()=>visible("Учебный пример"));
  await eventually(()=>visible("Для начала расчёта заполните:"));
  await eventually(()=>visible("Поверхность и переход для операции 010"));
  await eventually(()=>visible("Отдельное основание Тпз"));
  if(!(await runJS("document.querySelector('[aria-describedby=turn-missing]')?.disabled")))throw new Error("Missing inputs do not disable turning calculation");
  await checkLayout(1440,900,"operation-desktop");
  const sourceInput="#op-time .packet > label > input";
  const stageDialogs=dialogs;
  if(!(await typeValue(sourceInput,"Проверка перехода между этапами")))throw new Error("Missing turning parameter source input");
  for(const width of [1366,390]){
    await viewport(width,844);
    for(let theme=0;theme<2;theme++){
      if(theme)await runJS("document.querySelector('[role=switch]').click();true");
      await clickText(".operation-actions button","Чертёж и источники");
      await eventually(()=>runJS("document.querySelector('.pilot-sources')?.open===true"));
      await checkLayout(width,844,"pilot-sources-"+width+"-"+theme);
      if(width===390&&!(await runJS("document.querySelector('.pilot-sources').getBoundingClientRect().width>=389"))){
        console.log("Panel size",await runJS("(()=>{const e=document.querySelector('.pilot-sources'),s=getComputedStyle(e);return {viewport:innerWidth,width:e.getBoundingClientRect().width,computed:s.width,max:s.maxWidth,box:s.boxSizing}})()"));
        throw new Error("Source panel is not full screen");
      }
      await runJS("document.querySelector('[aria-label=\x22Закрыть источник\x22]').click();true");
      await eventually(()=>runJS("document.activeElement?.textContent.includes('Чертёж и источники')"));
      if(!(await runJS("document.querySelector("+JSON.stringify(sourceInput)+").value==='Проверка перехода между этапами'")))throw new Error("Sources lost input");
    }
    await runJS("document.querySelector('[role=switch]').click();true");
  }
  if(process.env.TECHNOAI_TEST_ENGINEERING==="1"){
    await clickText(".pilot-overview button","Выбрать станок и инструмент");
    for(let i=0;i<2;i++)await runJS(`(()=>{const s=document.querySelectorAll('#pilot-resources select')[${i}];s.selectedIndex=1;s.dispatchEvent(new Event('change',{bubbles:true}));return true})()`);
    await clickText(".pilot-overview button","Уточнить исходные данные");
    const syntheticEvidence=["Учебная поверхность","Учебный переход","Синтетический тест","Учебный паспорт"];
    for(const [i,val] of syntheticEvidence.entries())await typeValue("#pilot-geometry .fields label:nth-child("+(i+1)+") input",val);
    await runJS("document.querySelector('#pilot-cutting').open=true;true");
    for(const [i,val] of ["50","120","90","0.25","2","100","500","400","0.4","10"].entries())
      await typeValue("#pilot-cutting > .fields label:nth-child("+(i+1)+") input",val);
    await clickText(".pilot-overview button","Рассчитать Тшт");
    await eventually(()=>runJS("document.querySelector('.pilot-times').textContent.includes('3,08')"));
    await typeValue("#pilot-cutting > .fields label:nth-child(8) input","300");
    await eventually(()=>visible("Требует пересчёта"));
    await clickText(".pilot-overview button","Пересчитать Тшт");
    await eventually(()=>runJS("document.querySelector('.pilot-times').textContent.includes('3,96')"));
    await clickText(".pilot-overview button","Сохранить сверку");
    await runJS("document.querySelector('#review input[type=checkbox]').click();true");
    await clickText("#review button","Сохранить сверку");
    await eventually(()=>visible("Проверка операции и исходные данные сохранены."));
    await runJS("document.querySelector('[aria-controls=op-time]').click();true");
    console.log("PILOT_010_OK: scoped resources, grouped inputs, themes, sources, recalculation and real save to test DB");
  }
  await checkLayout(320,800,"operation-time-next-narrow");
  if(!(await clickText("#op-time .stage-next","Далее")))throw new Error("Time is missing its Next button");
  await eventually(()=>visible("Решение технолога"));
  await eventually(()=>runJS("document.activeElement?.getAttribute('aria-controls')==='op-review'"));
  if(dialogs!==stageDialogs)throw new Error("Next unexpectedly asked to discard the input");
  await runJS("document.querySelector('[aria-controls=op-time]').click(); true");
  await eventually(()=>runJS("!document.querySelector('#op-time').hidden && document.querySelector("+JSON.stringify(sourceInput)+")?.value==='Проверка перехода между этапами'"));
  await viewport(1440,900);
  await clickText(".operation-detail button","Учебный пример");
  await eventually(async()=>await visible("3,564")&&await visible("4,164"));
  if(!(await clickText("#op-time .stage-next","Далее")))throw new Error("Could not move from time to review");
  await eventually(()=>visible("Решение технолога"));
  if(await visible("Учебный пример"))throw new Error("Time form is visible in the review stage");
  await typeValue("#review label:nth-of-type(2) textarea","Тестовая несохранённая заметка");
  await runJS("document.querySelector('[aria-controls=op-time]').click(); true");
  await eventually(()=>visible("3,564"));
  await runJS("document.querySelector('[aria-controls=op-review]').click(); true");
  await eventually(()=>runJS("document.querySelector('#review label:nth-of-type(2) textarea')?.value==='Тестовая несохранённая заметка'"));
  await viewport(390,844);
  await eventually(()=>runJS("document.querySelector('.mobile-operation select')?.getBoundingClientRect().width > 0 && !document.querySelector('.operations').getBoundingClientRect().width"));
  await checkLayout(390,844,"operation-mobile");
  await checkLayout(320,800,"operation-narrow");
  const dialogsBefore=dialogs;
  await runJS("(()=>{const s=document.querySelector('.mobile-operation select');s.selectedIndex=0;s.dispatchEvent(new Event('change',{bubbles:true}));return true;})()");
  await eventually(()=>dialogs>dialogsBefore);
  await eventually(()=>runJS("document.querySelector('.mobile-operation select')?.value==='turn'"));
  if(!(await visible("Решение технолога")))throw new Error("Cancel from mobile picker changed the stage");
  await clickText(".page-head button","Выгрузка XLSX");
  await eventually(()=>visible("Несохранённые изменения текущей операции в файл не попадут."));
  await eventually(()=>runJS("document.querySelector('.export-preview[open] [data-testid=export]')?.textContent.includes('Скачать черновик XLSX')"));
  await checkLayout(320,800,"workflow-export");
  await runJS("document.querySelector('[aria-label=\x22Закрыть выгрузку\x22]').click(); true");
  await eventually(()=>runJS("!document.querySelector('.export-preview')"));
  await eventually(()=>visible("Не сохранено"));
  await clickText(".card-tools .back","К деталям");
  await eventually(()=>visible("Тестовая несохранённая заметка").then(v=>v||runJS("document.querySelector('#review label:nth-of-type(2) textarea')?.value==='Тестовая несохранённая заметка'")));
  if(dialogs<1)throw new Error("Missing unsaved-operation confirmation");
  confirmLeave=true;
  await clickText(".card-tools .back","К деталям");
  await eventually(()=>runJS("document.querySelectorAll('.part-table tbody tr').length===4"));
  await viewport(390,844);
  await clickText(".row-title","Вал 1");
  await eventually(()=>runJS("document.querySelector('.mobile-operation select')?.options.length===8"));
  await runJS("(()=>{const s=document.querySelector('.mobile-operation select');s.value='turn';s.dispatchEvent(new Event('change',{bubbles:true}));return true;})()");
  await eventually(()=>runJS("document.querySelector('.operation-head h2')?.textContent.includes('Точение')"));
  await runJS("document.querySelector('.operation-pagination button:last-child').click();true");
  await eventually(()=>runJS("document.querySelector('.operation-head h2')?.textContent.includes('отверстий')"));
  // Exercise the post-save navigation without writing to the user's local review database.
  let savedReview;
  ws.addEventListener("message",e=>{
    const event=JSON.parse(e.data);
    if(event.method!=="Fetch.requestPaused")return;
    const {request,requestId}=event.params;
    if(request.method!=="POST"){void call("Fetch.continueRequest",{requestId});return;}
    savedReview=JSON.parse(request.postData);
    const body=Buffer.from(JSON.stringify({...savedReview,stale:false,updated:"2026-12-12T00:00:00Z"})).toString("base64");
    void call("Fetch.fulfillRequest",{requestId,responseCode:200,responseHeaders:[{name:"Content-Type",value:"application/json"}],body});
  });
  await call("Fetch.enable",{patterns:[{urlPattern:appUrl+"backend/drawings/*/review"}]});
  await runJS("document.querySelector('[aria-controls=op-review]').click();true");
  await runJS("(()=>{const box=document.querySelector('#review input[type=checkbox]'); if(!box.checked)box.click(); return true;})()");
  await clickText("#review button","Сохранить проверку");
  await eventually(()=>visible("Открыть операцию 020"));
  if(!savedReview?.checked)throw new Error("Review state was not submitted");
  await clickText("#review button","Открыть операцию 020");
  await eventually(()=>runJS("document.querySelector('.operation-head h2')?.textContent.includes('резьб')"));
  await call("Fetch.disable");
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
  if(process.env.TECHNOAI_TEST_ENGINEERING==="1"){
    console.log("Browser smoke: automatic engineering");
    await viewport(1440,900);
    await clickText(".side-nav button","Разработка");
    await eventually(()=>runJS("document.querySelector('.engineering select[required]')?.options.length===3"));
    await clickText(".synthetic-review summary","Учебная проверка техмаршрута · GigaCowork");
    await clickText(".synthetic-review button","Выдать пакет JSON");
    await eventually(()=>runJS("document.querySelectorAll('.synthetic-review textarea').length===3"));
    const packet=await runJS("JSON.parse(document.querySelectorAll('.synthetic-review textarea')[1].value)");
    const demoReply={version:1,package_id:packet.package_id,fingerprint:packet.fingerprint,synthetic:true,operation:"015",
      remarks:[{field:"actual_rpm",type:"missing",text:"Учебное замечание об оборотах."},
              {field:"setup_min",type:"missing_source",text:"Учебное замечание о Тпз."}]};
    await typeValue(".synthetic-review textarea:not([readonly])",JSON.stringify(demoReply));
    await clickText(".synthetic-review button","Импортировать замечания");
    await eventually(()=>visible("Учебное замечание о Тпз."));
    if(!(await visible("Тшт — —")))throw new Error("Import modified demo time");
    await typeValue(".synthetic-review input[type=number]","400");
    await typeValue(".synthetic-review input:not([type=number])","Учебный замер");
    await clickText(".synthetic-review button","Подтвердить и пересчитать");
    await eventually(async()=>await visible("Тшт — 3,08 мин")&&await visible("Тпз — не подтверждено"));
    console.log("SYNTHETIC_REVIEW_OK: manual exchange fixture, explicit confirmation, no setup time");
    await runJS(`(()=>{const s=document.querySelector(".engineering form select");s.value=[...s.options].find(o=>o.text==="Вал 1").value;s.dispatchEvent(new Event("change",{bubbles:true}));return true})()`);
    await eventually(()=>runJS("Array.from(document.querySelectorAll('.engineering button')).some(e=>e.textContent==='Построить черновой маршрут'&&!e.disabled)"));
    await clickText(".engineering button","Построить черновой маршрут");
    await eventually(()=>visible("проект v1"));
    await clickText(".eng-tabs button","Маршрут");
    await runJS("document.querySelector('.engineering section>details').open=true;true");
    await eventually(()=>visible("Станок — Нет назначения. Инструмент — Нет назначения."));
    if(await visible("ЗАКЛЕПКИ К ПИЛАМ"))throw new Error("Unclassified stock item shown for operation 005");
    await checkLayout(320,800,"engineering-summary");
    await clickText(".eng-tabs button","Маршрут");
    await eventually(()=>runJS("document.querySelectorAll('.engineering section>details').length>=8"));
    await clickText(".eng-tabs button","Замечания");
    await eventually(()=>visible("Центр замечаний"));
    await clickText(".eng-tabs button","Источники");
    await eventually(()=>runJS("Boolean(document.querySelector('.engineering iframe'))"));
    await clickText(".eng-tabs button","Сравнение");
    await eventually(()=>visible("Варианты назначения оборудования"));
    await clickText(".eng-tabs button","What-If");
    await runJS("document.querySelector('.engineering fieldset input').click();true");
    await clickText(".engineering button","Рассчитать симуляцию");
    await eventually(()=>visible("ещё не сохранён"));
    await checkLayout(390,844,"engineering-preview");
    await clickText(".engineering button","Отменить симуляцию");
    await eventually(()=>visible("Моделирование условий"));
    await runJS("document.querySelector('.engineering fieldset input').click();true");
    await clickText(".engineering button","Рассчитать симуляцию");
    await eventually(()=>visible("ещё не сохранён"));
    await clickText(".engineering button","Применить как новую версию");
    await eventually(()=>visible("проект v2"));
    await clickText(".eng-tabs button","What-If");
    await runJS(`(()=>{const s=[...document.querySelectorAll(".engineering section select")][0];s.value="profile";s.dispatchEvent(new Event("change",{bubbles:true}));return true})()`);
    await runJS(`(()=>{const s=[...document.querySelectorAll(".engineering section select")][1];s.value="demo-limited";s.dispatchEvent(new Event("change",{bubbles:true}));return true})()`);
    await clickText(".engineering button","Рассчитать симуляцию");
    await eventually(()=>runJS("[...document.querySelectorAll('.engineering button')].some(b=>b.textContent.trim()==='Применить как новую версию'&&!b.disabled)"));
    if(!(await visible("Ограниченный парк (синтетическое)")))throw new Error("Profile switch preview missing");
    await clickText(".engineering button","Применить как новую версию");
    await eventually(()=>visible("проект v3"));
    const versionSelect=(version)=>runJS(`(()=>{const s=[...document.querySelectorAll(".engineering .card-tools select")][1];s.value="${version}";s.dispatchEvent(new Event("change",{bubbles:true}));return true})()`);
    await versionSelect(1);
    await eventually(()=>visible("Историческая версия"));
    await versionSelect(3);
    await eventually(()=>visible("проект v3"));
    await clickText(".engineering button","Предпросмотр XLSX");
    await eventually(()=>visible("Скачать проект XLSX"));
    const saved=await fetch(appUrl+"backend/project/work").then(r=>r.json());
    const exported=await fetch(appUrl+"backend/project/work/"+saved[0].id+"/export.xlsx?version=3");
    if(!exported.ok||Buffer.from(await exported.arrayBuffer()).subarray(0,2).toString()!=="PK")throw new Error("Engineering XLSX failed");
    await clickText(".engineering button","Скачать проект XLSX");
    await eventually(()=>runJS("[...document.querySelectorAll('.engineering button')].some(b=>b.textContent.trim()==='Настроить операции вручную'&&!b.disabled)"));
    await clickText(".engineering button","Настроить операции вручную");
    await eventually(()=>visible("Чертёж и факты"));
    console.log("ENGINEERING_OK: Valve 1, results, PDF, issues, comparison, cancel/apply, profile switch and XLSX");
  }
  if(browserExceptions.length)throw new Error("Page exceptions: "+browserExceptions.join(" / "));
  console.log("BROWSER_OK: catalog/search/empty results, 1440/390/320 px, filter persistence, PDF drawer, drawing data, confirmation, Excel, times, guided drawing and export, missing inputs, operation stages, mobile picker, stock and allowance");
  }

} finally {
  if(browserError && process.env.TECHNOAI_TEST_DEBUG==="1")console.log("Headless diagnostics:",browserError);
  ws?.close(); child.kill();
  if(resolve(dir).startsWith(resolve(tmpdir())+sep+"technoai-smoke-")){
    // Only the fresh browser profile created above, never a user's profile.
    try{await rm(dir,{recursive:true,force:true,maxRetries:3,retryDelay:120});}catch{}
  }
}
