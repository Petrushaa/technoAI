"""Проект из нескольких деталей, редактируемые склад и оборудование. Все записи — во временной базе."""
import json

import pytest
from fastapi.testclient import TestClient

from backend import main, plant_api, workspace_api
from backend.plant_store import PlantStore, filter_machines, filter_stock, fits, matches, split_unit, tool_kind
from backend.sources import bundle
from backend.workspace import Workspace


@pytest.fixture
def client(tmp_path):
    db = tmp_path / "ws.sqlite3"
    old = plant_api.STORE, workspace_api.WS
    plant_api.STORE = PlantStore(db, bundle)
    workspace_api.WS = Workspace(db, bundle, plant_api.STORE)
    with TestClient(main.app, base_url="http://127.0.0.1") as session:
        yield session
    plant_api.STORE, workspace_api.WS = old


def kit_present():
    return len(bundle()["drawings"]) >= 4


needs_kit = pytest.mark.skipif(not kit_present(), reason="Нужен комплект задания в «Приложение к заданию»")


def test_search_normalizes_lookalike_letters_and_separators():
    assert matches("метчик m12", "МЕТЧИК 4060 М12х1,5")
    assert matches("16к20", "16К20")
    assert matches("16x20", "АЛМАЗНАЯ ГОЛОВКА 16х20х80")
    assert not matches("сверло 10", "МЕТЧИК М10")


def test_unit_and_kind_from_stock_name():
    assert split_unit("МЕТЧИК М12х1,5, шт") == ("МЕТЧИК М12х1,5", "шт")
    assert split_unit("АБРАЗИВНАЯ ПОДУШКА VF320, м") == ("АБРАЗИВНАЯ ПОДУШКА VF320", "м")
    assert tool_kind("СВЕРЛО 10,0") == "drill"
    assert tool_kind("ПЛАСТ.ТВ.СПЛ. CNMG") == "insert"


def test_fit_is_unknown_without_envelope_and_checked_with_it():
    assert fits({}, 50, 100) is None
    assert fits({"max_diameter_mm": 200, "max_length_mm": 380}, 150, 300) is True
    assert fits({"max_diameter_mm": 200, "max_length_mm": 380}, 150, 500) is False
    assert fits({"max_part_mm": "600×500×440"}, 300, 550) is True
    items = [{"key": "a", "model": "A", "kind": "turning", "available": True, "quantity": 1, "max_diameter_mm": 100},
             {"key": "b", "model": "B", "kind": "turning", "available": True, "quantity": 1}]
    assert [m["key"] for m in filter_machines(items, diameter=150)] == ["b"]
    assert filter_stock([{"name": "x", "quantity": 0}], in_stock=True) == []


@needs_kit
def test_machine_catalog_parsed_from_pdf(client):
    data = client.get("/api/plant/machines?q=16к20").json()
    assert data["found"] >= 1 and all("16К20" in m["model"] for m in data["items"])
    cnc = client.get("/api/plant/machines?cnc=true").json()
    assert cnc["found"] >= 50
    okuma = next(m for m in cnc["items"] if m["model"] == "GENOS L200E-M")
    assert okuma["max_diameter_mm"] == 200 and okuma["max_length_mm"] == 380 and okuma["quantity"] == 2


@needs_kit
def test_stock_adjust_undo_reset_and_history(client):
    item = client.get("/api/plant/stock?q=метчик m12&in_stock=true").json()["items"][0]
    q0 = item["quantity"]
    up = client.post(f"/api/plant/stock/{item['key']}/adjust", json={"delta": 1}).json()
    assert up["quantity"] == q0 + 1 and up["edited"] and up["was"]["quantity"] == q0
    down = client.post(f"/api/plant/stock/{item['key']}/adjust", json={"delta": -1000}).json()
    assert down["quantity"] == 0
    assert client.post("/api/plant/stock/undo").status_code == 200
    assert client.get("/api/plant/stock?q=" + item["name"]).json()["items"][0]["quantity"] == q0 + 1
    back = client.post(f"/api/plant/stock/{item['key']}/reset").json()
    assert back["quantity"] == q0 and not back["edited"]
    assert len(client.get(f"/api/plant/stock/history?key={item['key']}").json()) >= 3
    assert client.post(f"/api/plant/stock/{item['key']}/adjust", json={"delta": 1}).status_code == 200
    assert client.patch(f"/api/plant/stock/{item['key']}", json={"quantity": -1}).status_code == 422


