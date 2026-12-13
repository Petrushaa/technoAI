"""Проект из загруженных файлов: распознавание по содержимому, свои справочники у каждого проекта."""
from io import BytesIO

import pytest
from pypdf import PdfWriter
from fastapi.testclient import TestClient

from backend import main, plant_api, workspace_api
from backend.plant_parse import parse_equipment
from backend.plant_store import PlantStore
from backend.sources import FOLDER, bundle, bundle_of, is_equipment_catalog, xlsx_stock
from backend.workspace import Workspace

KIT = {
    "shaft": "Вал 2 Чертеж.pdf",
    "housing": "Корпус 2 чертеж.pdf",
    "equipment": "Оборудование предприятия.pdf",
    "stock": "Перечень инструмента на складе.xlsx",
    "task": "Техническое задание.docx",
}
needs_kit = pytest.mark.skipif(not all((FOLDER / n).is_file() for n in KIT.values()),
                               reason="Нужен комплект задания в «Приложение к заданию»")


@pytest.fixture
def client(tmp_path):
    db = tmp_path / "ws.sqlite3"
    old = plant_api.STORE, workspace_api.WS
    plant_api.STORE = PlantStore(db, bundle)
    workspace_api.WS = Workspace(db, bundle, plant_api.STORE)
    with TestClient(main.app, base_url="http://127.0.0.1") as session:
        yield session
    plant_api.STORE, workspace_api.WS = old


def kit_file(key, as_name=None):
    return ("files", (as_name or KIT[key], (FOLDER / KIT[key]).read_bytes(), "application/octet-stream"))


def test_equipment_catalog_recognized_by_heading_or_name():
    assert is_equipment_catalog("list.pdf", ["Перечень оборудования цеха №3"])
    assert is_equipment_catalog("Станочный парк.pdf", ["Табл. 1"])
    assert not is_equipment_catalog("Вал 7.pdf", ["Сталь 40Х ГОСТ 4543-71 Ra 1,6 HRC 28...32"])


def test_stock_columns_found_by_header(tmp_path):
    openpyxl = pytest.importorskip("openpyxl")
    wb = openpyxl.Workbook()
    ws = wb.active
    ws.title = "Остатки"
    ws.append(["Остатки инструмента по состоянию на 01.12.2026"])
    ws.append([])
    ws.append(["№", "Код", "Наименование", "Ед. изм.", "Остаток"])
    ws.append([1, "T-001", "Сверло спиральное Ø10 Р6М5", "шт", 14])
    ws.append([2, "T-002", "Метчик М12х1,25", "шт", 3])
    ws.append([None, None, "Итого", None, 17])
    wb.save(tmp_path / "склад.xlsx")
    date, rows = xlsx_stock(tmp_path / "склад.xlsx")
    assert date == "01.12.2026"
    assert [(r["name"], r["quantity"], r["column"]) for r in rows] == [
        ("Сверло спиральное Ø10 Р6М5", 14.0, "C"), ("Метчик М12х1,25", 3.0, "C")]
    assert bundle_of(tmp_path)["files"][0]["role"] == "Склад инструмента"


@needs_kit
def test_other_equipment_file_parsed_generically(tmp_path):
    other = tmp_path / "станочный парк цеха 5.pdf"
    other.write_bytes((FOLDER / KIT["equipment"]).read_bytes() + b"\n% other revision\n")
    rows = parse_equipment(other)
    cnc = [r for r in rows if r["cnc"]]
    assert len(rows) > 200 and cnc
    assert all("проверьте" in r["note"] for r in cnc), "автоматически разобранные строки ЧПУ помечены"
    assert all(r["source"]["file"] == other.name for r in rows)


