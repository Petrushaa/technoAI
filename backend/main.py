from datetime import datetime, timezone
from hashlib import sha256
from pathlib import Path
import json,os,re,sqlite3
from fastapi import FastAPI, File, Form, HTTPException, Request, UploadFile
from fastapi.responses import FileResponse, Response
from starlette.middleware.trustedhost import TrustedHostMiddleware
from pydantic import BaseModel, Field, ValidationError
from .production import DevelopmentInput, PRESETS
from .orchestrator import develop, preset_revision
from .recommendations import with_recommendations
from .sources import ROOT, bundle, resolve_files, get_id, read_pdf, drawing_geometry, TECH_PDF
from .engine import RULES, analyze_drawing, stock_candidates
from .equipment_identity import find_machine
from .calc import AllowanceInput, TurningInput, NormInput, allowance, turning, norm, DEMO
from .export import route_workbook
from .turn_review import TurnEvidence, scope_times
from .public_norms import PublicInput, public_estimate, example, CATALOG

app=FastAPI(title="TechnoAI • локальный помощник технолога",docs_url=None,redoc_url=None)
app.add_middleware(TrustedHostMiddleware, allowed_hosts=["127.0.0.1","localhost"])
DB=Path(os.environ["TECHNOAI_REVIEW_DB"]) if "TECHNOAI_REVIEW_DB" in os.environ else ROOT/"runtime"/"reviews.sqlite3"
OK_ORIGIN=re.compile(r"^https?://(?:127\.0\.0\.1|localhost)(?::[0-9]{1,5})?$", re.I)


# Keep loopback access by default; deployed frontends must be opted in explicitly.
ORIGIN_ENV = "TECHNOAI_ALLOWED_ORIGINS"
PUBLIC_ORIGIN = re.compile(
    r"https?://[a-z0-9](?:[a-z0-9.-]*[a-z0-9])?(?::([0-9]{1,5}))?"
)


def parse_allowed_origins(value: str) -> frozenset[str]:
    origins = frozenset(item.strip().lower() for item in value.split(",") if item.strip())
    for origin in origins:
        match = PUBLIC_ORIGIN.fullmatch(origin)
        if not match or (match[1] and not 1 <= int(match[1]) <= 65535):
            raise ValueError(f"{ORIGIN_ENV} must contain exact HTTP(S) origins without paths or wildcards")
    return origins


ALLOWED_ORIGINS = parse_allowed_origins(os.environ.get(ORIGIN_ENV, ""))


def write_origin_allowed(origin: str) -> bool:
    return bool(OK_ORIGIN.fullmatch(origin)) or origin.lower() in ALLOWED_ORIGINS


@app.middleware("http")
async def local_write(request:Request, call_next):
    origin=request.headers.get("origin")
    if request.method not in ("GET","HEAD","OPTIONS") and origin and not write_origin_allowed(origin):
        return Response("Local requests only",status_code=403)
    length=request.headers.get("content-length","0")
    if len(length)>10 or not length.isascii() or not length.isdecimal(): return Response("Invalid length",status_code=400)
    multi=request.url.path=="/api/ws/projects/upload" or (request.url.path.startswith("/api/ws/projects/") and request.url.path.endswith("/files"))
    if request.method not in ("GET","HEAD","OPTIONS") and int(length)>(96*1024*1024 if multi else TECH_PDF+131072):
        return Response("File too large",status_code=413)
    response=await call_next(request)
    response.headers["X-Content-Type-Options"]="nosniff"
    response.headers["Cache-Control"]="no-store"
    return response

class DraftInput(BaseModel):
    operation:str=Field(max_length=45)
    note:str=Field(default="",max_length=2000)
    transitions:str=Field(default="",max_length=3000)
    machine_key:str|None=Field(default=None,max_length=24)
    tool_key:str|None=Field(default=None,max_length=24)
    checked:bool=False
    calculation:TurningInput|None=None
    norm:NormInput|None=None
    public:PublicInput|None=None
    turn_evidence:TurnEvidence|None=None
    source_revision:str|None=Field(default=None,max_length=64)