@needs_kit
def test_machine_add_edit_withdraw_delete(client):
    m = client.post("/api/plant/machines", json={"name": "Тестовый токарный", "model": "QQTEST77", "quantity": 1,
                                                  "kind": "turning", "max_diameter_mm": 300}).json()
    assert m["added"] and m["quantity"] == 1
    m = client.patch(f"/api/plant/machines/{m['key']}", json={"available": False, "max_length_mm": 900}).json()
    assert m["available"] is False and m["max_length_mm"] == 900
    assert not client.get("/api/plant/machines?q=QQTEST77&working=true").json()["found"]
    assert client.delete(f"/api/plant/machines/{m['key']}").status_code == 200
    assert not client.get("/api/plant/machines?q=QQTEST77").json()["found"]


@needs_kit
def test_project_autopass_formulas_and_recheck(client):
    ov = client.post("/api/ws/projects", json={"name": "Тест"}).json()
    pid = ov["project"]["id"]
    assert [p["title"] for p in ov["parts"]] == ["Вал 1", "Вал 2", "Корпус 1", "Корпус 2"]
    assert ov["problems"][0]["field"] == "batch"
    ov = client.post(f"/api/ws/projects/{pid}/run").json()
    assert all(s["state"] != "new" for p in ov["parts"] for s in p["steps"])
    part = ov["parts"][0]["id"]
    u = f"/api/ws/projects/{pid}/parts/{part}/steps"

    # Нормативы без таблицы — пустые с причиной, не ноль.
    s8 = client.get(f"{u}/8").json()
    tv = next(f for f in s8["fields"] if f["id"] == "turn:tv")
    assert tv["value"] is None and "не внесена" in tv["reason"]

    for k, v in (("turn:d", 60), ("turn:l", 120), ("turn:i", 2), ("turn:s", .3), ("turn:v", 90)):
        assert client.post(f"{u}/6/value", json={"field": k, "value": v}).status_code == 200
    s6 = client.get(f"{u}/6").json()
    assert next(f for f in s6["fields"] if f["id"] == "turn:n")["value"] == 477
    for k, v in (("turn:tv", .5), ("turn:a", 8), ("turn:tpz", 17)):
        client.post(f"{u}/8/value", json={"field": k, "value": v})
    vals = {f["id"]: f["value"] for f in client.get(f"{u}/8").json()["fields"]}
    assert vals["turn:to"] == pytest.approx(1.677, abs=1e-3)
    assert vals["turn:tsht"] == pytest.approx(2.35, abs=1e-2)   # Тпз в Тшт не входит
    assert vals["turn:tshtk"] is None                           # партия не задана
    client.patch(f"/api/ws/projects/{pid}", json={"batch": 5})
    vals = {f["id"]: f["value"] for f in client.get(f"{u}/8").json()["fields"]}
    assert vals["turn:tshtk"] == pytest.approx(2.35 + 17 / 5, abs=1e-2)

    client.post(f"{u}/8/confirm", json={})
    client.post(f"{u}/6/value", json={"field": "turn:v", "value": 100})
    assert client.get(f"{u}/8").json()["step"]["state"] == "recheck"

    # Инструмент закончился на складе — шаг 5 требует повторной сверки.
    s5 = client.get(f"{u}/5").json()
    tool = next(f for f in s5["fields"] if f["id"] == "turn:choice")["value"]
    client.post(f"{u}/5/confirm", json={})
    client.patch(f"/api/plant/stock/{tool}?project={pid}", json={"quantity": 0})   # склад этого проекта
    assert client.get(f"{u}/5").json()["step"]["state"] == "recheck"

    x = client.get(f"/api/ws/projects/{pid}/export/summary.xlsx")
    assert x.status_code == 200 and x.content[:2] == b"PK"
    assert client.get(f"/api/ws/projects/{pid}/parts/{part}/export.xlsx").content[:2] == b"PK"


