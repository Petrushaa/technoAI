// Same-origin proxy: only the local FastAPI server and known route families.
export const runtime="nodejs";
export const dynamic="force-dynamic";
const families=new Set(["health","project","drawings","source","stock","calc","reference","ws","plant"]);
const receive=["content-type","content-disposition","content-length","content-range","accept-ranges","cache-control","x-content-type-options"];
const send=["content-type","range","if-range"];
// Запрос со страницы этого же сайта: Origin совпадает с адресом, по которому открыт сайт
// (Host или X-Forwarded-Host от nginx), либо указан в TECHNOAI_ALLOWED_ORIGINS через запятую.
const hostOf=v=>{try{return new URL(v).host.toLowerCase();}catch{return null;}};
function sameSite(request){
  const origin=request.headers.get("origin");
  if(!origin)return true;
  const host=hostOf(origin);
  if(!host)return false;
  const own=new Set([new URL(request.url).host.toLowerCase()]);
  for(const k of ["host","x-forwarded-host"])
    for(const v of (request.headers.get(k)||"").split(","))if(v.trim())own.add(v.trim().toLowerCase());
  for(const v of (process.env.TECHNOAI_ALLOWED_ORIGINS||"").split(","))if(hostOf(v.trim()))own.add(hostOf(v.trim()));
  return own.has(host)||/^(127\.0\.0\.1|localhost)(:\d+)?$/.test(host);
}
const single=24*1024*1024+131072, multi=96*1024*1024;
async function proxy(request,{params}){
  const {path}=await params;
  if(!Array.isArray(path)||!families.has(path[0])||path.length>9||
    path.some(p=>!(/^[a-zA-Z0-9._-]{1,90}$/.test(p))||p===".."||p==="."))
    return Response.json({detail:"Маршрут не найден"},{status:404});
  const port=Number(process.env.TECHNOAI_API_PORT||8010);
  if(!Number.isInteger(port)||port<1024||port>65535)return Response.json({detail:"Неверный порт FastAPI"},{status:503});
  const url=new URL("http://127.0.0.1:"+port+"/api/"+path.map(encodeURIComponent).join("/"));
  url.search=new URL(request.url).search;
  if(!["GET","HEAD","OPTIONS"].includes(request.method)&&!sameSite(request))
    return Response.json({detail:"Запрос с другого сайта отклонён. Если сайт открыт по своему адресу, добавьте его в TECHNOAI_ALLOWED_ORIGINS."},{status:403});
  const headers=new Headers();
  for(const key of send)if(request.headers.has(key)) headers.set(key,request.headers.get(key));
  // The delete credential is forwarded exclusively to the project-delete route.
  if(request.method==="DELETE"&&path[0]==="ws"&&path[1]==="projects"&&path.length===3&&
     request.headers.has("x-project-delete-key"))
    headers.set("x-project-delete-key",request.headers.get("x-project-delete-key"));
  // Загрузка нескольких файлов проекта — общий лимит больше, чем у одного PDF.
  const many=path[0]==="ws"&&path[1]==="projects"&&(path[2]==="upload"||(path.length===4&&path[3]==="files"));
  const question=path[0]==="ws"&&path[1]==="projects"&&path[3]==="parts"&&
    path[5]==="steps"&&path.length===8&&path[7]==="ask-question";
  const limit=question?16384:many?multi:single;
  const options={method:request.method,headers,cache:"no-store",redirect:"error",signal:AbortSignal.timeout(180000)};
  try{
    if(request.method!=="GET"&&request.method!=="HEAD"){
      const length=request.headers.get("content-length");
      if(length!==null&&(!/^\d{1,9}$/.test(length)||Number(length)>limit))
        return Response.json({detail:"Файл превышает лимит"},{status:413});
      // Apply a hard byte limit also to streamed bodies without a length header.
      const reader=request.body?.getReader();
      if(reader){
        const chunks=[]; let bytes=0;
        for(;;){
          const {value,done}=await reader.read();
          if(done)break;
          bytes+=value.byteLength;
          if(bytes>limit){await reader.cancel();return Response.json({detail:"Файл превышает лимит"},{status:413});}
          chunks.push(value);
        }
        options.body=Buffer.concat(chunks,bytes);
      }
    }
    const result=await fetch(url,options);
    const out=new Headers();
    for(const key of receive)if(result.headers.has(key))out.set(key,result.headers.get(key));
    if(result.headers.has("content-encoding"))out.delete("content-length");
    return new Response(request.method==="HEAD"||[204,205,304].includes(result.status)?null:result.body,{status:result.status,headers:out});
  }catch{
    return Response.json({detail:"Локальный FastAPI не ответил. Проверьте запуск TechnoAI."},{status:502});
  }
}
export {proxy as GET,proxy as POST,proxy as HEAD,proxy as PATCH,proxy as PUT,proxy as DELETE};
