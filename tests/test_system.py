from io import BytesIO
from pathlib import Path
from zipfile import ZipFile
from xml.etree import ElementTree as ET
import pytest
from fastapi.testclient import TestClient
from backend import main
from backend.calc import TurningInput, AllowanceInput, NormInput, DEMO, allowance, turning, norm
from backend.sources import bundle, ROOT
from backend.engine import analyze_drawing

@pytest.fixture
def client(tmp_path,monkeypatch):
    monkeypatch.setattr(main,"DB",tmp_path/"test.sqlite")
    with TestClient(main.app,base_url="http://127.0.0.1") as c: yield c

def get_by(c, title):
    p=c.get("/api/project").json()
    d=next(x for x in p["drawings"] if x["name"].startswith(title))
    return c.get("/api/drawings/"+d["id"]).json()

def test_window_uses_real_package(client):
    p=client.get("/api/project").json()
    assert len(p["files"])==9 and len(p["drawings"])==4
    assert p["task"]["load_factor"]==.75 and p["stock"]["date"]=="15.06.2026"
    assert p["stock"]["rows"]>5000 and p["method"]
    assert client.get("/api/health").json()["release"] is False

def test_val1_not_glued(client):
    d=get_by(client,"Вал 1")
    assert d["variant"]["variant"]=="00" and d["variant"]["figure"]=="1"
    assert any(v["value"]=="Сталь 38Х2МЮА ГОСТ 4543-71" for v in d["facts"])
    assert [v["value"] for v in d["facts"] if v["label"]=="Наружные шлицы"]==["40xh8x2x9g · ГОСТ 6033-80"]
    o=next(o for o in d["operations"] if o["id"]=="spline")
    assert any(s["page"]==5 and "5350А" in s["excerpt"] for s in o["equipment"])
    assert all(o["unit_min"] is None and o["setup_min"] is None for o in d["operations"])
    assert client.get("/api/source/"+d["id"]).content.startswith(b"%PDF-")

def test_other_parts(client):
    v=get_by(client,"Вал 2")
    assert not v["variant"] and not any(o["id"]=="spline" for o in v["operations"])
    assert any("несколько исполнений" in t for t in v["issues"])
    for name in ("Корпус 1","Корпус 2"):
        d=get_by(client,name)
        assert any(v["value"]=="ВЧ45 ГОСТ 7293-85" for v in d["facts"])
        assert "Отливка" in d["blank"]["title"] and any(o["id"]=="mill" for o in d["operations"])
    d=get_by(client,"Корпус 2")
    assert any(v["value"]=="4,1 кг" for v in d["facts"]) and "5–2500" in d["blank"]["source"]["excerpt"]

def test_no_equipment_no_fabrication():
    b=bundle()
    without={**b,"equipment":[r for r in b["equipment"] if "шлицефрезерн" not in r["line"].lower()]}
    d=next(d for d in b["drawings"] if d["name"].startswith("Вал 1"))
    s=next(o for o in analyze_drawing(d,without)["operations"] if o["id"]=="spline")
    assert not s["equipment"] and s["status"]=="недостаточно данных"

def test_time_formula_and_unknowns():
    v=turning(TurningInput(**DEMO))
    assert v["t0_min"]==pytest.approx(2.5)
    assert v["t_unit_min"]==pytest.approx(3.564)
    assert v["t_unit_calc_min"]==pytest.approx(4.164)
    uncertain=turning(TurningInput(**{**DEMO,"setup_min":None,"batch":None}))
    assert uncertain["t_unit_min"] and uncertain["t_setup_min"] is None and uncertain["t_unit_calc_min"] is None
    blocked=turning(TurningInput(**{**DEMO,"actual_rpm":500}))
    assert blocked["t0_min"] is None
    aggregate=norm(NormInput(t0_min=2.5,auxiliary_min=.8,service_rest_pct=8,setup_min=12,batch=20))
    assert aggregate["t_unit_calc_min"]==pytest.approx(v["t_unit_calc_min"])

def test_allowance_minmax():
    ext=allowance(AllowanceInput(kind="external",pre_min_mm=68,pre_max_mm=68.2,post_min_mm=65,post_max_mm=65.1))
    assert ext["positive"] and ext["min_mm_on_surface"]==pytest.approx(1.45)
    hole=allowance(AllowanceInput(kind="internal",pre_min_mm=24,pre_max_mm=25.2,post_min_mm=25,post_max_mm=25.1))
    assert not hole["positive"] and hole["min_mm_on_surface"]<0

def test_export_saves_only_reviewed_inputs(client):
    d=get_by(client,"Вал 1"); base="/api/drawings/"+d["id"]
    assert client.post(base+"/review",json={"operation":"turn","calculation":DEMO}).status_code==422
    assert client.post(base+"/review",json={"operation":"turn","note":"=формула не должна вычисляться", "checked":True,
           "calculation":{**DEMO,"demo":False,"input_source":"Вымышленные числа теста"}}).status_code==200
    assert client.get(base).json()["reviews"]["turn"]["checked"]
    assert client.post(base+"/review",json={"operation":"spline","machine_key":"invalid"}).status_code==409
    machine=next(x for x in d["operations"] if x["id"]=="spline")["equipment"][0]
    saved=client.post(base+"/review",json={"operation":"spline","machine_key":machine["key"],
                   "transitions":"Черновой переход для теста"}).json()
    assert saved["selected_machine"]["excerpt"]==machine["excerpt"]
    r=client.get(base+"/export.xlsx")
    assert r.status_code==200
    with ZipFile(BytesIO(r.content)) as z:
        ns={"m":"http://schemas.openxmlformats.org/spreadsheetml/2006/main"}
        xml=ET.fromstring(z.read("xl/worksheets/sheet1.xml"))
        assert not xml.findall(".//m:f",ns)
        assert "=формула" in z.read("xl/worksheets/sheet1.xml").decode()
        assert "Черновой переход" in z.read("xl/worksheets/sheet1.xml").decode()
        assert not any(float(x.text)==pytest.approx(3.564) for x in xml.findall(".//m:v",ns))
        assert "Тшт не подтверждено" in z.read("xl/worksheets/sheet1.xml").decode()

def test_stock_upload_and_origin(client):
    r=client.get("/api/stock",params={"q":"шлиц"})
    assert r.status_code==200 and r.json()["matches"]
    assert client.post("/api/calc/turn",headers={"Origin":"https://unrelated.example"},json=DEMO).status_code==403
    assert client.post("/api/drawings/upload",files={"file":("a.pdf",b"not pdf","application/pdf")}).status_code==415
    f=next(p for p in (ROOT/"Приложение к заданию").glob("Вал 1*.pdf"))
    r=client.post("/api/drawings/upload",files={"file":("piece.pdf",f.read_bytes(),"application/pdf")})
    assert r.status_code==200 and r.json()["title"]=="Вал 1" and r.json()["temporary"]
    assert not r.json()["variant"]
