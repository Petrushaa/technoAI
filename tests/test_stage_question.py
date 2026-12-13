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
