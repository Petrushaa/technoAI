"""Thread-tool checks using only the separately supplied, unchanged factory originals."""
import json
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
    assert len({f["thread_transition"]["id"] for f in fs}) == 4
    assert len(fs) == 12
    assert all(f["value"] is None and f["status"] == "empty" and not f.get("proposal") for f in fs)
    assert all(f["thread_source"]["file_id"] == drawing["id"] and f["thread_source"]["page"] == 1 for f in fs)
    assert all(not re.search(r"\bNPT", c["label"], re.I) for f in fs for c in f["options"])
    small = choice_with_row(fs, rows[1258])
    groups = {f["thread_transition"]["hole_type"]: f for f in fs
              if f["thread_transition"]["diameter"] == 5 and f["thread_role"] == "cut"}
    assert small == groups["through"]
    blind = groups["blind"]
    assert small["thread_transition"]["bolt_circle_mm"] == 99
    assert blind["thread_transition"]["bolt_circle_mm"] == 38.6
    assert small["thread_transition"]["position_pt"] == [664.44, 325.2]
    assert blind["thread_transition"]["position_pt"] == [709.92, 313.44]
    for group in groups.values():
        spec = group["thread_transition"]
        assert spec["count_per_callout"] == 7 and spec["text_copies"] == 2 and spec["pitch"] is None
        assert spec["review"]["document_sha256"] == drawing["sha256"]
        assert "Сверенная разметка" in group["thread_source"]["section"]
        assert {f["thread_role"] for f in fs if f["thread_transition"]["id"] == spec["id"]} == {"cut", "go", "no_go"}
    assert not any("скв" in c["label"].casefold() for c in blind["options"])
    assert rows[1398]["key"] in {c["key"] for c in small["options"]}  # «М/Р СКВ М5, шт»
    assert rows[1340]["key"] not in {c["key"] for c in small["options"]}  # «М/Р ГЛ М5х0,8»
    assert rows[1340]["key"] in {c["key"] for c in blind["options"]}
    assert {rows[n]["key"] for n in (1259, 1295)} <= {c["key"] for c in blind["options"]}
    forming = next(c for c in blind["options"] if c["key"] == rows[1295]["key"])
    assert any("Бесстружечное" in s for s in forming["constraints"])
    assert any(c["key"] == rows[1259]["key"] for c in small["options"])
    through = next(c for c in small["options"] if c["key"] == rows[1258]["key"])
    assert any("сквозное" in s for s in through["constraints"])
    assert all(any("фактическое наличие не подтверждено" in s for s in c["constraints"]) for c in small["options"])
    axial = choice_with_row(fs, rows[1275])
    assert axial["thread_transition"]["pitch"] is None
    assert axial["thread_transition"]["hole_type"] == "blind"
    assert {rows[n]["key"] for n in (1252, 1298)}.isdisjoint(c["key"] for c in axial["options"])  # гаечные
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
        for label in ("окружность Ø99 · сквозные", "окружность Ø38,6 · глухие"):
            assert sheet.count(label) == 3
            assert label in book.read("xl/worksheets/sheet8.xml").decode()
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
    blind = next(x for x in fs if x.get("thread_role") == "cut" and x["thread_transition"].get("bolt_circle_mm") == 38.6)
    for number in (1258, 1398):
        assert client.post(endpoint, json={"field": blind["id"], "value": rows[number]["key"]}).status_code == 422
    assert client.post(endpoint, json={"field": blind["id"], "value": rows[1259]["key"]}).status_code == 200
    assert client.post(base + "/run").status_code == 200
    saved = {x["id"]: x for x in fields(client, base)}
    assert saved[f["id"]]["status"] == "confirmed" and saved[f["id"]]["value"] == rows[1258]["key"]
    assert saved[blind["id"]]["status"] == "edited" and saved[blind["id"]]["value"] == rows[1259]["key"]
    with ZipFile(BytesIO(client.get(base + "/export.xlsx").content)) as book:
        sheet = book.read("xl/worksheets/sheet6.xml").decode()
        for group, model, line in (("Ø99", "H320TC", "1258"), ("Ø38,6", "H350TC", "1259")):
            row = next(r for r in sheet.split("</row>") if model in r)
            assert group in row and "Резьбовая выноска" in row and f"!A{line}" in row
            assert model in book.read("xl/worksheets/sheet8.xml").decode()


def test_original_locations_are_not_carried_to_other_drawings(original_workflow):
    client, base, ws, pid, drawing, rows = original_workflow
    docs = {workspace.part_title(d): d for d in sources.bundle()["drawings"]}
    other_shaft = [t for t in thread_tools.callouts(docs["Вал 2"]) if t["diameter"] == 5]
    assert len(other_shaft) == 1 and other_shaft[0]["text_copies"] == 2
    assert not other_shaft[0]["view_verified"] and other_shaft[0]["hole_type"] is None
    housing = [t for t in thread_tools.callouts(docs["Корпус 2"]) if t["diameter"] == 8]
    assert {t["count_per_callout"] for t in housing} == {2, 6}
    assert len({t["id"] for t in housing}) == 2
    assert all(t["hole_type"] is None and not t["view_verified"] for t in housing)


