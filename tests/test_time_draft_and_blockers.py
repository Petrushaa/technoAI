from io import BytesIO

from pypdf import PdfWriter

from backend import openai_agent
from test_project_files import client


def setup(client):
    stream = BytesIO()
    writer = PdfWriter()
    writer.add_blank_page(150, 100)
    writer.write(stream)
    r = client.post("/api/ws/projects/upload", data={"name": "Time draft QA"},
                    files={"files": ("Вал QA.pdf", stream.getvalue(), "application/pdf")})
    assert r.status_code == 200, r.text
    p = r.json()
    project = f"/api/ws/projects/{p['project']['id']}"
    part = f"{project}/parts/{p['parts'][0]['id']}"
    ops = [{"id": op, "number": f"{i*5:03d}", "title": op}
           for i, op in enumerate(("blank", "turn", "finish", "control"), 1)]
    update = client.put(f"{part}/operations", json={"operations": ops})
    assert update.status_code == 200, update.text
    for stage in range(3, 9):
        response = client.post(f"{part}/steps/{stage}/compute")
        assert response.status_code == 200, response.text
    return project, part


def put_value(client, base, n, field, value):
    res = client.post(f"{base}/steps/{n}/value", json={"field": field, "value": value})
    assert res.status_code == 200, res.text
    return {f["id"]: f for f in res.json()["fields"]}


def read_fields(client, base, n):
    return {f["id"]: f for f in client.get(f"{base}/steps/{n}").json()["fields"]}


def draft(client, base):
    res = client.post(f"{base}/steps/8/ai-draft", json={"allow_external": False})
    assert res.status_code == 200, res.text
    return res.json()["result"]


def test_time_draft_needs_same_operation_evidence_and_does_not_replace_manual_values(client, monkeypatch):
    _, base = setup(client)
    def fail(_):
        raise AssertionError("Source extraction must not call the external model")
    monkeypatch.setattr(openai_agent, "ask", fail)
    first = draft(client, base)
    assert not first["applied"]
    assert any(r["field"] == "blank:to" and r["source_field"] == "blank:norm_source" for r in first["remaining"])
    put_value(client, base, 8, "blank:norm_source", "Карта 005, строка 1. То: 1,2 мин; Тв: 0,4 мин; а: 5%; Тпз: 9 мин; Тпз: 5 мин.")
    put_value(client, base, 8, "blank:tv", .45)
    result = draft(client, base)
    assert set(result["applied"]) == {"blank:to", "blank:a"}
    assert result["from_sources"] and not result["rejected"]
    view = read_fields(client, base, 8)
    assert view["blank:to"]["value"] == 1.2 and view["blank:to"]["formula"] is None
    assert view["blank:to"]["ai_draft"]["basis"] == "То: 1,2 мин"
    assert view["blank:tsht"]["provisional"]
    assert view["blank:tv"]["value"] == .45
    assert view["control:to"]["value"] is None
    invalidated = put_value(client, base, 8, "blank:norm_source", "Карта 005, новая строка. То: 2 мин.")
    assert invalidated["blank:to"]["value"] is None and invalidated["blank:a"]["value"] is None
    assert invalidated["blank:tv"]["value"] == .45


def test_calculated_rpm_not_confirmed_and_route_points_to_blockers(client):
    _, base = setup(client)
    for k, v in {"d":40, "l":60, "i":1, "s":.1, "v":50}.items():
        put_value(client, base, 6, f"turn:{k}", v)
    result = client.post(f"{base}/steps/6/confirm", json={}).json()
    f = next(f for f in result["fields"] if f["id"] == "turn:n")
    assert f["n_calc"] == 398 and f["n_actual"] is None and f["provisional"]
    assert f["status"] != "confirmed"
    route = read_fields(client, base, 7)["turn:line"]
    assert {"step":6, "field":"turn:n", "text":"Укажите и сверьте фактические обороты"} in route["blocker_targets"]
    control = read_fields(client, base, 7)["control:line"]
    assert not any(b["step"] == 3 for b in control["blocker_targets"])
    put_value(client, base, 6, "turn:n", 398)
    view = client.post(f"{base}/steps/6/confirm", json={}).json()
    actual = next(f for f in view["fields"] if f["id"] == "turn:n")
    assert actual["status"] == "confirmed" and actual["n_actual"] == 398


def test_explicit_norm_reader_rejects_bad_units_and_conflicts():
    from backend.ai_draft import norm_candidate
    assert norm_candidate("blank:to", "Учебный замер. То: 1,2 мин.")["value"] == 1.2
    assert norm_candidate("blank:to", "То: 1.2 мин; То: 1,2 мин.")["value"] == 1.2
    assert norm_candidate("turn:a", "а: 5%")["value"] == 5
    for text in ["То: 1,2 с", "То: 1,2 мин ± 0,1 мин", "То: 1,2 мин или 3 мин",
                 "То: 1,2 мин; То: 2,1 мин", "То: 1,2 мин; То: 72 с",
                 "Тв: 1,2 мин", "То: 1,2 мин/дет."]:
        assert norm_candidate("blank:to", text) is None, text
