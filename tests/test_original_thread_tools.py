"""Thread-tool checks using only the separately supplied, unchanged factory originals."""
import re
from io import BytesIO
from zipfile import ZipFile

import pytest
from fastapi.testclient import TestClient

from backend import main, plant_api, workspace_api, sources, workspace, thread_tools
from backend.plant_store import PlantStore


@pytest.fixture
def original_workflow(tmp_path, monkeypatch):
    paths = sources.resolve_files()
    hashes = {p: sources.file_digest(p) for p in paths}
    data = sources.bundle()
    drawing = next((d for d in data["drawings"] if workspace.part_title(d) == "Вал 1"), None)
    if not drawing:
        pytest.skip("Нужен оригинальный заводской комплект")
    db = tmp_path / "threads.sqlite3"
    plant = PlantStore(db, sources.bundle)
    ws = workspace.Workspace(db, sources.bundle, plant)
    monkeypatch.setattr(main, "DB", db)
    monkeypatch.setattr(plant_api, "STORE", plant)
    monkeypatch.setattr(workspace_api, "WS", ws)
    rows = {int(m[1]): r for r in plant.all("stock")
            if (m := re.search(r"!A(\d+)$", (r.get("source") or {}).get("section", "")))}
    with TestClient(main.app, base_url="http://127.0.0.1") as client:
        response = client.post("/api/ws/projects", json={"name": "Локальная сверка резьбовых переходов"})
        assert response.status_code == 200
        pid = response.json()["project"]["id"]
        base = f"/api/ws/projects/{pid}/parts/{drawing['id']}"
        assert client.post(base + "/run").status_code == 200
        yield client, base, ws, pid, drawing, rows
    assert hashes == {p: sources.file_digest(p) for p in paths}


def fields(client, base):
    response = client.get(base + "/steps/5")
    assert response.status_code == 200
    return response.json()["fields"]


def choice_with_row(fs, row, role="cut"):
    return next(f for f in fs if f.get("thread_role") == role
                and any(c["key"] == row["key"] for c in f["options"]))


def test_original_candidates_are_per_transition_and_unselected(original_workflow):
    client, base, ws, pid, drawing, rows = original_workflow
    fs = [f for f in fields(client, base) if f.get("thread_transition")]
    assert len({f["thread_transition"]["id"] for f in fs}) == 3
    assert len(fs) == 9
    assert all(f["value"] is None and f["status"] == "empty" and not f.get("proposal") for f in fs)
    assert all(f["thread_source"]["file_id"] == drawing["id"] and f["thread_source"]["page"] == 1 for f in fs)
    assert all(not re.search(r"\bNPT", c["label"], re.I) for f in fs for c in f["options"])
    small = choice_with_row(fs, rows[1258])
    assert any(c["key"] == rows[1259]["key"] for c in small["options"])
    through = next(c for c in small["options"] if c["key"] == rows[1258]["key"])
    assert any("сквозное" in s for s in through["constraints"])
    assert all(any("фактическое наличие не подтверждено" in s for s in c["constraints"]) for c in small["options"])
    axial = choice_with_row(fs, rows[1275])
    assert axial["thread_transition"]["pitch"] is None
    assert {rows[n]["key"] for n in (1242, 1235, 1243, 1275)} <= {c["key"] for c in axial["options"]}
    external = next(f for f in fs if f["thread_transition"]["side"] == "external" and f["thread_role"] == "no_go")
    assert rows[921]["key"] in {c["key"] for c in external["options"]}
    assert all(c["gauge_marks"] == ["НЕ"] for c in external["options"])
    outer_go = next(f for f in fs if f["thread_transition"]["id"] == external["thread_transition"]["id"] and f["thread_role"] == "go")
    assert outer_go["options"] == [] and outer_go["value"] is None
    forbidden = {rows[n]["key"] for n in (922, 923, 1006, 1007, 1008, 1106)}
    assert forbidden.isdisjoint(c["key"] for c in external["options"])
    assert rows[836]["key"] not in {c["key"] for f in fs if f["thread_role"] == "cut" for c in f["options"]}
    assert all(c["key"] != rows[921]["key"] for f in fs if f["thread_role"] == "go" for c in f["options"])
    for step in range(1, 9):
        assert client.get(base + f"/steps/{step}").status_code == 200
    route = next(f for f in client.get(base + "/steps/7").json()["fields"] if f["id"] == "thread:line")
    assert route["parts"]["tool"] is None
    assert len(route["parts"]["thread_tools"]) == len(fs)
    assert all(t["key"] is None for t in route["parts"]["thread_tools"])
    exported = client.get(base + "/export.xlsx")
    assert exported.status_code == 200
    with ZipFile(BytesIO(exported.content)) as book:
        assert book.testzip() is None
        sheet = book.read("xl/worksheets/sheet6.xml").decode()
        assert "Шаг не указан" in sheet and "Резьбовая выноска" in sheet
    copies = ws.bundle_for(pid)
    assert {d["id"]: d["sha256"] for d in copies["drawings"]} == {
        d["id"]: d["sha256"] for d in sources.bundle()["drawings"]}


