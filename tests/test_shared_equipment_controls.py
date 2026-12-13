from io import BytesIO

import pytest
from pypdf import PdfWriter

from backend import plant_api, workspace_api
from backend.plant_store import PlantStore
from backend.workspace import Workspace
from backend.sources import FOLDER
from test_project_files import client, kit_file


def pdf():
    writer = PdfWriter()
    writer.add_blank_page(150, 100)
    output = BytesIO()
    writer.write(output)
    return output.getvalue()


def project(client, name, files=None):
    files = files or [("files", ("Sample.pdf", pdf(), "application/pdf"))]
    body = client.post("/api/ws/projects/upload", data={"name": name}, files=files).json()
    return body["project"]["id"], body


def test_delete_project_removes_only_selected_record(client):
    one, p1 = project(client, "Disposable one")
    two, _ = project(client, "Keep two")
    root = "/api/ws/projects/"
    f = p1["files"][0]["id"]
    assert client.get(root + one + "/files/" + f).content == pdf()
    assert client.delete(root + one).status_code == 403
    assert "delete_key" not in client.get(root + one).json()
    assert client.delete(root + one, headers={"X-Project-Delete-Key": p1["delete_key"]}).status_code == 200
    assert client.get(root + one).status_code == 404
    assert client.get(root + two).status_code == 200
    assert {p["id"] for p in client.get(root).json()} == {two}


@pytest.fixture
def empty_plant(client, tmp_path, monkeypatch):
    original = FOLDER / "Оборудование предприятия.pdf"
    def empty_bundle():
        return {"files": [], "drawings": []}
    store = PlantStore(tmp_path / "shared.sqlite3", empty_bundle, equipment_file=tmp_path / "shared-plant" / original.name)
    monkeypatch.setattr(plant_api, "STORE", store)
    monkeypatch.setattr(workspace_api, "WS", Workspace(store.path, empty_bundle, store))
    return original


def test_only_approved_catalog_shared_across_projects(client, empty_plant):
    original = empty_plant
    if not original.is_file():
        pytest.skip("Case catalog is not available")
    a, _ = project(client, "Already empty project")
    b, _ = project(client, "Already customized project")
    catalogue = "/api/plant/machines"
    assert client.get(catalogue + "?project=" + a).json()["total"] == 0
    assert client.get(catalogue + "?project=" + b).json()["total"] == 0
    client.post(catalogue + "?project=" + b, json={"name":"Keep own machine","quantity":1})
    source, data = project(client, "Catalog owner", [kit_file("equipment")])
    file_id = next(f["id"] for f in data["files"] if f["role"] == "Каталог оборудования")
    route = f"/api/ws/projects/{source}/files/{file_id}/share-equipment"
    response = client.post(route)
    assert response.status_code == 200, response.text
    total = response.json()["total"]
    assert total > 200
    assert client.post(route).json()["total"] == total
    c, _ = project(client, "Future project")
    for p in (a, c):
        result = client.get(catalogue + f"?project={p}&limit=2").json()
        assert result["total"] == total
        assert result["items"][0]["source"]["shared_catalog"]
    assert client.get(catalogue + "?project=" + b).json()["total"] == total + 1
    assert client.get(catalogue + "?project=" + b + "&q=Keep own machine").json()["found"] == 1
    assert client.delete(f"/api/ws/projects/{source}", headers={"X-Project-Delete-Key": data["delete_key"]}).status_code == 200
    assert client.get("/api/plant/shared-equipment.pdf").content == original.read_bytes()

    altered, doc = project(client, "Unapproved catalog", [
        ("files", ("Оборудование предприятия.pdf", original.read_bytes() + b"\n% altered", "application/pdf"))
    ])
    altered_file = doc["files"][0]["id"]
    assert client.post(f"/api/ws/projects/{altered}/files/{altered_file}/share-equipment").status_code == 422
    assert client.get("/api/plant/shared-equipment.pdf").content == original.read_bytes()


def test_stage_three_detects_catalog_changes_and_ranks_horizontal_lathe(client, empty_plant):
    if not (FOLDER / "Вал 2 Чертеж.pdf").is_file():
        pytest.skip("Case drawing is not available")
    pid, body = project(client, "Shaft", [kit_file("shaft")])
    part = body["parts"][0]["id"]
    root = f"/api/ws/projects/{pid}/parts/{part}/steps"
    assert client.post(root + "/3/compute").status_code == 200
    for model, name in (("AA-1", "Токарно-карусельный"), ("ZZ-1", "Токарный горизонтальный")):
        result = client.post("/api/plant/machines?project=" + pid, json={
            "name": name, "model": model, "kind":"turning","quantity":1,
            "max_diameter_mm":200,"max_length_mm":800})
        assert result.status_code == 200
    old = client.get(root + "/3").json()
    assert old["equipment_stale"] and old["equipment_count"] == 2
    new = client.post(root + "/3/compute").json()
    assert not new["equipment_stale"]
    f = next(f for f in new["fields"] if f["id"] == "turn:choice")
    assert f["status"] == "auto" and f["options"][0]["model"] == "ZZ-1"
    assert f["value"] == f["options"][0]["key"]