@needs_kit
def test_threads_matched_to_taps_and_agent_limited_to_candidates(client):
    pid = client.post("/api/ws/projects", json={"name": "Т"}).json()["project"]["id"]
    ov = client.post(f"/api/ws/projects/{pid}/run").json()
    korpus = next(p for p in ov["parts"] if p["title"] == "Корпус 1")["id"]
    u = f"/api/ws/projects/{pid}/parts/{korpus}/steps"
    thread = next(f for f in client.get(f"{u}/5").json()["fields"] if f["id"] == "thread:choice")
    assert thread["value"] is None and thread["thread_legacy"]
    transitions = [f for f in client.get(f"{u}/5").json()["fields"] if f.get("thread_transition")]
    assert transitions and all(f["value"] is None for f in transitions)
    assert any(f["options"] for f in transitions if f["thread_role"] == "cut")

    packet = client.get(f"{u}/3/agent-packet").json()
    assert packet["agent"] == "ChatGPT" and packet["data"]["fields"]
    f = next(x for x in packet["data"]["fields"] if x.get("candidates") and len(x["candidates"]) > 1)
    reply = {"recommendations": [{"operation": f["operation"], "key": f["candidates"][1]["key"], "reason": "тест"},
                                 {"operation": f["operation"], "key": "чужой-станок"}]}
    r = client.post(f"{u}/3/agent-reply", json={"reply": json.dumps(reply)}).json()
    assert r["result"]["applied"] == [f["id"]] and len(r["result"]["rejected"]) == 1
    field = next(x for x in r["view"]["fields"] if x["id"] == f["id"])
    assert field["proposal"]["by"] == "agent" and field["value"] != field["proposal"]["key"]
    assert client.post(f"{u}/3/accept", json={"field": f["id"]}).status_code == 200
    assert client.post(f"{u}/3/agent-reply", json={"reply": "не json"}).status_code == 422

@needs_kit
def test_unknown_nitriding_stays_open_in_saved_project_and_export(client):
    from io import BytesIO
    from zipfile import ZipFile
    from xml.etree import ElementTree as ET
    project = client.post("/api/ws/projects", json={}).json()
    pid = project["project"]["id"]
    part = next(p["id"] for p in project["parts"] if p["title"] == "Вал 1")
    root = f"/api/ws/projects/{pid}"
    base = f"{root}/parts/{part}"
    path = base + "/steps/1"
    assert client.post(base + "/run").is_success
    ws = workspace_api.WS

    def check_open():
        view = client.get(path).json()
        depth = next(f for f in view["fields"] if f["id"] == "nitriding")
        assert depth["kind"] == "number" and depth["required"] and depth["value"] is None
        assert depth["status"] != "confirmed" and view["step"]["state"] != "confirmed"
        assert any(p["part"] == part and p["field"] == "nitriding" for p in client.get(root).json()["problems"])
        with ZipFile(BytesIO(client.get(base + "/export.xlsx").content)) as book:
            xml = ET.fromstring(book.read("xl/worksheets/sheet2.xml"))
            row = next(r for r in xml.iterfind(".//{*}row") if "Глубина азотирования" in "".join(r.itertext()))
            assert "нет данных" in "".join(row.itertext()) or "оставлено пустым" in "".join(row.itertext())
            assert "глубина ?" not in "".join(row.itertext())

    assert client.post(path + "/confirm", json={}).is_success
    check_open()
    state = ws.state(pid, part)
    state["steps"]["1"]["fields"]["nitriding"].update(kind="text", value="глубина ? мм", required=False, status="confirmed")
    ws.save(pid, part, state)
    check_open()
    for bad in ("?", "0", "NaN", "inf", "глубина ? мм", -1, True):
        assert client.post(path + "/value", json={"field":"nitriding", "value":bad}).status_code == 422
    assert client.post(path + "/skip", json={"field":"nitriding", "reason":""}).is_success
    assert client.post(path + "/confirm", json={"fields":["nitriding"]}).is_success
    check_open()
    # Test input only, never inferred from the original drawing.
    assert client.post(path + "/value", json={"field": "nitriding", "value": "0,123"}).is_success
    assert client.post(path + "/confirm", json={"fields": ["nitriding"]}).is_success
    assert ws.state(pid, part)["steps"]["1"]["fields"]["nitriding"]["status"] == "confirmed"
    assert client.post(path + "/value", json={"field": "nitriding", "value": " "}).is_success
    check_open()
    heat = ws.state(pid, part)["steps"]["7"]["fields"]["heat:line"]
    assert heat["provisional"] and heat["status"] != "confirmed"
    assert any(t["field"] == "nitriding" for t in heat["blocker_targets"])


