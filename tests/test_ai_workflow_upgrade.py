from io import BytesIO

import pytest
from pypdf import PdfWriter

from backend import drawing_vision, openai_agent, workspace_api
from backend.sources import FOLDER
from test_project_files import client, kit_file


def test_catalog_is_copied_to_project_without_overwriting_shared(client):
    shared = client.post("/api/plant/machines", json={"name":"Test shared machine","quantity":2}).json()
    stream = BytesIO()
    doc = PdfWriter()
    doc.add_blank_page(150, 100)
    doc.write(stream)
    ov = client.post("/api/ws/projects/upload", data={"name":"Isolated QA"},
                     files=[("files", ("Sample.pdf", stream.getvalue(), "application/pdf"))]).json()
    pid = ov["project"]["id"]
    key = shared["key"]
    project = f"?project={pid}"
    assert client.get("/api/plant/machines" + project + "&q=Test shared machine").json()["found"] == 1
    assert client.delete(f"/api/plant/machines/{key}" + project).status_code == 200
    assert client.get("/api/plant/machines" + project + "&q=Test shared machine").json()["found"] == 0
    assert client.get("/api/plant/machines?q=Test shared machine").json()["found"] == 1


@pytest.fixture
def case(client):
    if not (FOLDER / "Вал 2 Чертеж.pdf").is_file():
        pytest.skip("Case attachments not installed")
    p = client.post("/api/ws/projects/upload", files=[kit_file("shaft")]).json()
    pid, part = p["project"]["id"], p["parts"][0]["id"]
    response = client.post(f"/api/ws/projects/{pid}/run")
    assert response.status_code == 200, response.text
    return pid, part, f"/api/ws/projects/{pid}/parts/{part}"


def test_visual_recognition_requires_consent_and_preserves_original(client, case, monkeypatch):
    _, _, url = case
    calls = []
    def extract(path):
        calls.append(path)
        return {"fields": [{"kind":"dimension","page":1,"value":"Ø40"}], "warnings":[]}, "test-vision"
    monkeypatch.setattr(drawing_vision, "extract", extract)
    assert client.post(url+"/drawing-vision", json={}).status_code == 422
    assert not calls
    assert client.post(url+"/drawing-vision", json={"allow_external":True}).status_code == 200
    view = client.get(url+"/steps/1").json()
    assert view["drawing_vision"]["fields"][0]["value"] == "Ø40"
    assert next(f for f in view["fields"] if f["id"] == "blank_d")["value"] is None


def test_ai_draft_validates_values_and_respects_user_changes(client, case, monkeypatch):
    _, _, url = case
    def ask(packet):
        step = packet["data"]["step"]
        assert packet["mode"] == "engineering_draft"
        assert "estimates" in openai_agent.reply_schema(packet)["properties"]
        values = {4: {"surface":"Цилиндрическая поверхность", "z":0.8},
                  6: {"d":40, "l":60, "i":1, "s":0.2, "v":60},
                  7: {"instruction":"Проточить поверхность и проверить диаметр после обработки."},
                  8: {"tv":0.4, "a":5, "tpz":2}}[step]
        good = [{"field": key, "value": values[key.split(":")[-1]], "basis": ({"tv": "Тв: 0,4 мин", "a": "а: 5%", "tpz": "Тпз: 2 мин"}[key.split(":")[-1]]
                            if step == 8 else "Учебный пример; сверить по карте")}
                for key in packet["data"]["eligible"] if key.startswith("turn:") and key.split(":")[-1] in values]
        return {"estimates": [{"field":"turn:n", "value":300,"basis":"Not allowed"}, *good],
                "remarks":[]}, "test-draft"
    monkeypatch.setattr(openai_agent, "ask", ask)
    def post(step, action, data):
        response = client.post(f"{url}/steps/{step}/{action}", json=data)
        assert response.status_code == 200, response.text
        return response.json()
    def field(view, key):
        return next(f for f in view["fields"] if f["id"] == key)
    consent = {"allow_external":True}
    assert client.post(url+"/steps/4/ai-draft", json={}).status_code == 422
    four = post(4, "ai-draft", consent)
    assert field(four["view"], "turn:z")["status"] == "agent"
    assert four["result"]["rejected"]
    post(4, "value", {"field":"turn:z","value":2})
    assert field(post(4, "ai-draft", consent)["view"], "turn:z")["value"] == 2
    six = post(6, "ai-draft", consent)
    assert field(six["view"], "turn:d")["ai_draft"]["model"] == "test-draft"
    assert field(six["view"], "turn:n")["n_actual"] is None
    post(6, "value", {"field":"turn:n","value":300})
    seven = post(7, "ai-draft", consent)
    assert field(seven["view"], "turn:instruction")["status"] == "agent"
    post(8, "value", {"field":"turn:norm_source","value":"Учебный замер. Тв: 0,4 мин; а: 5%; Тпз: 2 мин."})
    eight = post(8, "ai-draft", consent)
    assert field(eight["view"], "turn:tsht")["value"] == 1.47
    assert field(eight["view"], "turn:tsht")["provisional"]
    assert field(eight["view"], "turn:tpz")["status"] == "agent"
    gated = post(8, "confirm", {"fields":["turn:tsht"]})
    assert field(gated, "turn:tsht")["status"] != "confirmed"
    post(6, "confirm", {"fields":["turn:d","turn:l","turn:i","turn:s","turn:v","turn:n"]})
    post(8, "confirm", {"fields":["turn:tv","turn:a","turn:tpz"]})
    final = post(8, "confirm", {"fields":["turn:tsht"]})
    assert field(final, "turn:tsht")["status"] == "confirmed"
