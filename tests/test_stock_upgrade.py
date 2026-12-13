from io import BytesIO
from zipfile import ZipFile

import pytest
from fastapi.testclient import TestClient

from backend import main, plant_api, workspace_api
from backend.plant_store import PlantStore
from backend.sources import resolve_files
from backend.workspace import Workspace


def stock_workbook(qty=7):
    buf = BytesIO()
    xml = "http://schemas.openxmlformats.org/spreadsheetml/2006/main"
    rel = "http://schemas.openxmlformats.org/officeDocument/2006/relationships"
    with ZipFile(buf, "w") as z:
        z.writestr("xl/workbook.xml", f'<workbook xmlns="{xml}" xmlns:r="{rel}"><sheets>'
                   '<sheet name="Остатки" sheetId="1" r:id="rId1"/></sheets></workbook>')
        z.writestr("xl/_rels/workbook.xml.rels",
                   '<Relationships><Relationship Id="rId1" Target="worksheets/sheet1.xml"/></Relationships>')
        z.writestr("xl/worksheets/sheet1.xml", f'<worksheet xmlns="{xml}"><sheetData>'
                   '<row r="1"><c r="A1" t="inlineStr"><is><t>Остатки на 15.06.2026</t></is></c></row>'
                   '<row r="2"><c r="A2" t="inlineStr"><is><t>Наименование</t></is></c>'
                   '<c r="B2" t="inlineStr"><is><t>Количество</t></is></c></row>'
                   '<row r="3"><c r="A3" t="inlineStr"><is><t>Сверло тестовое, шт</t></is></c>'
                   f'<c r="B3"><v>{qty}</v></c></row></sheetData></worksheet>')
    return buf.getvalue()


def test_shared_warehouse_import_edit_delete_reset_across_projects(tmp_path, monkeypatch):
    db = tmp_path / "workspace.sqlite"
    empty = lambda: {"files": [], "drawings": [], "task": {}, "stock": {}}
    global_plant = PlantStore(db, empty)
    workspace = Workspace(db, empty, global_plant)
    monkeypatch.setattr(plant_api, "STORE", global_plant)
    monkeypatch.setattr(workspace_api, "WS", workspace)
    first = workspace.create("Импорт", "upload")
    second = workspace.create("Изоляция", "upload")
    with TestClient(main.app, base_url="http://127.0.0.1") as session:
        url = "/api/plant/stock"
        project = {"project": first}

        def send(content, replace=False):
            return session.post(url + "/import", params=project,
                                data={"replace": str(replace).lower()},
                                files={"files": ("Остатки.xlsx", content)})

        def items():
            return session.get(url, params=project).json()["items"]

        assert send(stock_workbook()).json() == {"rows": 1, "name": "Остатки.xlsx", "date": "15.06.2026"}
        row, = items()
        assert row["name"] == "Сверло тестовое" and row["quantity"] == 7
        assert row["source"]["section"] == "Остатки!A3" and row["source"]["date"] == "15.06.2026"
        assert session.get(url, params={"project": second}).json()["items"][0]["key"] == row["key"]
        assert session.get(url).json()["total"] == 1
        assert session.post(url + "/import", files={"files": ("Остатки.xlsx", stock_workbook())}).status_code == 409

        path = url + "/" + row["key"]
        assert session.patch(path, params=project, json={"quantity": 3}).json()["quantity"] == 3
        assert session.get(url, params={"project": second}).json()["items"][0]["quantity"] == 3
        assert session.delete(path, params=project).status_code == 200 and items() == []
        assert session.post(url + "/undo", params=project).status_code == 200 and items()[0]["quantity"] == 3
        assert session.post(url + "/undo", params=project).status_code == 200 and items()[0]["quantity"] == 7
        assert session.post(url + "/undo", params=project).status_code == 409
        for _ in range(2):
            added = session.post(url, params=project, json={"name": "Деталь QA", "kind": "part", "quantity": 4})
            assert added.status_code == 200 and added.json()["kind"] == "part"
        assert len({r["key"] for r in items()}) == 3
        assert send(b"bad xlsx", replace=True).status_code == 422 and len(items()) == 3
        assert send(stock_workbook(10)).status_code == 409 and len(items()) == 3
        assert send(stock_workbook(10), replace=True).status_code == 200 and len(items()) == 1

        # A fresh workspace instance reads the same imported baseline from SQLite.
        monkeypatch.setattr(workspace_api, "WS", Workspace(db, empty, global_plant))
        assert session.patch(path, params=project, json={"quantity": 0}).json()["quantity"] == 0
        assert session.post(url + "/reset", params=project).status_code == 200
        assert items()[0]["quantity"] == 10
        assert session.post(url + "/restore-snapshot").status_code == 200
        assert items()[0]["quantity"] == 0
        assert session.post(url + "/restore-snapshot").status_code == 200
        assert items()[0]["quantity"] == 10


