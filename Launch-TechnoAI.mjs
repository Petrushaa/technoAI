import {spawn} from "node:child_process";
import {existsSync} from "node:fs";
import {createConnection} from "node:net";
import {join} from "node:path";
import {fileURLToPath} from "node:url";
const root=fileURLToPath(new URL(".",import.meta.url));
const web=join(root,"web"), next=join(web,"node_modules","next","dist","bin","next");
const py=join(root,".venv","Scripts","python.exe");
const python=existsSync(py)?py:"python";
function readPort(k,fallback){
  const n=Number(process.env[k]||fallback);
  if(!Number.isInteger(n)||n<1024||n>65535)throw new Error("Invalid local port: "+k);
  return n;
}
const wp=readPort("TECHNOAI_WEB_PORT",3000),ap=readPort("TECHNOAI_API_PORT",8010);
if(wp===ap)throw new Error("Web and API ports must differ.");
const origin="http://127.0.0.1:"+wp, api="http://127.0.0.1:"+ap+"/api/health";
const services=[];
const browserTest=process.argv.includes("--browser-test");
const emptyTest=browserTest&&process.env.TECHNOAI_TEST_EMPTY==="1";
const verify=browserTest||process.argv.includes("--verify");
const noBrowser=verify||process.argv.includes("--no-browser");
const env={...process.env,NEXT_TELEMETRY_DISABLED:"1",TECHNOAI_API_PORT:String(ap),TECHNOAI_WEB_PORT:String(wp)};
const nap=ms=>new Promise(r=>setTimeout(r,ms));
async function health(url){
  try{const r=await fetch(url,{signal:AbortSignal.timeout(1800)});if(!r.ok)return false;
    const d=await r.json();return d.ok===true&&d.mode==="local"&&d.release===false;}catch{return false;}
}
async function awaitHealth(url){
  const until=Date.now()+35000;
  while(!(await health(url))){
    if(Date.now()>until||services.some(s=>s.failed))throw new Error("Could not start TechnoAI. See the messages above.");
    await nap(450);
  }
}
function busy(port){
  return new Promise(ok=>{
    const socket=createConnection({host:"127.0.0.1",port}); socket.setTimeout(800);
    socket.once("connect",()=>{socket.destroy();ok(true);});
    socket.once("timeout",()=>{socket.destroy();ok(false);});
    socket.once("error",()=>ok(false));
  });
}
function launch(bin,args,cwd){
  const child=spawn(bin,args,{cwd,env,stdio:"inherit",windowsHide:true});
  const run={child,failed:false};
  child.once("error",e=>{run.failed=true;console.error(e.message);});
  child.once("exit",()=>{run.failed=true;});
  services.push(run);
}
function stop(code){
  for(const s of services)if(!s.failed)s.child.kill();
  process.exitCode=code;
}
process.on("SIGINT",()=>{stop(0);process.exit(0);});
process.on("SIGTERM",()=>{stop(0);process.exit(0);});
try{
  if(!existsSync(next))throw new Error("Missing Next.js dependencies. See README.md.");
  if(browserTest&&(env.TECHNOAI_TEST_ENGINEERING==="1"||emptyTest)){
    if(!env.TECHNOAI_REVIEW_DB||existsSync(env.TECHNOAI_REVIEW_DB)||await busy(ap)||await busy(wp)){
      throw new Error("Isolated browser tests require a new database path and free web/API ports.");
    }
  }
  if(!(await health(api))){
    if(await busy(ap))throw new Error("Port "+ap+" is already in use.");
    launch(python,["-m","backend.serve"],root);
  }
  await awaitHealth(api);
  if(!(await health(origin+"/backend/health"))){
    if(await busy(wp))throw new Error("Port "+wp+" is already in use.");
    const mode=existsSync(join(web,".next","BUILD_ID"))?"start":"dev";
    launch(process.execPath,[next,mode,"--hostname","127.0.0.1","--port",String(wp)],web);
  }
  await awaitHealth(origin+"/backend/health");
  console.log("\nTechnoAI: "+origin+" (Ctrl+C to stop)\n");
  if(verify){
    const landing=await fetch(origin,{signal:AbortSignal.timeout(8000)});
    if(!landing.ok)throw new Error("Next.js page unavailable");
    const result=await fetch(origin+"/backend/project",{signal:AbortSignal.timeout(30000)});
    if(!result.ok)throw new Error("Project API unavailable");
    const project=await result.json();
    if(emptyTest&&project.drawings.length!==0)throw new Error("Expected an empty catalog");
    if(!emptyTest){
    if(project.drawings.length<1)throw new Error("No drawings loaded");
    const first=project.drawings[0].id;
    const pdf=await fetch(origin+"/backend/source/"+first,{headers:{Range:"bytes=0-4"}});
    if(pdf.status!==206||await pdf.text()!=="%PDF-")throw new Error("PDF range fetch failed");
    const excel=await fetch(origin+"/backend/drawings/"+first+"/export.xlsx",{signal:AbortSignal.timeout(10000)});
    const file=Buffer.from(await excel.arrayBuffer());
    if(!excel.ok||file.subarray(0,2).toString()!=="PK")throw new Error("XLSX download failed");
    const pdfFull=await fetch(origin+"/backend/source/"+first,{signal:AbortSignal.timeout(8000)});
    if(!pdfFull.ok)throw new Error("PDF download failed");
    const form=new FormData();
    form.set("file",new Blob([await pdfFull.arrayBuffer()],{type:"application/pdf"}),"probe.pdf");
    const upload=await fetch(origin+"/backend/drawings/upload",{method:"POST",body:form,signal:AbortSignal.timeout(15000)});
    if(!upload.ok||!(await upload.json()).temporary)throw new Error("PDF upload through Next.js failed");
    console.log("LAUNCH_OK: "+project.drawings.length+" drawings, "+project.files.length+" files; PDF range, PDF upload and XLSX OK");
    }
    if(browserTest){
      const worker=spawn(process.execPath,["tests/browser_smoke.mjs"],{cwd:root,env,stdio:"inherit",windowsHide:true});
      const result=await new Promise(resolve=>{
        const timer=setTimeout(()=>{worker.kill();resolve(1)},55000);
        worker.once("error",()=>{clearTimeout(timer);resolve(1);});
        worker.once("exit",code=>{clearTimeout(timer);resolve(code??1);});
      });
      if(result!==0)throw new Error("Browser checks failed.");
    }
    stop(0);process.exit(0);
  }
  if(!noBrowser&&process.platform==="win32"){
    const b=spawn("explorer.exe",[origin],{stdio:"ignore",windowsHide:true,detached:true});
    b.on("error",()=>{});b.unref();
  }
  if(services.length){
    await new Promise(resolve=>{for(const {child} of services)child.once("exit",resolve);});
    stop(0);
  }
}catch(e){console.error(e.message);stop(1);}