def get_project(doc_id):
    data=bundle()
    d=next((x for x in data["drawings"] if x["id"]==doc_id),None)
    if not d: raise HTTPException(404,"Чертёж не найден в комплекте")
    return d,data

def doc_fingerprint(d,data):
    rule_hash=sha256(json.dumps(RULES,sort_keys=True,ensure_ascii=False).encode()).hexdigest()
    return sha256(f'{d["sha256"]}:{data["source_version"]}:{rule_hash}:{CATALOG["version"]}:time-v2'.encode()).hexdigest()

def drafts(doc_id, d, data, route=None):
    if not DB.exists(): return {}
    fingerprint=doc_fingerprint(d,data)
    with sqlite3.connect(DB) as con:
        try:
            rows=con.execute("SELECT operation, content, updated, signature FROM draft WHERE document=? ORDER BY updated DESC, rowid DESC",
                             (doc_id,)).fetchall()
        except sqlite3.OperationalError as exc:
            if "no such table" not in str(exc): raise
            return {}
    out={}
    for k,v,u,sig in rows:
        rec={**json.loads(v),"updated":u,"stale":sig!=fingerprint}
        if k not in out or (out[k]["stale"] and not rec["stale"]):out[k]=rec
    if out:
        route = route or analyze_drawing(d,data)
        for op in route["operations"]:
            rec = out.get(op["id"])
            if not rec or rec["stale"]:
                continue
            for field, kind in (("machine_key","equipment"),("tool_key","tools")):
                if not rec.get(field):
                    continue
                known = (find_machine(op[kind], rec[field]) if kind == "equipment"
                         else any(r["key"] == rec[field] for r in op[kind]))
                if not known:
                    rec.update(stale=True, recheck_reason="Прежний ресурс не проходит текущий отбор. Перепроверьте назначение.")
    return out

@app.get("/api/health")
def health():
    return {"ok":True,"mode":"local","release":False}

def catalog_entry(doc,data):
    route=analyze_drawing(doc,data)
    saved=drafts(doc["id"],doc,data,route)
    ops={op["id"] for op in route["operations"]}
    active=[v for k,v in saved.items() if k in ops and not v["stale"]]
    stale=any(v["stale"] for v in saved.values())
    checked=sum(1 for v in active if v.get("checked"))
    progress="stale" if stale else "reviewed" if ops and checked==len(ops) else "working" if active else "fresh"
    return {"id":doc["id"],"name":doc["name"],"title":route["title"],
            "material":next((f["value"] for f in route["facts"] if f["label"]=="Материал"),None),
            "variant":route["variant"]["variant"] if route["variant"] else None,
            "figure":route["variant"]["figure"] if route["variant"] else None,
            "operations":len(ops),"checked":checked,"progress":progress}

@app.get("/api/project")
def project():
    data=bundle()
    return {"presets":[{**p,"revision":preset_revision(key)} for key,p in PRESETS.items()],
            "files":data["files"],"drawings":[catalog_entry(x,data) for x in data["drawings"]],
            "task":data["task"],"stock":{"file":data["stock"]["file"],"date":data["stock"]["date"],"rows":len(data["stock"]["rows"])},
            "warnings":data["warnings"],"public_sources":CATALOG,"method":RULES["method"] if ".djvu" in data["curated"] else None}

@app.get("/api/drawings/{doc_id}")
def drawing(doc_id:str):
    d,data=get_project(doc_id)
    route=analyze_drawing(d,data)
    return {**route,"source_revision":doc_fingerprint(d,data),"reviews":drafts(doc_id,d,data,route)}

def run_development(doc, data, options):
    revision = doc_fingerprint(doc, data)
    if options.source_revision is not None and options.source_revision != revision:
        raise HTTPException(409, "Изменились исходники. Обновите проект перед пересчётом.")
    if options.preset_revision is not None and options.preset_revision != preset_revision(options.preset_id):
        raise HTTPException(409, "Изменился производственный пресет. Обновите проект перед пересчётом.")
    reviews = {} if doc.get("uploaded") else drafts(doc["id"], doc, data)
    return with_recommendations(develop(doc, data, reviews, revision, options))

