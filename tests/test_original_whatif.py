"""What-If integration on unchanged factory drawings and catalogue, in a disposable DB."""
from io import BytesIO
from zipfile import ZipFile

import pytest
from fastapi.testclient import TestClient

from backend import engine, main, plant_api, project_store, sources, workspace, workspace_api
from backend.plant_store import PlantStore
from backend.production import PRESET_ID


ROOT = "/api/project/work"


@pytest.fixture
def factory(tmp_path, monkeypatch):
    paths = sources.resolve_files()
    before = {p: sources.file_digest(p) for p in paths}
    data = sources.bundle()
    drawing = next((d for d in data["drawings"] if workspace.part_title(d) == "Вал 1"), None)
    if not drawing or not data["equipment"]:
        pytest.skip("Нужен оригинальный заводской комплект с каталогом оборудования")
    db = tmp_path / "what-if.sqlite3"
    plant = PlantStore(db, sources.bundle)
    monkeypatch.setattr(main, "DB", db)
    monkeypatch.setattr(plant_api, "STORE", plant)
    monkeypatch.setattr(workspace_api, "WS", workspace.Workspace(db, sources.bundle, plant))
    with TestClient(main.app, base_url="http://127.0.0.1") as client:
        yield client, drawing["id"], data
    assert before == {p: sources.file_digest(p) for p in paths}


def ok(response):
    assert response.status_code == 200, response.text
    return response.json()


def operation(record, key):
    return next(op for op in record["result"]["operations"] if op["id"] == key)


def original_rows(data):
    rows = [engine.machine_row(line) for line in data["equipment"] if "5350А" in line["line"]]
    assert [r["page"] for r in rows] == [5, 13]
    return rows


def test_model_keeps_both_evidence_rows_without_summing_stock(factory):
    client, drawing, data = factory
    originals = original_rows(data)
    rec = ok(client.post(ROOT, json={"drawing_id": drawing}))
    spline = operation(rec, "spline")
    candidate, = spline["equipment"]
    assert candidate["model"] == "5350А" and candidate["key"] == originals[0]["key"]
    assert candidate["availability"] == "unknown" and candidate["quantity"] is None
    assert spline["machine"] is spline["time"] is None
    assert [(r["key"], r["file_id"], r["page"], r["excerpt"]) for r in candidate["source_rows"]] == [
        (r["key"], r["file_id"], r["page"], r["excerpt"]) for r in originals]
    recommendation, = [r for r in rec["result"]["recommendations"]
                        if r["target"] == "equipment" and r["operation"] == "spline"]
    assert [r["page"] for r in recommendation["sources"]] == [5, 13]
    assert len(recommendation["alternatives"]) == 1
    assert candidate["identity_note"] in recommendation["limits"]
    assert not rec["result"]["comparison"]["criteria"]["resources"]["available"]
    config = ok(client.get(f"/api/project/profiles/{PRESET_ID}"))["config"]
    resource, = [r for r in config["equipment"] if "5350А" in r["name"]]
    assert all(r["excerpt"] in resource["source"] for r in originals)
    assert resource["availability"] == "unknown" and resource["quantity"] is None
    export = client.get(f"{ROOT}/{rec['id']}/export.xlsx")
    assert export.status_code == 200
    with ZipFile(BytesIO(export.content)) as book:
        assert book.testzip() is None
        basis = book.read("xl/worksheets/sheet4.xml").decode()
        assert all(r["excerpt"] in basis for r in originals)
    # Identical text on three pages is also three references, not three machines.
    drill, = [r for r in operation(rec, "bore")["equipment"] if "2Н135" in r["excerpt"]]
    assert [s["page"] for s in drill["source_rows"]] == [5, 12, 16]


def test_exclusion_by_either_reference_and_heat_preview_never_commit(factory):
    client, drawing, data = factory
    rec = ok(client.post(ROOT, json={"drawing_id": drawing}))
    url = f"{ROOT}/{rec['id']}"
    before = main.DB.read_bytes()
    first, second = original_rows(data)
    heat, = operation(rec, "heat")["equipment"]
    assert "ИОН-75И" in heat["excerpt"]
    for op, row in (("spline", first), ("spline", second), ("heat", heat)):
        change = {"version": rec["version"], "equipment_out": [row["key"]]}
        preview = ok(client.post(url + "/preview", json=change))
        after = operation(preview, op)
        assert after["equipment"] == [] and after["machine"] is after["time"] is None
        assert all(a["operation"] != op for a in preview["result"]["alternatives"])
        assert any(q["id"] == f"equipment.{op}" for q in preview["diff"]["new_questions"])
        diff = next(d for d in preview["diff"]["operations"] if d["operation"] == op)
        assert diff["changes"]["equipment_count"] == [1, 0]
        assert not preview["diff"]["time_comparable"]
    forbidden = {"version": rec["version"], "equipment_out": [second["key"]],
                 "assignments": {"spline": first["key"]}}
    assert client.post(url + "/preview", json=forbidden).status_code == 422
    saved = ok(client.get(url))
    assert saved["config"] == rec["config"] and saved["version"] == rec["version"]
    assert saved["result"] == rec["result"] and main.DB.read_bytes() == before


