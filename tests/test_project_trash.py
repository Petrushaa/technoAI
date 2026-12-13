from io import BytesIO

from pypdf import PdfWriter

from test_project_files import client


def test_demo_trash_is_reversible_and_never_grants_permanent_deletion(client):
    stream = BytesIO()
    writer = PdfWriter()
    writer.add_blank_page(150, 100)
    writer.write(stream)
    created = client.post("/api/ws/projects/upload", data={"name": "QA archive"},
                          files={"files": ("test.pdf", stream.getvalue(), "application/pdf")}).json()
    pid = created["project"]["id"]
    root = f"/api/ws/projects/{pid}"
    part = created["parts"][0]["id"]
    step = f"{root}/parts/{part}/steps/1"
    assert client.post(step + "/compute").status_code == 200
    files, fields = client.get(root + "/files").json(), client.get(step).json()["fields"]
    assert client.post(root + "/archive", json={}).status_code == 422
    assert client.post(root + "/archive", json={"confirmed": True}).status_code == 200
    assert all(p["id"] != pid for p in client.get("/api/ws/projects").json())
    assert any(p["id"] == pid for p in client.get("/api/ws/project-trash").json())
    assert client.delete(root).status_code == 403
    assert client.post(root + "/restore", json={"confirmed": True}).status_code == 200
    assert any(p["id"] == pid for p in client.get("/api/ws/projects").json())
    assert all(p["id"] != pid for p in client.get("/api/ws/project-trash").json())
    assert client.get(root + "/files").json() == files
    assert client.get(step).json()["fields"] == fields
