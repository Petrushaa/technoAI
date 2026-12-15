"""Local integration checks: only the unchanged, separately supplied factory kit.

No drawing text, engineering values or replacement fixtures belong in this file.
Run: python -m pytest tests/test_original_title_block.py -q
"""
from contextlib import closing
from io import BytesIO
from xml.etree import ElementTree as ET
from zipfile import ZipFile

import pytest
from fastapi.testclient import TestClient

from backend import engine, sources, workspace
from backend.part_geometry import MATERIAL
from backend.vector_pdf import PDFIUM_LOCK


@pytest.fixture(scope="module")
def originals():
    paths = sources.resolve_files()
    before = {p: sources.file_digest(p) for p in paths}
    data = sources.bundle()
    target = next((d for d in data["drawings"]
                   if (engine.drawing_facts(d, data).get("name") or {}).get("value") == "Вал 1"), None)
    if not any(p.name.casefold().startswith("вал 1") and p.suffix.lower() == ".pdf" for p in paths):
        pytest.skip("Нужен оригинальный заводской комплект: Вал 1")
    assert target is not None, data.get("warnings")
    assert len(data["drawings"]) == 4, data.get("warnings")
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


def _literal(drawing):
    """Independent PDFium bounded read below the actual label; no replacement drawing or test mass."""
    import pypdfium2 as pdfium
    with PDFIUM_LOCK, pdfium.PdfDocument(sources.FOLDER / drawing["name"]) as pdf, closing(pdf[0]) as page:
        with closing(page.get_textpage()) as layer, closing(layer.search("Масса")) as search:
            i, n = search.get_next()
            x0, y0, _, y1 = layer.get_charbox(i)
            x1 = layer.get_charbox(i + n - 1)[2]
            h = y1 - y0
            return layer.get_text_bounded(x0 - 1, y0 - 4.5 * h, x1 + 1, y0 - h).strip()


def _mass_row(response):
    assert response.status_code == 200
    with ZipFile(BytesIO(response.content)) as book:
        assert book.testzip() is None
        root = ET.fromstring(book.read("xl/worksheets/sheet2.xml"))
        rows = [{c.get("r")[0]: "".join(c.itertext()) for c in row} for row in root.findall(".//{*}row")]
        mass, = [r for r in rows if r.get("A") == "Масса детали"]
        return mass


def _mass(response):
    assert response.status_code == 200
    return next(f for f in response.json()["fields"] if f["id"] == "mass")


def test_original_coordinates_and_catalog_match(originals):
    data, target = originals
    for drawing in data["drawings"]:
        literal = _literal(drawing)
        cell, = drawing["title_mass_cells"]
        assert cell["literal"] == literal and cell["page"] == 1
        l, top, r, bottom = cell["heading_bbox"]
        x0, y0, x1, y1 = cell["bbox"]
        assert l < (x0 + x1) / 2 < r and top < bottom < y0 < y1
        assert literal in drawing["fragments"][0]
        assert workspace.drawing_facts(drawing)["mass_kg"] == float(literal.replace(",", "."))
        raw = (sources.FOLDER / drawing["name"]).read_bytes()
        assert sources.drawing_geometry(raw, drawing["pages"])["title_mass_cells"] == [cell]
        facts = engine.drawing_facts(drawing, data)
        candidates = [f for f in facts["facts"] if f["label"] == "Масса готовой детали"]
        if facts["options"] and not facts["variant"]:
            assert not candidates and facts["mass_variant_issue"]
            assert any(literal in note for note in facts["issues"])
        else:
            candidate, = candidates
            assert candidate["source"]["page"] == 1 and candidate["value"] == literal
            assert candidate["status"] == "auto" and "ГОСТ" not in candidate["source"]["excerpt"]
            assert "не напечатана" in candidate["review"]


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
        catalog_mass = next(f for f in response.json()["facts"] if f["label"] == "Масса готовой детали")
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
        mass = fields["mass"]
        literal = _literal(drawing)
        assert mass["value"] == float(literal.replace(",", "."))
        assert mass["status"] == "auto" and mass["title_cell"]["literal"] == literal
        assert mass["source"] == catalog_mass["source"]
        assert mass["source"]["page"] == 1 and mass["source"]["file"] == drawing["name"]
        assert literal in mass["source"]["excerpt"] and "ГОСТ" not in mass["source"]["excerpt"]
        assert "не напечатана" in mass["geometry_note"]
        assert workspace.Workspace.machine_inputs(workspace_api.WS.state(pid, drawing["id"]), facts)[0]["mass_kg"] is None
        assert all(not f["id"].startswith("blank_mass") or f["value"] is None for f in fields.values())
        for key in ("blank_d", "blank_l"):
            assert fields[key]["value"] is None
        for step in range(2, 9):
            assert client.get(base + f"/steps/{step}").status_code == 200
        row = _mass_row(client.get(base + "/export.xlsx"))
        assert float(row["B"]) == mass["value"] and row["D"] == "На сверку"
        assert all(x in row["F"] for x in (drawing["name"], "стр. 1", "графа «Масса»", literal))
        assert "не напечатана" in row["H"]
        step = base + "/steps/1"
        assert _mass(client.post(step + "/confirm", json={"fields": ["mass"]}))["status"] == "confirmed"
        assert _mass(client.post(step + "/compute"))["status"] == "confirmed"
        assert _mass_row(client.get(base + "/export.xlsx"))["D"] == "сверено"
        # A manual rejection must survive recompute; restoring the literal is an explicit manual edit.
        assert _mass(client.post(step + "/value", json={"field": "mass", "value": None}))["value"] is None
        assert _mass(client.post(step + "/compute"))["value"] is None
        manual = {"field": "mass", "value": literal, "note": "Сверка с основной надписью, лист 1"}
        assert _mass(client.post(step + "/value", json=manual))["status"] == "edited"
        edited = _mass(client.post(base + "/run"))
        assert edited["status"] == "edited" and edited["value"] == mass["value"] and edited["note"] == manual["note"]
        before_export = workspace_api.WS.state(pid, drawing["id"])
        row = _mass_row(client.get(base + "/export.xlsx"))
        assert row["D"] == "изменено технологом" and manual["note"] in row["F"]
        assert before_export == workspace_api.WS.state(pid, drawing["id"])
        copied = workspace_api.WS.bundle_for(pid)
        assert {f["id"]: f["sha256"] for f in copied["drawings"]} == {
            f["id"]: f["sha256"] for f in data["drawings"]}

        # Upload the same originals, not a fixture. A drawing with several variants
        # must not silently get the base mass in the absence of a task selection.
        def upload(names):
            items = [("files", (name, (sources.FOLDER / name).read_bytes())) for name in names]
            response = client.post("/api/ws/projects/upload", files=items)
            assert response.status_code == 200 and not response.json()["upload"]["refused"]
            pid = response.json()["project"]["id"]
            return f"/api/ws/projects/{pid}/parts/{drawing['id']}/steps/1"

        single = upload([drawing["name"]])
        blocked = _mass(client.post(single + "/compute"))
        assert blocked["value"] is None and blocked["source_conflict"]
        assert "исполнен" in blocked["reason"] and literal in blocked["source"]["excerpt"]
        matched = upload([drawing["name"], data["task"]["file"]])
        uploaded = _mass(client.post(matched + "/compute"))
        assert uploaded["value"] == mass["value"] and uploaded["status"] == "auto"
        assert uploaded["source"] == mass["source"]