@needs_kit
def test_project_built_from_uploaded_files_only(client):
    r = client.post("/api/ws/projects/upload", data={"name": "Заказ 17"}, files=[
        kit_file("shaft", "деталь-А.pdf"), kit_file("equipment", "парк.pdf"), kit_file("stock", "остатки.xlsx"),
        ("files", ("заметки.txt", b"hello", "text/plain")),
        ("files", ("не-pdf.pdf", b"PK\x03\x04", "application/pdf")),
    ])
    assert r.status_code == 200, r.text
    body = r.json()
    assert body["upload"]["saved"] == ["деталь-А.pdf", "парк.pdf", "остатки.xlsx"]
    assert {x["name"] for x in body["upload"]["refused"]} == {"заметки.txt", "не-pdf.pdf"}
    roles = {f["name"]: f["role"] for f in body["files"]}
    assert roles == {"деталь-А.pdf": "Чертёж", "парк.pdf": "Каталог оборудования", "остатки.xlsx": "Склад инструмента"}
    assert [p["title"] for p in body["parts"]] == ["деталь-А"]
    pid, part = body["project"]["id"], body["parts"][0]["id"]

    machines = client.get(f"/api/plant/machines?project={pid}").json()
    assert machines["total"] > 200 and machines["meta"]["source"] == "парк.pdf"
    stock = client.get(f"/api/plant/stock?project={pid}&q=метчик").json()
    assert stock["found"] > 0

    # правка склада проекта не трогает общий справочник комплекта
    item = stock["items"][0]
    client.post(f"/api/plant/stock/{item['key']}/adjust?project={pid}", json={"delta": 5})
    qty = lambda q: {s["key"]: s["quantity"] for s in client.get(f"/api/plant/stock?{q}").json()["items"]}[item["key"]]
    assert qty(f"project={pid}&q=метчик") == item["quantity"] + 5
    assert qty("q=метчик") == item["quantity"]

    ov = client.post(f"/api/ws/projects/{pid}/run").json()
    assert all(s["state"] != "new" for s in ov["parts"][0]["steps"])
    view = client.get(f"/api/ws/projects/{pid}/parts/{part}/steps/3").json()
    assert any(f.get("options") for f in view["fields"])

    pdf = client.get(f"/api/ws/projects/{pid}/files/{part}")
    assert pdf.status_code == 200 and pdf.headers["content-type"] == "application/pdf"


@needs_kit
def test_task_params_read_from_uploaded_task(client):
    r = client.post("/api/ws/projects/upload", data={"name": "С ТЗ"}, files=[kit_file("shaft"), kit_file("task")])
    assert r.status_code == 200, r.text
    params = r.json()["params"]
    assert params["production"] == "Мелкосерийное" and params["load_factor"] == 0.75
    assert params["task_file"] == KIT["task"]
    pid = r.json()["project"]["id"]
    task_id = next(f["id"] for f in r.json()["files"] if f["name"] == KIT["task"])
    client.delete(f"/api/ws/projects/{pid}/files/{task_id}")
    params = client.get(f"/api/ws/projects/{pid}").json()["params"]
    assert params["production"] is None and params["task_file"] is None


@needs_kit
def test_adding_and_removing_drawings_changes_parts(client):
    created = client.post("/api/ws/projects", json={"name": "Пусто", "source": "upload"}).json()
    pid = created["project"]["id"]
    ov = client.get(f"/api/ws/projects/{pid}").json()
    assert ov["parts"] == [] and ov["problems"][0]["field"] == "files"

    r = client.post(f"/api/ws/projects/{pid}/files", files=[kit_file("shaft"), kit_file("housing")])
    assert r.json()["saved"] == [KIT["shaft"], KIT["housing"]]
    parts = client.get(f"/api/ws/projects/{pid}").json()["parts"]
    assert sorted(p["type"] for p in parts) == ["housing", "shaft"]

    housing = next(p for p in parts if p["type"] == "housing")
    client.post(f"/api/ws/projects/{pid}/run")
    assert client.delete(f"/api/ws/projects/{pid}/files/{housing['id']}").status_code == 200
    assert [p["type"] for p in client.get(f"/api/ws/projects/{pid}").json()["parts"]] == ["shaft"]

    folder = workspace_api.ws().project_dir(pid)
    assert folder.is_dir()
    assert client.delete(f"/api/ws/projects/{pid}", headers={"X-Project-Delete-Key": created["delete_key"]}).status_code == 200
    assert not folder.exists()