def test_shared_equipment_backfills_existing_empty_snapshot_without_live_mutation(tmp_path):
    empty = lambda: {"files": [], "stock": {}}
    global_plant = PlantStore(tmp_path / "shared.sqlite", empty)
    path = tmp_path / "project.sqlite"
    assert PlantStore(path, empty).all("machine") == []
    machine = global_plant.add("machine", {"name": "Станок QA", "model": "QA1", "quantity": 2})
    project_plant = PlantStore(path, empty, machine_fallback=global_plant)
    row, = project_plant.all("machine")
    assert row["key"] == machine["key"] and row["quantity"] == 2 and not row["added"]
    project_plant.update("machine", row["key"], {"quantity": 0})
    assert global_plant.get("machine", row["key"])["quantity"] == 2
    project_plant.delete("machine", row["key"])
    assert project_plant.all("machine") == []


def test_factory_warehouse_attachment_imports_locally(tmp_path, monkeypatch):
    source = next((p for p in resolve_files() if p.suffix.lower() == ".xlsx"), None)
    if source is None:
        pytest.skip("Нет заводского XLSX в локальном комплекте")
    db = tmp_path / "workspace.sqlite"
    empty = lambda: {"files": [], "drawings": [], "task": {}, "stock": {}}
    global_plant = PlantStore(db, empty)
    workspace = Workspace(db, empty, global_plant)
    monkeypatch.setattr(plant_api, "STORE", global_plant)
    monkeypatch.setattr(workspace_api, "WS", workspace)
    params = {"project": workspace.create("Файл из ТЗ (локальный тест)", "upload")}
    with TestClient(main.app, base_url="http://127.0.0.1") as session:
        result = session.post("/api/plant/stock/import", params=params, files={"files": (source.name, source.read_bytes())})
        assert result.status_code == 200 and result.json()["rows"] > 1000
        meta = session.get("/api/plant/stock", params={**params, "q": "метчик m12", "in_stock": "true"}).json()
        assert meta["found"] > 0 and result.json()["date"] in meta["meta"]["source"]
        end = session.get("/api/plant/stock", params={**params, "offset": 1000, "limit": 100}).json()
        assert len(end["items"]) == 100

def test_bundled_snapshot_backfills_existing_global_store_without_overwriting_rows(tmp_path):
    from pathlib import Path
    from backend.plant_store import SHARED_STOCK_NAME

    source = Path(__file__).resolve().parents[1] / "references" / SHARED_STOCK_NAME
    empty = lambda: {"files": [], "stock": {}}
    db = tmp_path / "global.sqlite"
    legacy = PlantStore(db, empty)
    row = legacy.add("stock", {"name": "Уже введённая позиция QA", "quantity": 8})
    stock = PlantStore(db, empty, stock_file=source)
    rows = stock.all("stock")
    assert len(rows) == 5188 and stock.get("stock", row["key"])["quantity"] == 8
    seeded = rows[1]
    stock.update("stock", seeded["key"], {"quantity": 0})
    restarted = PlantStore(db, empty, stock_file=source)
    assert len(restarted.all("stock")) == 5188
    assert restarted.get("stock", seeded["key"])["quantity"] == 0