@needs_kit
def test_thread_modes_roundtrip_route_and_legacy_history(client):
    from io import BytesIO
    from zipfile import ZipFile
    from backend.workspace import field

    project = client.post("/api/ws/projects", json={}).json()
    pid = project["project"]["id"]
    part = next(p["id"] for p in project["parts"] if p["title"] == "Вал 1")
    base = f"/api/ws/projects/{pid}/parts/{part}"
    assert client.post(base + "/run").is_success
    path = base + "/steps/6"

    def read():
        return {f["id"]: f for f in client.get(path).json()["fields"]}

    def write(fid, value):
        assert client.post(path + "/value", json={"field": fid, "value": value, "note": "только тест"}).is_success

    modes = read()
    tools = [f for f in client.get(base + "/steps/5").json()["fields"] if f.get("thread_role") == "cut"]
    assert len(tools) > 1 and "thread:d" not in modes
    for tool in tools:
        group = [f for f in modes.values() if f.get("tool_field") == tool["id"]]
        assert len(group) == 9
        assert all(f["thread_transition"] == tool["thread_transition"] for f in group)
        if not tool["thread_transition"]["pitch"]:
            assert next(f for f in group if f["id"].endswith(":pitch"))["value"] is None
    a, b = [t["id"].removesuffix("-cut:choice") for t in tools[:2]]
    for prefix, speed, depth in ((a, 311, 7), (b, 577, 11)):
        write(prefix + ":n", speed)
        write(prefix + ":depth", depth)
    assert client.post(path + "/confirm", json={"fields": [a + ":n", b + ":n"]}).is_success
    write(a + ":n", 312)
    assert client.post(path + "/compute").is_success
    modes = read()
    assert modes[a + ":n"]["status"] != "confirmed" and modes[b + ":n"]["status"] == "confirmed"
    assert modes[a + ":n"]["n_actual"] == 312 and modes[b + ":n"]["n_actual"] == 577
    route = next(f for f in client.get(base + "/steps/7").json()["fields"] if f["id"] == "thread:line")
    with ZipFile(BytesIO(client.get(base + "/export.xlsx").content)) as book:
        six = book.read("xl/worksheets/sheet7.xml").decode()
        seven = book.read("xl/worksheets/sheet8.xml").decode()
        for prefix, rpm, depth in ((a, 312, 7), (b, 577, 11)):
            label = modes[prefix + ":n"]["thread_transition"]["label"]
            line = next(m for m in route["parts"]["modes"] if m.startswith(label + " —"))
            assert f"n={rpm}" in line and f"глубина резьбы={depth}" in line
            assert label in six and str(rpm) in six and line in seven

    ws = workspace_api.WS
    st = ws.state(pid, part)
    old = {k: v for k, v in st["steps"]["6"]["fields"].items() if v["op"] != "thread"}
    old["thread:d"] = field("thread:d", "D", 13, "мм", status="confirmed", op="thread")
    st["steps"]["6"].update(fields=old, order=list(old))
    ws.save(pid, part, st)
    modes = read()
    assert "thread:d" not in modes and modes[a + ":d"]["value"] is None
    assert "d=13" in modes[a + ":pitch"]["thread_note"]
    assert client.post(path + "/compute").is_success
    assert ws.state(pid, part)["steps"]["6"]["legacy_modes"]["thread:d"]["value"] == 13
    assert next(f for f in client.get(base + "/steps/8").json()["fields"] if f["id"] == "thread:to")["value"] is None