@app.post("/api/drawings/{doc_id}/develop")
def develop_drawing(doc_id: str, options: DevelopmentInput):
    doc, data = get_project(doc_id)
    return run_development(doc, data, options)

@app.post("/api/drawings/upload")
def upload(file:UploadFile=File(...), development: str | None = Form(default=None)):
    name=(file.filename or "Чертёж.pdf").replace("\\","/").rsplit("/",1)[-1][:180]
    if not name.lower().endswith(".pdf"): raise HTTPException(415,"Загрузите PDF")
    b=file.file.read(TECH_PDF+1)
    if len(b)>TECH_PDF: raise HTTPException(413,"Загрузите PDF до 24 МБ")
    if not b.startswith(b"%PDF-"): raise HTTPException(415,"Файл не является PDF")
    fragments=[]
    try: pages=read_pdf(b,fragments=fragments)
    except Exception: raise HTTPException(422,"Не удалось прочитать PDF")
    digest = sha256(b).hexdigest()
    doc = {"id":digest[:20],"name":name,"pages":pages,"fragments":fragments,"uploaded":True,"sha256":digest,
           **drawing_geometry(b, pages)}
    data = bundle()
    if development is not None:
        try:
            options = DevelopmentInput.model_validate_json(development)
        except ValidationError:
            raise HTTPException(422, "Проверьте параметры автоматической разработки.") from None
        return run_development(doc, data, options)
    return {**analyze_drawing(doc,data),"temporary":True,"reviews":{}}

@app.api_route("/api/source/{doc_id}",methods=["GET","HEAD"])
def original(doc_id:str):
    path=next((p for p in resolve_files() if get_id(p)==doc_id and p.suffix.lower()==".pdf"),None)
    if not path: raise HTTPException(404,"PDF не найден")
    return FileResponse(path,media_type="application/pdf",filename=path.name,content_disposition_type="inline")

@app.get("/api/stock")
def stock(q:str):
    if not 3<=len(q.strip())<=120: raise HTTPException(422,"Введите от 3 до 120 символов")
    data=bundle()
    return {"date":data["stock"]["date"],"matches":stock_candidates(data,re.escape(q.strip()),50)}

@app.get("/api/reference/turning/example")
def reference_example():
    return example()

@app.post("/api/reference/turning")
def reference_estimate(v:PublicInput):
    return public_estimate(v)

@app.post("/api/calc/turn")
def calc_turn(v:TurningInput):
    try: return turning(v)
    except (ValueError,OverflowError,ZeroDivisionError): raise HTTPException(422,"Проверьте порядок величин исходных данных")

@app.get("/api/calc/demo")
def demo():
    return turning(TurningInput(**DEMO))

@app.post("/api/calc/norm")
def calc_norm(v:NormInput):
    return norm(v)

@app.post("/api/calc/allowance")
def calc_allowance(v:AllowanceInput):
    return allowance(v)