def test_exclusions_cover_all_operations_on_original_drawings(factory):
    client, _, data = factory
    for drawing in data["drawings"]:
        rec = ok(client.post(ROOT, json={"drawing_id": drawing["id"]}))
        url = f"{ROOT}/{rec['id']}"
        before = main.DB.read_bytes()
        groups = {r["key"]: {s["key"] for s in r["source_rows"]}
                  for op in rec["result"]["operations"] for r in op["equipment"] if r.get("source_rows")}
        assert groups
        for aliases in groups.values():
            for key in aliases:
                preview = ok(client.post(url + "/preview", json={"version": 1, "equipment_out": [key]}))
                assert not preview["result"]["summary"]["errors"]
                for op in preview["result"]["operations"]:
                    for row in op["equipment"]:
                        assert row["key"] not in aliases
                        assert aliases.isdisjoint(s["key"] for s in row.get("source_rows", ()))
        assert main.DB.read_bytes() == before


def test_confirmed_legacy_alias_is_not_reassigned_on_preview_or_apply(factory):
    client, drawing, data = factory
    first, second = original_rows(data)
    doc = f"/api/drawings/{drawing}"
    saved = ok(client.post(doc + "/review", json={"operation": "spline",
                                                 "machine_key": second["key"], "checked": True}))
    assert saved["selected_machine"]["page"] == 13 and not ok(client.get(doc))["reviews"]["spline"]["stale"]
    rec = ok(client.post(ROOT, json={"drawing_id": drawing}))
    url = f"{ROOT}/{rec['id']}"
    before = main.DB.read_bytes()
    same = ok(client.post(url + "/preview", json={"version": 1, "assignments": {"spline": first["key"]}}))
    for record in (rec, same):
        op = operation(record, "spline")
        assert op["machine"]["key"] == second["key"] and op["machine"]["page"] == 13
        assert op["review_applies"] and not op.get("invalidated")
        assert all(a["operation"] != "spline" for a in record["result"]["alternatives"])
    change = {"version": 1, "equipment_out": [first["key"]]}
    preview = ok(client.post(url + "/preview", json=change))
    assert main.DB.read_bytes() == before
    after = operation(preview, "spline")
    assert not after["equipment"] and after["machine"] is after["selected_machine"] is None
    assert after["invalidated"] and not after["review_applies"]
    applied = ok(client.post(url + "/apply", json={**change, "token": preview["token"]}))
    assert applied["version"] == 2 and not operation(applied, "spline")["equipment"]
    assert operation(ok(client.get(url + "?version=1")), "spline")["machine"]["key"] == second["key"]
    assert client.post(url + "/apply", json={**change, "token": preview["token"]}).status_code == 409


def test_pre_grouping_snapshot_with_alias_cannot_restore_an_excluded_model(factory):
    client, drawing, data = factory
    rec = ok(client.post(ROOT, json={"drawing_id": drawing}))
    first, second = original_rows(data)
    url = f"{ROOT}/{rec['id']}"
    # Replay the old persisted row-based format with the two exact factory rows.
    rec["result"].pop("equipment_identity")
    rec["config"]["assignments"]["spline"] = second["key"]
    op = operation(rec, "spline")
    op.update(equipment=[first, second], machine=second)
    rec["version"] = 2
    project_store.append(main.DB, rec["id"], rec, 1)
    shown = ok(client.get(url))
    assert len(operation(shown, "spline")["equipment"]) == 1
    assert operation(shown, "spline")["machine"]["page"] == 13
    assert not any(a["operation"] == "spline" for a in shown["result"]["alternatives"])
    change = {"version": 2, "equipment_out": [first["key"]]}
    assert not operation(ok(client.post(url + "/preview", json=change)), "spline")["equipment"]
    rec["config"]["excluded"]["equipment"] = [first["key"]]
    op["equipment"] = [second]
    rec["version"] = 3
    project_store.append(main.DB, rec["id"], rec, 2)
    before = main.DB.read_bytes()
    stale = operation(ok(client.get(url)), "spline")
    assert stale["previous_machine"]["key"] == second["key"]
    assert not stale["equipment"] and stale["machine"] is None and stale["invalidated"]
    rerun = ok(client.post(url + "/preview", json={"version": 3}))
    assert not operation(rerun, "spline")["equipment"] and main.DB.read_bytes() == before