@needs_kit
def test_actual_spindle_speed_survives_recalculation(client):
    project = client.post("/api/ws/projects", json={"name":"RPM QA"}).json()
    root = "/api/ws/projects/" + project["project"]["id"]
    part = next(p["id"] for p in project["parts"] if p["title"] == "Вал 1")
    path = f"{root}/parts/{part}/steps"
    assert client.post(f"{path}/8/compute").status_code == 200

    def write(step, key, value):
        return client.post(f"{path}/{step}/value", json={"field": f"turn:{key}", "value":value,
                                                         "note":"Учебные значения, не нормативы"})

    def read(step, key):
        return next(f for f in client.get(f"{path}/{step}").json()["fields"] if f["id"] == f"turn:{key}")

    for k, v in (("d",40),("l",60),("i",1),("s",.2),("v",60),("n",300)):
        assert write(6,k,v).status_code == 200
    assert read(6,"n")["value"] == 300
    assert read(6,"n")["n_calc"] == 477
    assert read(6,"n")["n_actual"] == 300
    assert read(8,"to")["value"] == 1
    assert write(6,"n",0).status_code == 422
    for k,v in (("tv",.4),("a",5),("tpz",8)):
        assert write(8,k,v).status_code == 200
    assert read(8,"tsht")["value"] == 1.47
    assert client.post(f"{path}/8/confirm", json={"fields":["turn:tsht","turn:tpz"]}).status_code == 200
    assert read(8,"tsht")["status"] == "confirmed"
    assert client.get(root).json()["stats"]["confirmed_ops"] == 1
    assert client.post(f"{path}/8/skip", json={"field":"turn:tpz","reason":"Нет утверждённого источника"}).status_code == 200
    assert client.get(root).json()["stats"]["confirmed_ops"] == 0

    # Изменение подачи и длины может оставить то же округлённое время,
    # но подтверждение старых входов больше не должно действовать.
    assert write(6,"l",60.001).status_code == 200
    assert read(8,"tsht")["status"] != "confirmed"
    assert client.post(f"{path}/8/compute").status_code == 200
    assert read(6,"n")["value"] == 300
    assert write(6,"n",None).status_code == 200
    assert read(6,"n")["value"] == 477
    assert read(6,"n")["n_actual"] is None
    assert read(8,"tsht")["time_basis"] == "calculated_rpm"
    assert client.post(f"{path}/8/confirm", json={"fields":["turn:tsht"]}).status_code == 200
    assert read(8,"tsht")["status"] != "confirmed"
    assert write(6,"s",None).status_code == 200
    assert read(8,"to")["value"] is None
    assert read(8,"tsht")["value"] is None


@needs_kit
def test_upload_without_factory_documents_does_not_invent_provenance(client):
    from backend.sources import FOLDER

    shaft = next(FOLDER.glob("Вал 1*.pdf"))
    project = client.post("/api/ws/projects/upload", data={"name": "Проверка источника"},
                          files={"files": (shaft.name, shaft.read_bytes(), "application/pdf")}).json()
    pid, part = project["project"]["id"], project["parts"][0]["id"]
    step = client.post(f"/api/ws/projects/{pid}/parts/{part}/steps/1/compute").json()
    fields = {f["id"]: f for f in step["fields"]}
    assert fields["workshop"]["source"] is None
    assert fields["workshop"]["value"] is None
    assert fields["blank_type"]["source"]["file"] == shaft.name
    assert "из легированной стали" not in fields["blank_type"]["value"]


def test_turning_candidates_exclude_known_bad_fit_but_never_confirm_setup():
    class FakePlant:
        def all(self, kind):
            defaults = {"kind": "turning", "available": True, "quantity": 1, "name": "Станок"}
            return [{**defaults, "key": "small", "model": "Small", "max_diameter_mm": 35, "max_length_mm": 100},
                    {**defaults, "key": "large", "model": "Large", "max_diameter_mm": 60, "max_length_mm": 100},
                    {**defaults, "key": "unknown", "model": "Unknown", "max_diameter_mm": 70}]

    class ToolingWorkspace(Workspace):
        @property
        def plant(self):
            return FakePlant()

    ws = ToolingWorkspace(None, None, None)
    candidates = ws.machine_candidates("turn", "shaft", {}, blank_d=40, blank_l=70)
    assert [(c["key"], c["envelope_check"], c["setup_verified"]) for c in candidates] == [
        ("large", "dimensions_pass", False), ("unknown", "unverified", False)]