@needs_kit
def test_kit_project_gets_its_own_copy(client):
    body = client.post("/api/ws/projects", json={"name": "Комплект"}).json()
    assert len(body["parts"]) == 4
    files = client.get(f"/api/ws/projects/{body['project']['id']}/files").json()
    assert files["own"] and {f["role"] for f in files["files"]} >= {"Чертёж", "Каталог оборудования", "Склад инструмента"}


def test_unknown_project_for_plant_is_404(client):
    assert client.get("/api/plant/machines?project=ffffffffffff").status_code == 404


def test_file_names_cannot_escape_project_folder(client):
    pid = client.post("/api/ws/projects", json={"name": "x", "source": "upload"}).json()["project"]["id"]
    r = client.post(f"/api/ws/projects/{pid}/files",
                    files=[("files", ("../../evil.pdf", b"%PDF-1.4\n%%EOF", "application/pdf"))])
    assert r.json()["saved"] == ["evil.pdf"]
    assert (workspace_api.ws().files_dir(pid) / "evil.pdf").is_file()



@pytest.mark.parametrize(("origin", "status"), [
    ("https://technoai.example.com", 200),
    ("http://127.0.0.1:3000", 200),
    ("http://technoai.example.com", 403),
    ("https://technoai.example.com:8443", 403),
    ("https://unrelated.example", 403),
    ("null", 403),
])
def test_project_upload_origin(client, monkeypatch, origin, status):
    monkeypatch.setattr(main, "ALLOWED_ORIGINS",
                        main.parse_allowed_origins(" https://technoai.example.com "))
    pdf = BytesIO()
    writer = PdfWriter()
    writer.add_blank_page(width=100, height=100)
    writer.write(pdf)
    response = client.post("/api/ws/projects/upload", headers={"Origin": origin},
                           files={"files": ("test.pdf", pdf.getvalue(), "application/pdf")})
    assert response.status_code == status, response.text
    if status == 200:
        assert response.json()["upload"]["saved"] == ["test.pdf"]
    else:
        assert response.text == "Local requests only"


def test_public_origin_denied_by_default(client, monkeypatch):
    monkeypatch.setattr(main, "ALLOWED_ORIGINS", main.parse_allowed_origins(""))
    response = client.post("/api/ws/projects/upload", headers={"Origin": "https://technoai.example.com"})
    assert response.status_code == 403


@pytest.mark.parametrize("value", ["*", "https://*.example.com", "https://example.com/",
                                   "https://user@example.com", "https://example.com:65536"])
def test_invalid_public_origin_config(value):
    with pytest.raises(ValueError, match=main.ORIGIN_ENV):
        main.parse_allowed_origins(value)


def test_unrecognized_drawing_material_does_not_break_autopass(client):
    pdf = BytesIO()
    writer = PdfWriter()
    writer.add_blank_page(width=100, height=100)
    writer.write(pdf)
    response = client.post("/api/ws/projects/upload", data={"name": "Учебная деталь без материала"},
                           files={"files": ("Вал QA.pdf", pdf.getvalue(), "application/pdf")})
    assert response.status_code == 200
    project = response.json()
    root = "/api/ws/projects/" + project["project"]["id"]
    part = project["parts"][0]["id"]
    r = client.post(f"{root}/parts/{part}/steps/1/compute")
    assert r.status_code == 200
    fs = {f["id"]: f for f in r.json()["fields"]}
    assert fs["material"]["value"] is None
    assert fs["blank_type"]["value"] is None
    assert fs["blank_type"]["reason"]
    r = client.post(root + "/run")
    assert r.status_code == 200
    body = r.json()
    assert len(body["parts"][0]["steps"]) == 8
    assert all(s["state"] != "new" for s in body["parts"][0]["steps"])
    assert body["stats"]["confirmed_ops"] == 0
