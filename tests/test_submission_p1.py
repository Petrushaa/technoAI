"""P1: upload the bundled drawing, ask on stage 2, save, reopen, export."""
from io import BytesIO
from pathlib import Path
import os

from openpyxl import load_workbook
import pytest

from backend import openai_agent, question_budget
from test_project_files import client

PDF = Path(__file__).resolve().parents[1] / "demo" / "TechnoAI-demo-shaft.pdf"
QUESTION = "Что проверить перед черновым точением наружной поверхности вала? Назови два пункта без числовых норм."
TITLE = "Черновое точение вала"


@pytest.fixture
def project_p1(client):
    assert client.get("/api/ws/projects").json() == []
    r = client.post("/api/ws/projects/upload", data={"name": "Учебный вал"},
                    files={"files": (PDF.name, PDF.read_bytes(), "application/pdf")})
    assert r.status_code == 200
    created = r.json()
    assert len(created["parts"]) == 1
    part = created["parts"][0]
    project = f"/api/ws/projects/{created['project']['id']}"
    url = f"{project}/parts/{part['id']}"
    computed = client.post(project + "/run")
    assert computed.status_code == 200
    assert len(computed.json()["parts"][0]["steps"]) == 8
    return project, url, part["title"]


def _ask(client, part, **extra):
    return client.post(part + "/steps/2/ask-question",
                       json={"question": QUESTION, "allow_external": True, **extra})


def _save_and_export(client, setup):
    project, part, part_title = setup
    operations = client.get(part + "/steps/2").json()["operations"]
    previous = {o["id"] for o in operations}
    data = {"id": "p1_manual_turn", "number": str(5 * (len(operations) + 1)).zfill(3), "title": TITLE}
    route = {"operations": [*operations, data]}
    assert client.put(part + "/operations", json=route).status_code == 422
    data["kind"] = "turn"
    assert client.put(part + "/operations", json=route).status_code == 200
    saved = client.get(part + "/steps/2").json()["operations"]
    assert {o["id"] for o in saved} == previous | {data["id"]}
    assert [(o["title"], o["kind"]) for o in saved if o["id"] == data["id"]] == [(TITLE, "turn")]
    file = client.get(project + "/export/summary.xlsx")
    assert file.status_code == 200
    wb = load_workbook(BytesIO(file.content), read_only=True, data_only=True)
    try:
        table = list(wb["Тшт и Тпз"].values)
        assert "ЧЕРНОВИК" in table[1][1]
        rows = [r for r in table if len(r) > 2 and r[2] == TITLE]
        assert len(rows) == 1 and rows[0][0] == part_title
        assert all(rows[0][i] in (None, "") for i in (7, 8, 9))
        assert any(r[0] == part_title and r[4] == "Требует сверки"
                   for r in wb["Покрытие деталей"].values)
    finally:
        wb.close()


def test_p1_pdf_chat_manual_route_xlsx(client, project_p1, monkeypatch):
    _, part, _ = project_p1
    calls = []

    def answer(question, context):
        calls.append((question, context))
        return "Сверьте наружную поверхность и припуск по чертежу.", "p1-fixture"

    monkeypatch.setattr(question_budget, "budget", question_budget.QuestionBudget())
    monkeypatch.setattr(openai_agent, "explain", answer)
    before = client.get(part + "/steps/2").json()
    denied = client.post(part + "/steps/2/ask-question", json={"question": QUESTION})
    assert denied.status_code == 422 and calls == []
    reply = _ask(client, part)
    assert reply.status_code == 200 and reply.json()["model"] == "p1-fixture"
    assert calls == [(QUESTION, {"stage": 2, "title": before["step"]["title"]})]
    assert client.get(part + "/steps/2").json()["operations"] == before["operations"]
    _save_and_export(client, project_p1)


def test_p1_still_exports_when_model_unavailable(client, project_p1, monkeypatch):
    _, part, _ = project_p1

    def unavailable(*_):
        raise openai_agent.AgentUnavailable("Тест: ИИ недоступен.")

    monkeypatch.setattr(question_budget, "budget", question_budget.QuestionBudget())
    monkeypatch.setattr(openai_agent, "explain", unavailable)
    response = _ask(client, part)
    assert response.status_code == 503
    assert response.json()["detail"] == "Тест: ИИ недоступен."
    _save_and_export(client, project_p1)


def test_p1_empty_provider_url_uses_default(monkeypatch):
    monkeypatch.setenv("OPENAI_BASE_URL", "")
    with openai_agent.client({"key": "synthetic", "base_url": None, "timeout": 1, "proxy": None}) as sdk:
        assert sdk.base_url.host == "api.openai.com"


@pytest.mark.skipif(os.getenv("TECHNOAI_TEST_LIVE_P1") != "1", reason="Live provider test is opt-in")
def test_p1_live_provider(client, project_p1):
    _, part, _ = project_p1
    before = client.get(part + "/steps/2").json()["operations"]
    response = _ask(client, part)
    assert response.status_code == 200, f"Live assistant HTTP {response.status_code}"
    output = response.json()
    assert output["model"] != "Справка TechnoAI"
    assert "точен" in output["answer"].lower() or "поверхност" in output["answer"].lower()
    assert client.get(part + "/steps/2").json()["operations"] == before
    _save_and_export(client, project_p1)
    print("LIVE_P1_OK: real model reply; route saved; draft XLSX checked")

