"""ChatGPT-агент шага: настоящий API не вызывается, клиент OpenAI подменён."""
import json
from types import SimpleNamespace

import pytest
from fastapi.testclient import TestClient

from backend import main, openai_agent, plant_api, workspace_api
from backend.plant_store import PlantStore
from backend.sources import bundle
from backend.workspace import Workspace

needs_kit = pytest.mark.skipif(len(bundle()["drawings"]) < 4, reason="Нужен комплект задания")


class FakeOpenAI:
    """Повторяет форму ответа chat.completions.create из официального SDK."""

    def __init__(self, answer):
        self.answer, self.calls = answer, []
        self.chat = SimpleNamespace(completions=SimpleNamespace(create=self.create))

    def create(self, **kw):
        self.calls.append(kw)
        content = self.answer(kw) if callable(self.answer) else self.answer
        msg = SimpleNamespace(content=json.dumps(content, ensure_ascii=False), refusal=None)
        return SimpleNamespace(model=kw["model"], choices=[SimpleNamespace(message=msg, finish_reason="stop")])


@pytest.fixture
def env(monkeypatch, tmp_path):
    for k in ("OPENAI_API_KEY", "OPENAI_MODEL", "OPENAI_BASE_URL"):
        monkeypatch.delenv(k, raising=False)
    monkeypatch.setattr(openai_agent, "ROOT", tmp_path)
    monkeypatch.setattr(openai_agent.load_env, "__defaults__", (tmp_path / ".env",))
    return tmp_path


@pytest.fixture
def client(tmp_path):
    db = tmp_path / "ws.sqlite3"
    old = plant_api.STORE, workspace_api.WS
    plant_api.STORE = PlantStore(db, bundle)
    workspace_api.WS = Workspace(db, bundle, plant_api.STORE)
    with TestClient(main.app, base_url="http://127.0.0.1") as session:
        yield session
    plant_api.STORE, workspace_api.WS = old


def test_env_file_is_read_without_overriding_real_variables(env, monkeypatch):
    (env / ".env").write_text('# ключ\nOPENAI_API_KEY="sk-test"\nexport OPENAI_MODEL=gpt-5\n', encoding="utf-8")
    assert openai_agent.status() == {"provider": "openai", "configured": True, "model": "gpt-5"}
    monkeypatch.setenv("OPENAI_MODEL", "gpt-5-mini")
    assert openai_agent.settings()["model"] == "gpt-5-mini"


def test_no_key_means_agent_is_off(env):
    assert openai_agent.status()["configured"] is False
    with pytest.raises(openai_agent.AgentUnavailable):
        openai_agent.ask({"task": "", "rules": [], "data": {"step": 3, "fields": []}})


def test_schema_limits_keys_to_candidates():
    packet = {"data": {"step": 3, "fields": [
        {"operation": "turn", "candidates": [{"key": "a"}, {"key": "b"}]},
        {"operation": "mill", "candidates": [{"key": "c"}]}]}}
    s = openai_agent.reply_schema(packet)
    item = s["properties"]["recommendations"]["items"]
    assert item["properties"]["key"]["enum"] == ["a", "b", "c"]
    assert item["properties"]["operation"]["enum"] == ["mill", "turn"]
    assert s["additionalProperties"] is False and item["additionalProperties"] is False
    remarks = openai_agent.reply_schema({"data": {"step": 6, "fields": []}})
    assert remarks["required"] == ["remarks"]
    remarks = openai_agent.reply_schema({"data": {"step": 1, "fields": [{"id": "blank_d"}, {"id": "blank_l"}]}})
    assert remarks["properties"]["remarks"]["items"]["properties"]["field"]["enum"] == ["", "blank_d", "blank_l"]


def test_api_errors_become_readable_text():
    err = type("AuthenticationError", (Exception,), {"status_code": 401})()
    assert "401" in openai_agent.describe(err)
    err = type("RateLimitError", (Exception,), {"status_code": 429})()
    assert "429" in openai_agent.describe(err)


@needs_kit
def test_one_click_agent_applies_only_candidates(client, env, monkeypatch):
    monkeypatch.setenv("OPENAI_API_KEY", "sk-test")
    pid = client.post("/api/ws/projects", json={"name": "Т"}).json()["project"]["id"]
    part = client.post(f"/api/ws/projects/{pid}/run").json()["parts"][0]["id"]
    u = f"/api/ws/projects/{pid}/parts/{part}/steps"

    def answer(kw):
        data = json.loads(kw["messages"][1]["content"])["data"]
        f = next(x for x in data["fields"] if x.get("candidates") and len(x["candidates"]) > 1)
        return {"recommendations": [
            {"operation": f["operation"], "key": f["candidates"][1]["key"], "reason": "Точнее по классу"},
            {"operation": f["operation"], "key": "станок-которого-нет", "reason": "выдумка"}]}

    fake = FakeOpenAI(answer)
    monkeypatch.setattr(openai_agent, "client", lambda s: fake)
    r = client.post(f"{u}/3/agent-ask")
    assert r.status_code == 200, r.text
    body = r.json()
    assert body["model"] == "gpt-4.1-mini"
    assert len(body["result"]["applied"]) == 1 and len(body["result"]["rejected"]) == 1
    call = fake.calls[0]
    assert call["response_format"]["json_schema"]["strict"] is True
    field = next(f for f in body["view"]["fields"] if f["id"] == body["result"]["applied"][0])
    assert field["proposal"] == {"by": "agent", "key": field["proposal"]["key"], "why": "Точнее по классу"}

    fake6 = FakeOpenAI({"remarks": [{"field": "turn:v", "text": "Скорость не задана: нужна таблица режимов"}]})
    monkeypatch.setattr(openai_agent, "client", lambda s: fake6)
    r = client.post(f"{u}/6/agent-ask").json()
    assert r["view"]["remarks"][0]["text"].startswith("Скорость не задана")

    fake1 = FakeOpenAI({"remarks": [
        {"field": "blank_d", "text": "Укажите диаметр заготовки."},
        {"field": "other-part:diameter", "text": "Проверьте исходные данные."},
        {"field": "", "text": "Общий комментарий."},
    ]})
    monkeypatch.setattr(openai_agent, "client", lambda s: fake1)
    first = client.post(f"{u}/1/agent-ask")
    assert first.status_code == 200
    view = first.json()["view"]
    assert [r["field"] for r in view["remarks"]] == ["blank_d", "", ""]
    assert first.json()["result"]["applied"] == ["blank_d"]
    assert any(f["id"] == "blank_d" for f in view["fields"])


@needs_kit
def test_agent_status_and_missing_key(client, env):
    assert client.get("/api/ws/agent").json()["configured"] is False
    pid = client.post("/api/ws/projects", json={"name": "Т"}).json()["project"]["id"]
    part = client.post(f"/api/ws/projects/{pid}/run").json()["parts"][0]["id"]
    r = client.post(f"/api/ws/projects/{pid}/parts/{part}/steps/3/agent-ask")
    assert r.status_code == 503 and "OPENAI_API_KEY" in r.json()["detail"]
