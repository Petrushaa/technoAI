"""Local integration checks: only the unchanged, separately supplied factory kit.

No drawing text, engineering values or replacement fixtures belong in this file.
Run: python -m pytest tests/test_original_title_block.py -q
"""
from io import BytesIO
from zipfile import ZipFile

import pytest
from fastapi.testclient import TestClient

from backend import engine, sources, workspace
from backend.part_geometry import MATERIAL


@pytest.fixture(scope="module")
def originals():
    paths = sources.resolve_files()
    before = {p: sources.file_digest(p) for p in paths}
    data = sources.bundle()
    target = next((d for d in data["drawings"]
                   if (engine.drawing_facts(d, data).get("name") or {}).get("value") == "Вал 1"), None)
    if target is None:
        pytest.skip("Нужен оригинальный заводской комплект: Вал 1")
    yield data, target
    assert before == {p: sources.file_digest(p) for p in paths}, "Оригиналы изменились"


def test_complete_title_literal_is_shared(originals):
    data, target = originals
    assert engine.drawing_facts(target, data)["variant"]["variant"] == "00"
    assert engine.drawing_facts(target, data)["variant"]["figure"] == "1"
    for drawing in data["drawings"]:
        form = workspace.drawing_facts(drawing)
        catalog = engine.drawing_facts(drawing, data)["material"]
        assert form["title_material"] and not form["material_conflict"]
        assert form["material"] == catalog["value"]
        page = form["material_page"]
        assert catalog["source"]["page"] == page
        assert catalog["source"]["file_id"] == drawing["id"]
        assert catalog["source"]["excerpt"] == form["material_evidence"] == form["material"]
        assert form["material"] in drawing["fragments"][page - 1]
        assert MATERIAL.fullmatch(form["material"])


def test_original_workflow_keeps_mass_and_blank_unverified(originals, tmp_path, monkeypatch):
    from backend import main, plant_api, workspace_api
    from backend.plant_store import PlantStore

    data, drawing = originals
    db = tmp_path / "title-check.sqlite3"
    plant = PlantStore(db, sources.bundle)
    monkeypatch.setattr(main, "DB", db)
    monkeypatch.setattr(plant_api, "STORE", plant)
    monkeypatch.setattr(workspace_api, "WS", workspace.Workspace(db, sources.bundle, plant))
    with TestClient(main.app, base_url="http://127.0.0.1") as client:
        response = client.get(f"/api/drawings/{drawing['id']}")
        assert response.status_code == 200
        catalog_material = next(f for f in response.json()["facts"] if f["label"] == "Материал")
        response = client.post("/api/ws/projects", json={"name": "Локальная сверка основной надписи"})
        assert response.status_code == 200
        pid = response.json()["project"]["id"]
        base = f"/api/ws/projects/{pid}/parts/{drawing['id']}"
        assert client.post(base + "/run").status_code == 200
        response = client.get(base + "/steps/1")
        assert response.status_code == 200
        fields = {f["id"]: f for f in response.json()["fields"]}
        material = fields["material"]
        facts = workspace.drawing_facts(drawing)
        assert material["value"] == facts["material"]
        assert material["status"] == "auto"  # Extracted, never confirmed implicitly.
        assert material["source"]["file"] == drawing["name"]
        assert material["source"]["page"] == facts["material_page"]
        assert material["source"]["excerpt"] == material["value"]
        assert material["value"] == catalog_material["value"]
        assert material["source"] == catalog_material["source"]
        assert fields["mass"]["value"] is None
        assert fields["mass"]["status"] == "empty"
        assert "исполнением" in fields["mass"]["reason"]
        assert fields["mass"]["source"]["page"] == facts["mass_review_source"]["page"]
        for key in ("blank_d", "blank_l"):
            assert fields[key]["value"] is None
        for step in range(2, 9):
            assert client.get(base + f"/steps/{step}").status_code == 200
        export = client.get(base + "/export.xlsx")
        assert export.status_code == 200
        with ZipFile(BytesIO(export.content)) as book:
            assert book.testzip() is None
        copied = workspace_api.WS.bundle_for(pid)
        assert {f["id"]: f["sha256"] for f in copied["drawings"]} == {
            f["id"]: f["sha256"] for f in data["drawings"]}