def test_review_packet_addresses_independent_real_stock_choices(original_workflow):
    client, base, ws, pid, drawing, rows = original_workflow
    step = base + "/steps/5"
    packet = client.get(step + "/agent-packet").json()["data"]["fields"]
    cuts = [item for item in packet if item.get("thread_role") == "cut" and "M5-" in item["label"]]
    assert len(cuts) == 2 and len({c["operation"] for c in cuts}) == 2
    through = next(c for c in cuts if "Ø99" in c["label"])
    blind = next(c for c in cuts if "Ø38,6" in c["label"])
    # Local packet round trip only: use IDs and positions from the actual warehouse, no remote model.
    choices = [(through, 1258), (blind, 1258), (blind, 1259)]
    reply = {"recommendations": [{"operation": item["operation"], "key": rows[row]["key"],
                                  "reason": rows[row]["name"]} for item, row in choices]}
    response = client.post(step + "/agent-reply", json={"reply": json.dumps(reply)}).json()
    assert response["result"]["applied"] == [through["id"], blind["id"]]
    assert len(response["result"]["rejected"]) == 1
    assert all(not f["value"] for f in response["view"]["fields"] if f.get("thread_transition"))
    accepted = client.post(step + "/accept", json={"field": blind["id"]}).json()
    chosen = {x["id"]: x for x in accepted["fields"]}
    assert not chosen[through["id"]]["value"]
    assert chosen[blind["id"]]["value"] == rows[1259]["key"] and chosen[blind["id"]]["status"] == "edited"
    assert chosen[blind["id"]]["source"] == rows[1259]["source"]
    assert client.post(step + "/confirm", json={"fields": [blind["id"]]}).status_code == 200
    stored = ws.state(pid, drawing["id"])["steps"]["5"]["fields"]
    assert stored[blind["id"]]["status"] == "confirmed" and stored[through["id"]]["status"] == "empty"


def test_pre_split_choices_are_not_copied_to_either_circle(original_workflow):
    client, base, ws, pid, drawing, rows = original_workflow
    endpoint = base + "/steps/5"
    initial = fields(client, base)
    axial = choice_with_row(initial, rows[1275])
    outer = choice_with_row(initial, rows[921], "no_go")
    for item, number in ((axial, 1275), (outer, 921)):
        assert client.post(endpoint + "/value", json={"field": item["id"], "value": rows[number]["key"]}).status_code == 200
    assert client.post(endpoint + "/confirm", json={"fields": [axial["id"], outer["id"]]}).status_code == 200

    # Reconstruct the prior schema using the same original fragments and real stock keys.
    old_m5 = next(t for t in thread_tools.callouts({"fragments": drawing["fragments"]}) if t["diameter"] == 5)
    old_m5.pop("position_pt")
    state = ws.state(pid, drawing["id"])
    step = state["steps"]["5"]
    step["fields"] = {k: v for k, v in step["fields"].items() if (v.get("thread_transition") or {}).get("diameter") != 5}
    legacy = {}
    for role, number in (("cut", 1258), ("go", None), ("no_go", 836)):
        fid = f'thread:thread-{old_m5["id"]}-{role}:choice'
        old = workspace.field(fid, old_m5["label"] + " · " + role, rows[number]["key"] if number else None,
                              source=rows[number]["source"] if number else None, op="thread", kind="tool",
                              status="confirmed" if number else "empty", required=True)
        old.update(thread_transition=old_m5, thread_role=role)
        step["fields"][fid] = old
        if number:
            legacy[fid] = number
    step["order"] = list(step["fields"])
    ws.save(pid, drawing["id"], state)

    def persisted():
        with ws.db() as con:
            return con.execute("SELECT content FROM ws_part WHERE project=? AND part=?", (pid, drawing["id"])).fetchone()[0]

    before = persisted()
    view = client.get(endpoint).json()
    assert view["step"]["state"] == "recheck"
    assert persisted() == before
    visible = {x["id"]: x for x in view["fields"]}
    split = [x for x in visible.values() if (x.get("thread_transition") or {}).get("diameter") == 5]
    assert len(split) == 6 and all(not x["value"] and x["status"] == "empty" for x in split)
    route = next(x for x in client.get(base + "/steps/7").json()["fields"] if x["id"] == "thread:line")
    assert not {t["field"] for t in route["parts"]["thread_tools"]}.intersection(legacy)
    for fid, number in legacy.items():
        assert visible[fid]["thread_legacy"] and visible[fid]["recheck"] and not visible[fid]["editable"]
        assert visible[fid]["value"] == rows[number]["key"]
        assert client.post(endpoint + "/value", json={"field": fid, "value": rows[1259]["key"]}).status_code == 422
    assert client.post(base + "/run").status_code == 200
    for fid in legacy:
        assert client.post(endpoint + "/skip", json={"field": fid, "reason": ""}).status_code == 200
    assert client.post(base + "/run").status_code == 200
    final = {x["id"]: x for x in fields(client, base)}
    for fid, number in legacy.items():
        assert final[fid]["value"] is None and final[fid]["thread_history"]["value"] == rows[number]["key"]
        assert final[fid]["thread_history"]["source"] == rows[number]["source"]
        assert not final[fid].get("recheck")
    assert all(final[x["id"]]["value"] is None for x in split)
    for item, number in ((axial, 1275), (outer, 921)):
        assert final[item["id"]]["status"] == "confirmed" and final[item["id"]]["value"] == rows[number]["key"]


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
