from io import BytesIO
from zipfile import ZipFile

import pytest
from fastapi.testclient import TestClient
from pypdf import PdfWriter
from pypdf.generic import DecodedStreamObject, DictionaryObject, NameObject

from backend import main
from backend.production import PRESET_ID
from test_development import TURN, path, operation, save_scoped_turn

ROOT = "/api/project"


@pytest.fixture
def client(tmp_path, monkeypatch):
    monkeypatch.setattr(main, "DB", tmp_path / "workflow.sqlite3")
    monkeypatch.setenv("TECHNOAI_GENAI_PROVIDER", "off")
    with TestClient(main.app, base_url="http://127.0.0.1") as session:
        yield session


def json_ok(response):
    assert response.status_code == 200, response.text
    return response.json()


def develop(client, name="Вал 1", **kwargs):
    return json_ok(client.post(ROOT + "/work", json={"drawing_id": path(name).split("/")[-1], **kwargs}))


def preview(client, project, **changes):
    return json_ok(client.post(f"{ROOT}/work/{project['id']}/preview", json={"version": project["version"], **changes}))


def apply(client, project, simulation, **changes):
    return client.post(f"{ROOT}/work/{project['id']}/apply",
                       json={"version": project["version"], "token": simulation["token"], **changes})


def test_project_alternatives_and_safe_simulation(client):
    unassigned=operation(develop(client)["result"])
    assert unassigned["equipment"] and unassigned["tools"] and unassigned["machine"] is unassigned["tool"] is None
    save_scoped_turn(client)
    start = develop(client, conditions={"batch": 6, "batch_source": "Условие теста"})
    result = start["result"]
    first = operation(result)
    assert result["variant"]["variant"] == "00" and result["variant"]["figure"] == "1"
    assert len(result["operations"]) == 8
    assert result["comparison"]["time"] is None and not result["comparison"]["criteria"]["time"]["available"]
    assert first["unit_min"] == pytest.approx(3.08) and first["machine"]
    assert {a["machine"]["key"] for a in result["alternatives"] if a["operation"] == "turn"} == {
        r["key"] for r in first["equipment"] if r["key"] != first["machine"]["key"]}
    change = {"equipment_out": [first["machine"]["key"]]}
    before = main.DB.read_bytes()
    trial = preview(client, start, **change)
    assert main.DB.read_bytes() == before
    replacement = operation(trial["result"])
    assert replacement["machine"] is None and replacement["equipment"]
    assert replacement["unit_min"] is replacement["time"] is None and replacement["invalidated"]
    assert trial["diff"]["time_comparable"] is False
    saved = json_ok(apply(client, start, trial, **change))
    assert saved["version"] == 2 and len(saved["history"]) == 2
    old = json_ok(client.get(f"{ROOT}/work/{start['id']}?version=1"))
    assert operation(old["result"])["unit_min"] == first["unit_min"]
    assert apply(client, start, trial, **change).status_code == 409
    export = client.get(f"{ROOT}/work/{start['id']}/export.xlsx?version=2")
    with ZipFile(BytesIO(export.content)) as workbook:
        route = workbook.read("xl/worksheets/sheet2.xml").decode()
        assert "Назначенный ресурс недоступен" in route and "3.08" not in route


def test_part_batch_tool_and_profile_updates(client):
    doc_id = path().split("/")[-1]
    save_scoped_turn(client)
    start = develop(client, conditions={"batch": 6, "batch_source": "Тест"})
    base = operation(start["result"])
    assert base["review"]["checked"] and base["time"]["t_unit_calc_min"] == pytest.approx(5.58)
    simulate_batch = preview(client, start, answers={"batch": 3, "batch_source": "Тест"})
    assert operation(simulate_batch["result"])["time"]["t_unit_calc_min"] == pytest.approx(8.08)
    assert not simulate_batch["diff"]["time_comparable"]
    tool = base["tool"]["key"]
    without_tool = preview(client, start, tools_out=[tool])
    assert tool not in [r["key"] for r in operation(without_tool["result"])["tools"]]
    assert operation(without_tool["result"])["time"] is None
    limited = preview(client, start, profile_id="demo-limited")
    assert operation(limited["result"])["machine"] is None
    assert operation(limited["result"])["equipment"][0]["name"].startswith("Учебный")
    assert operation(limited["result"])["review"] is None
    assert limited["result"]["comparison"]["operations"] == 8
    assert operation(limited["result"], "spline")["machine"] is None
    assert len([a for a in limited["result"]["alternatives"] if a["operation"]=="turn"])==1
    result = json_ok(apply(client, start, limited, profile_id="demo-limited"))
    assert result["result"]["preset"]["synthetic"]
    assert json_ok(client.get(path()))["reviews"]["turn"]["checked"]
    blocked = preview(client, result, equipment_out=[operation(result["result"])["equipment"][0]["key"]])
    assert operation(blocked["result"])["machine"] is None
    assert any(q["id"]=="equipment.turn" for q in blocked["result"]["questions"])
    assert client.post(f"{ROOT}/work/{result['id']}/preview", json={"version": 2, "assignments": {"turn":"invented"}}).status_code==422
    assert doc_id == start["result"]["drawing"]["id"]


