from io import BytesIO
import json

import pytest
from pypdf import PdfWriter

from backend import openai_agent, question_budget
from test_project_files import client


def test_free_question_has_explicit_consent_optional_context_and_no_writes(client, monkeypatch):
    stream = BytesIO()
    writer = PdfWriter()
    writer.add_blank_page(150, 100)
    writer.write(stream)
    created = client.post("/api/ws/projects/upload", data={"name": "QA"},
                          files={"files": ("private-drawing.pdf", stream.getvalue(), "application/pdf")}).json()
    base = f"/api/ws/projects/{created['project']['id']}/parts/{created['parts'][0]['id']}/steps/1"
    before = client.post(base + "/compute").json()
    calls = []
    def answer(question, context):
        calls.append((question, context))
        return "Тестовый ответ", "test-model"
    monkeypatch.setattr(question_budget, "budget", question_budget.QuestionBudget())
    monkeypatch.setattr(openai_agent, "explain", answer)
    for payload in [{"question":"Что вводить?"}, {"question":"  ", "allow_external":True},
                    {"question":"Что вводить?", "allow_external":"true"}, {"question":"x"*1201, "allow_external":True}]:
        assert client.post(base + "/ask-question", json=payload).status_code == 422
    assert not calls
    payload = {"question": "Что вводить?", "allow_external": True}
    response = client.post(base + "/ask-question", json=payload)
    assert response.status_code == 200 and response.json()["answer"] == "Тестовый ответ"
    assert set(calls[0][1]) == {"stage", "title"}
    response = client.post(base + "/ask-question", json={**payload, "include_fields":True})
    assert response.status_code == 200
    assert calls[-1][1]["fields"] and "private-drawing.pdf" not in json.dumps(calls[-1][1])
    assert client.get(base).json()["fields"] == before["fields"]
    assert client.get(base).json()["remarks"] == before["remarks"]


def test_budget_does_not_allow_parallel_spam_or_skip_rolling_limits():
    now = [1000]
    budget = question_budget.QuestionBudget(minute=1, day=2, simultaneous=1, clock=lambda: now[0])
    with budget.slot():
        now[0] += 60
        with pytest.raises(question_budget.QuestionBudgetExceeded), budget.slot():
            pass
    with budget.slot():
        pass
    now[0] += 60
    with pytest.raises(question_budget.QuestionBudgetExceeded), budget.slot():
        pass
    now[0] += 86400
    with budget.slot():
        pass


def test_question_rejects_undeclared_metadata_before_provider(client, monkeypatch):
    from test_time_draft_and_blockers import setup

    _, part = setup(client)

    def unexpected_call(*args):
        pytest.fail("A request outside the schema must not contact the provider")

    monkeypatch.setattr(openai_agent, "explain", unexpected_call)
    response = client.post(part + "/steps/7/ask-question", json={
        "question": "Что проверить на этом этапе?",
        "allow_external": True,
        "client_note": "SYNTHETIC_CLIENT_METADATA",
    })
    assert response.status_code == 422
    assert any(err["type"] == "extra_forbidden" for err in response.json()["detail"])


def test_question_attachment_uses_only_selected_part_and_stage(client, monkeypatch):
    from backend import workspace_api

    def fake_drawing(name, width):
        stream = BytesIO()
        writer = PdfWriter()
        writer.add_blank_page(width, 120)
        writer.write(stream)
        return ("files", (name, stream.getvalue(), "application/pdf"))

    response = client.post("/api/ws/projects/upload", data={"name": "Synthetic scope QA"}, files=[
        fake_drawing("Вал A QA.pdf", 155), fake_drawing("Вал B QA.pdf", 185),
    ])
    assert response.status_code == 200
    project = response.json()
    pid = project["project"]["id"]
    first, second = [part["id"] for part in project["parts"]]
    bases = [f"/api/ws/projects/{pid}/parts/{part}" for part in (first, second)]
    for base in bases:
        ops = {"operations": [{"id": "turn", "number": "005", "title": "Учебное точение", "kind": "turn"}]}
        assert client.put(base + "/operations", json=ops).status_code == 200
        assert client.post(base + "/steps/7/compute").status_code == 200
    markers = ("SYNTHETIC_SELECTED_PART", "SYNTHETIC_OTHER_PART")
    for base, marker in zip(bases, markers):
        changed = client.post(base + "/steps/7/value", json={"field": "turn:instruction", "value": marker})
        assert changed.status_code == 200
        assert any(f.get("value") == marker for f in changed.json()["fields"])
    assert client.post(bases[0] + "/steps/8/compute").status_code == 200
    other_stage = client.post(bases[0] + "/steps/8/value", json={
        "field": "turn:norm_source", "value": "SYNTHETIC_OTHER_STAGE",
    })
    assert other_stage.status_code == 200
    assert any(f.get("value") == "SYNTHETIC_OTHER_STAGE" for f in other_stage.json()["fields"])

    calls = []

    def answer(question, context):
        calls.append(context)
        return "Учебное пояснение к текущему этапу.", "synthetic-model"

    monkeypatch.setattr(openai_agent, "explain", answer)
    monkeypatch.setattr(question_budget, "budget", question_budget.QuestionBudget())
    before = [workspace_api.ws().state(pid, part) for part in (first, second)]
    result = client.post(bases[0] + "/steps/7/ask-question", json={
        "question": "Какие данные сверить?", "allow_external": True, "include_fields": True,
    })
    assert result.status_code == 200
    assert len(calls) == 1 and calls[0]["stage"] == 7
    assert calls[0]["fields"] and len(calls[0]["fields"]) <= 24
    assert all(set(field) == {"label", "value", "unit", "status"} for field in calls[0]["fields"])
    payload = json.dumps(calls[0], ensure_ascii=False)
    assert markers[0] in payload and markers[1] not in payload
    assert "SYNTHETIC_OTHER_STAGE" not in payload
    assert ".pdf" not in payload
    assert [workspace_api.ws().state(pid, part) for part in (first, second)] == before


def test_question_sdk_has_no_tools_history_or_provider_storage(monkeypatch):
    from types import SimpleNamespace

    monkeypatch.setattr(openai_agent, "settings", lambda: {"key": "synthetic", "model": "qa-model"})
    requests = []

    def create(**kwargs):
        requests.append(kwargs)
        msg = SimpleNamespace(content="Учебный ответ.", refusal=None)
        return SimpleNamespace(model="qa-model", choices=[SimpleNamespace(message=msg, finish_reason="stop")])

    provider = SimpleNamespace(chat=SimpleNamespace(completions=SimpleNamespace(create=create)))
    ctx = {"stage": 2, "title": "Предварительный маршрут"}
    assert openai_agent.explain("Что проверить сначала?", ctx, _client=provider) == ("Учебный ответ.", "qa-model")
    assert openai_agent.explain("Что проверить дальше?", ctx, _client=provider) == ("Учебный ответ.", "qa-model")
    assert len(requests) == 2
    for request, question in zip(requests, ("Что проверить сначала?", "Что проверить дальше?")):
        assert set(request) == {"model", "store", "max_completion_tokens", "messages"}
        assert request["store"] is False
        assert [msg["role"] for msg in request["messages"]] == ["system", "user"]
        assert json.loads(request["messages"][1]["content"]) == {"question": question, "stage_context": ctx}