@app.post("/api/drawings/{doc_id}/review")
def save_review(doc_id:str,user:DraftInput):
    d,data=get_project(doc_id)
    route=analyze_drawing(d,data)
    fingerprint=doc_fingerprint(d,data)
    if user.source_revision is not None and user.source_revision!=fingerprint:
        raise HTTPException(409,"Набор исходников изменился. Обновите страницу, прежде чем сохранять.")
    if sum(x is not None for x in (user.calculation,user.norm,user.public))>1:
        raise HTTPException(422,"Укажите один метод расчёта на операцию.")
    if user.public:
        if user.operation!="turn" or not user.public.applicability_note.strip():
            raise HTTPException(422,"Справочный расчёт применим только к токарной операции при указанном основании.")
        check=public_estimate(user.public)
        if check["t_setup_min"] is None and check["t_handling_min"] is None:
            raise HTTPException(422,"Нет применимых ячеек справочника для сохранения.")
    op=next((x for x in route["operations"] if x["id"]==user.operation),None)
    if op is None: raise HTTPException(422,"Операция не найдена")
    machine=find_machine(op["equipment"], user.machine_key)
    tool=next((x for x in op["tools"] if x["key"]==user.tool_key),None)
    if (user.machine_key and not machine) or (user.tool_key and not tool):
        raise HTTPException(409,"Номенклатура или каталог изменились; обновите страницу и сверьте выбор.")
    if user.calculation:
        if user.operation!="turn" or user.calculation.demo: raise HTTPException(422,"Учебный расчёт нельзя сохранить как производственный черновик")
        calc_turn(user.calculation)
    if (user.calculation and not user.calculation.input_source.strip()) or (user.norm and not user.norm.input_source.strip()):
        raise HTTPException(422,"Перед сохранением расчёта укажите источник исходных данных")
    DB.parent.mkdir(exist_ok=True)
    t=datetime.now(timezone.utc).isoformat()
    value={**user.model_dump(),"selected_machine":machine,"selected_tool":tool}
    if op.get("turning_scope") and user.calculation:
        value["calculation"]=user.calculation.model_dump(exclude_unset=True)
    old=drafts(doc_id,d,data,route).get(user.operation)
    if old and not old["stale"] and (old.get("machine_key"),old.get("tool_key"))!=(user.machine_key,user.tool_key):
        for field in ("calculation","norm","public"):
            if value[field] and value[field]==old.get(field):
                value[field]=None
                value["checked"]=False
                value["recheck_reason"]="Ресурс изменился. Прежнее время требует повторной сверки."
        if value["turn_evidence"] and value["turn_evidence"]==old.get("turn_evidence"):
            value["turn_evidence"]=None
            value["checked"]=False
            value["recheck_reason"]="Ресурс изменился. Перепроверьте исходные данные перехода."
    with sqlite3.connect(DB) as con:
        con.execute("CREATE TABLE IF NOT EXISTS draft (document TEXT, signature TEXT, operation TEXT, content TEXT, updated TEXT, PRIMARY KEY(document, signature, operation))")
        con.execute("INSERT OR REPLACE INTO draft VALUES (?,?,?,?,?)",
                    (doc_id,fingerprint,user.operation,json.dumps(value,ensure_ascii=False),t))
    return {**value,"updated":t,"stale":False}

@app.get("/api/drawings/{doc_id}/export.xlsx")
def xlsx_export(doc_id:str):
    d,data=get_project(doc_id)
    reviews=drafts(doc_id,d,data)
    current={k:v for k,v in reviews.items() if not v["stale"]}
    calcs={k:turning(TurningInput(**v["calculation"])) for k,v in current.items() if v.get("calculation")}
    calcs.update({k:norm(NormInput(**v["norm"])) for k,v in current.items() if v.get("norm")})
    calcs.update({k:public_estimate(PublicInput(**v["public"])) for k,v in current.items() if v.get("public")})
    route=analyze_drawing(d,data)
    for op in route["operations"]:
        key=op["id"]
        if op.get("turning_scope") and key in calcs:
            review=current[key]
            method=next(k for k in ("calculation","norm","public") if review.get(k))
            result=calcs[key]
            calcs[key]=scope_times(result,review[method],review,method)
    body=route_workbook(route,reviews,calcs,data["task"])
    return Response(body,media_type="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
                    headers={"Content-Disposition":"attachment; filename=TechnoAI-route-draft.xlsx"})


from .workflow import router as workflow_router
from . import plant_api, workspace_api
from .plant_store import PlantStore, SHARED_MACHINE_NAME, SHARED_STOCK_NAME
from .workspace import Workspace

app.include_router(workflow_router)
plant_api.STORE = PlantStore(DB, bundle, equipment_file=DB.parent / "shared-plant" / SHARED_MACHINE_NAME,
                            stock_file=Path(__file__).resolve().parents[1] / "references" / SHARED_STOCK_NAME)
workspace_api.WS = Workspace(DB, bundle, plant_api.STORE)
app.include_router(plant_api.router)
app.include_router(workspace_api.router)