def synthetic_pdf(phrase="Вал 99 Сталь Учебная ГОСТ 0000-00."):
    writer = PdfWriter()
    page = writer.add_blank_page(350, 200)
    font = DictionaryObject({NameObject("/Type"):NameObject("/Font"),NameObject("/Subtype"):NameObject("/Type1"),
                             NameObject("/BaseFont"):NameObject("/Helvetica")})
    alphabet = {letter: 32 + i for i, letter in enumerate(dict.fromkeys(phrase))}
    cmap = DecodedStreamObject()
    cmap.set_data(("begincmap\n1 begincodespacerange\n<00> <FF>\nendcodespacerange\n"
                   + str(len(alphabet)) + " beginbfchar\n"
                   + "\n".join(f"<{n:02X}> <{ord(c):04X}>" for c,n in alphabet.items())
                   + "\nendbfchar\nendcmap").encode())
    font[NameObject("/ToUnicode")] = writer._add_object(cmap)
    page[NameObject("/Resources")] = DictionaryObject({NameObject("/Font"):DictionaryObject({NameObject("/F1"):writer._add_object(font)})})
    stream = DecodedStreamObject()
    chars = "".join(f"{alphabet[c]:02X}" for c in phrase)
    stream.set_data(f"BT /F1 14 Tf 20 120 Td <{chars}> Tj ET".encode())
    page[NameObject("/Contents")] = writer._add_object(stream)
    output = BytesIO()
    writer.write(output)
    return output.getvalue()


@pytest.mark.parametrize(("text", "has_text", "name"), [
    ("", False, None),
    ("Synthetic title block", True, None),
    ("Вал 99", True, "Вал 99"),
])
def test_read_only_drawing_evidence(client, text, has_text, name):
    response = client.post("/api/drawings/upload", files={"file": ("unrelated-name.pdf", synthetic_pdf(text))})
    result = json_ok(response)
    assert result["has_text"] is has_text and not result["operations"]
    fields = result["drawing_fields"]
    assert fields["designation"] is None and fields["material"] is None
    if name:
        assert fields["name"]["value"] == name
        assert fields["name"]["source"]["page"] == 1
        assert fields["name"]["source"]["file"] == "unrelated-name.pdf"
    else:
        assert fields["name"] is None
    assert not main.DB.exists()


def test_unreadable_pdf_is_not_empty_evidence(client):
    response = client.post("/api/drawings/upload", files={"file": ("bad.pdf", b"%PDF-1.6\ninvalid")})
    assert response.status_code == 422
    response = client.post("/api/drawings/upload", files={"file": ("bad.pdf", b"not a PDF")})
    assert response.status_code == 415
    assert not main.DB.exists()


def test_upload_projects_share_no_enterprise_resources(client):
    data = synthetic_pdf()
    modern = json_ok(client.get(ROOT+"/profiles/demo-modern"))
    limited = json_ok(client.get(ROOT+"/profiles/demo-limited"))
    assert modern["config"]["synthetic"] and limited["config"]["synthetic"]
    rec = json_ok(client.post(ROOT+"/work/upload", data={"options":'{"profile_id":"demo-modern"}'},
                              files={"file":("test.pdf",data)}))
    assert client.get(ROOT+"/work/"+rec["id"]+"/pdf").content == data
    other = preview(client, rec, profile_id="demo-limited")
    assert other["result"]["drawing"]["sha256"] == rec["result"]["drawing"]["sha256"]
    assert operation(rec["result"])["equipment"][0]["name"].startswith("Учебный токарный центр")
    assert operation(other["result"])["equipment"][0]["name"] == "Учебный универсальный станок О-1"
    assert operation(rec["result"])["tools"][0]["key"] != operation(other["result"])["tools"][0]["key"]
    same_drawing = develop(client, name="Корпус 2", profile_id="demo-modern")
    switched = preview(client, same_drawing, profile_id="demo-limited")
    assert {r["key"] for op in same_drawing["result"]["operations"] for r in op["equipment"]}.isdisjoint(
        r["key"] for op in switched["result"]["operations"] for r in op["equipment"])
    assert {r["key"] for op in same_drawing["result"]["operations"] for r in op["tools"]}.isdisjoint(
        r["key"] for op in switched["result"]["operations"] for r in op["tools"])
    assert same_drawing["result"]["blank"]["title"] == "Отливка по чертежу"


def test_profile_import_roundtrip_and_stale_export(client):
    detail = json_ok(client.get(ROOT+"/profiles/demo-modern"))
    config = detail["config"]
    saved = json_ok(client.post(ROOT+"/profiles", json=config))
    key = saved["id"]
    assert json_ok(client.get(ROOT+"/profiles/"+key))["config"]==config
    rec = develop(client, profile_id=key, conditions={"assist":True})
    assert rec["result"]["genai"]["fallback_reason"]=="disabled"
    assert client.post(ROOT+"/profiles/"+key+"?version=1", json={**config,"equipment":[{"name":"bad"}]}).status_code==422
    assert json_ok(client.get(ROOT+"/profiles/"+key))["profile"]["version"]==1
    assert json_ok(client.post(ROOT+"/profiles/"+key+"?version=1",json={**config,"name":"Обновлён"}))["version"]==2
    assert client.get(f"{ROOT}/work/{rec['id']}/export.xlsx").status_code==409
    rerun=preview(client,rec)
    assert rerun["result"]["preset"]["version"]==2
    assert apply(client,rec,rerun).status_code==200


def test_unapproved_model_does_not_send_project(client, monkeypatch):
    from backend import model_provider
    monkeypatch.setenv("TECHNOAI_GENAI_PROVIDER","gigachat")
    monkeypatch.setenv("TECHNOAI_GIGACHAT_KEY","dGVzdA==")
    monkeypatch.setattr(model_provider,"post_json",lambda *a, **k: pytest.fail("Запрос к провайдеру запрещён"))
    result=develop(client,conditions={"assist":True})["result"]
    assert result["genai"]["fallback_reason"]=="external_project_blocked"
    assert result["genai"]["requests"]==0 and len(result["operations"])==8