def test_real_choices_validate_and_survive_recompute(original_workflow):
    client, base, ws, pid, drawing, rows = original_workflow
    fs = fields(client, base)
    f = choice_with_row(fs, rows[1258])
    endpoint = base + "/steps/5/value"
    before = ws.state(pid, drawing["id"])
    assert client.post(endpoint, json={"field": f["id"], "value": rows[1227]["key"]}).status_code == 422
    assert ws.state(pid, drawing["id"]) == before
    outer = choice_with_row(fs, rows[921], "no_go")
    for number in (922, 1008):
        assert client.post(endpoint, json={"field": outer["id"], "value": rows[number]["key"]}).status_code == 422
    assert client.post(endpoint, json={"field": f["id"], "value": rows[1258]["key"]}).status_code == 200
    current = next(x for x in fields(client, base) if x["id"] == f["id"])
    assert current["status"] == "edited"  # An explicit choice alone is not confirmation.
    assert client.post(base + "/steps/5/confirm", json={"fields": [f["id"]]}).status_code == 200
    assert client.post(base + "/run").status_code == 200
    current = next(x for x in fields(client, base) if x["id"] == f["id"])
    assert current["value"] == rows[1258]["key"] and current["status"] == "confirmed"
    assert current["source"] == rows[1258]["source"]
    assert all(x["value"] is None for x in fields(client, base)
               if x.get("thread_transition") and x["id"] != f["id"])


def test_preexisting_general_choice_is_preserved_but_requires_review(original_workflow):
    client, base, ws, pid, drawing, rows = original_workflow
    # Reproduce the old saved selection with the actual original-stock key, never a fake tool.
    state = ws.state(pid, drawing["id"])
    old = state["steps"]["5"]
    old["fields"] = {"thread:choice": workspace.field("thread:choice", "Ранее выбранный инструмент", rows[1227]["key"],
                                                   source=rows[1227]["source"], kind="tool", op="thread", status="confirmed")}
    old["order"] = ["thread:choice"]
    ws.save(pid, drawing["id"], state)
    shown = fields(client, base)[0]
    assert shown["value"] == rows[1227]["key"] and shown["recheck"] and shown["thread_legacy"]
    assert ws.state(pid, drawing["id"]) == state  # A GET does not rewrite a saved decision.
    assert client.post(base + "/run").status_code == 200
    old = next(f for f in fields(client, base) if f["id"] == "thread:choice")
    assert old["value"] == rows[1227]["key"] and old["provisional"] and old["recheck"]
    assert client.get(base + "/steps/5").json()["step"]["state"] == "recheck"
    assert client.post(base + "/steps/5/value", json={"field": old["id"], "value": rows[1258]["key"]}).status_code == 422
    assert all(f["value"] is None for f in fields(client, base) if f.get("thread_transition"))
    assert client.post(base + "/steps/5/skip", json={"field": old["id"], "reason": ""}).status_code == 200
    assert client.post(base + "/run").status_code == 200
    archived = next(f for f in fields(client, base) if f["id"] == old["id"])
    assert archived["value"] is None and archived["thread_history"]["value"] == rows[1227]["key"]
    assert archived["thread_history"]["source"] == rows[1227]["source"]
    assert not archived.get("plant_issue") and not archived.get("recheck")
    # The same explicit action works before an older project has been recomputed.
    ws.save(pid, drawing["id"], state)
    assert client.post(base + "/steps/5/skip", json={"field": old["id"], "reason": ""}).status_code == 200
    archived = next(f for f in fields(client, base) if f["id"] == old["id"])
    assert archived["value"] is None and archived["thread_history"]["value"] == rows[1227]["key"]


def test_original_operations_and_saved_choices_remain_accessible(original_workflow):
    client, base, ws, pid, drawing, rows = original_workflow
    response = client.post(f"/api/ws/projects/{pid}/run")
    assert response.status_code == 200
    parts = response.json()["parts"]
    assert len(parts) == len(sources.bundle()["drawings"])
    for part in parts:
        original_ops = ws.route(part["id"])["operations"]
        assert [(o["id"], o["number"]) for o in ws.operations(pid, part["id"])] == [
            (o["id"], o["number"]) for o in original_ops]
        step = f'/api/ws/projects/{pid}/parts/{part["id"]}/steps/5'
        assert client.get(step).status_code == 200
    before = ws.state(pid, drawing["id"])
    reloaded = workspace.Workspace(ws.path, sources.bundle, ws._kit_plant)
    assert reloaded.state(pid, drawing["id"]) == before
