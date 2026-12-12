import json
from time import monotonic, time

import httpx
import pytest
from fastapi.testclient import TestClient

from backend import assistant, main, model_provider
from backend.genai_demo import run_demo, synthetic_project
from backend.model_provider import ModelError, Reply
from backend.production import PRESET_ID, PRESETS
from test_development import TURN, operation, path, run


class ScriptedModel:
    name = "test"
    model = "stub"
    scope = "local"

    def __init__(self, respond):
        self.respond = respond

    def complete(self, messages, tools, deadline):
        return self.respond(messages)

    def tool_result(self, name, content):
        return {"role": "tool", "name": name, "content": content}


def calls(*items):
    return Reply({"role": "assistant", "content": ""}, [
        {"name": name, "arguments": args} for name, args in items
    ])


@pytest.fixture
def client(tmp_path, monkeypatch):
    monkeypatch.setattr(main, "DB", tmp_path / "reviews.sqlite3")
    monkeypatch.setenv("TECHNOAI_GENAI_PROVIDER", "off")
    with TestClient(main.app, base_url="http://127.0.0.1") as session:
        yield session


def test_model_calls_and_grounded_synthetic_result(monkeypatch):
    def respond(messages):
        results = {m["name"]: json.loads(m["content"]) for m in messages if m["role"] == "tool"}
        if not results:
            return calls(("equipment", {"operation": "turn"}), ("time_norm", {"operation": "turn"}),
                         ("cutting", {"operation": "turn"}), ("constraints", {}))
        first = results["equipment"]["candidates"][0]
        assert results["time_norm"]["result"]["t_setup_min"] == 8
        assert results["cutting"]["rpm_theoretical"] > 300
        question = next(q for q in results["constraints"]["questions"] if q["id"] == "blank")
        return calls(("submit_review", {"choices": [{"kind": "equipment", "operation": "turn",
                      "candidate": first["key"]}], "questions": [question["id"]]}))

    monkeypatch.setattr(assistant, "provider_for", lambda _: ScriptedModel(respond))
    project = assistant.run_assistance(synthetic_project(), True, data_scope="synthetic")
    audit = project["genai"]
    assert audit["status"] == "completed" and audit["requests"] == 2 and audit["decisions"] == 1
    assert project["questions"][0]["id"] == "blank"
    assert project["questions"][0]["priority_origin"] == "genai"
    decision = project["recommendations"][-1]
    assert decision["origin"] == "genai_selection"
    assert "1А999" in decision["decision"] and decision["sources"][0]["page"] == 1
    assert decision["basis"] and decision["limits"] and decision["status"] == "требует проверки"
    assert operation(project)["selected_machine"] is None


@pytest.mark.parametrize(("reply", "failure"), [
    (calls(("shell", {"cmd": "forbidden"})), "tool_not_allowed"),
    (calls(("cutting", {"operation": "turn", "diameter_mm": 1})), "invalid_response"),
    (Reply({"content": '{"choices":"bogus"}'}, []), "invalid_response"),
    (calls(("submit_review", {"choices": [], "questions": ["unfounded"]})), "unsupported_question"),
])
def test_bad_calls_and_output_fall_back(monkeypatch, reply, failure):
    monkeypatch.setattr(assistant, "provider_for", lambda _: ScriptedModel(lambda _: reply))
    project = assistant.run_assistance(synthetic_project(), True, data_scope="synthetic")
    assert project["genai"]["fallback_reason"] == failure
    assert project["summary"]["operations"] > 0
    assert all(r["origin"] != "genai_selection" for r in project["recommendations"])


def test_invented_equipment_after_search_is_rejected(monkeypatch):
    def respond(messages):
        if len(messages) == 2:
            return calls(("equipment", {"operation": "turn"}))
        return calls(("submit_review", {"choices": [
            {"kind": "equipment", "operation": "turn", "candidate": "invented"}], "questions": []}))
    monkeypatch.setattr(assistant, "provider_for", lambda _: ScriptedModel(respond))
    result = assistant.run_assistance(synthetic_project(), True, data_scope="synthetic")
    assert result["genai"]["fallback_reason"] == "unsupported_recommendation"
    assert not any(r["origin"] == "genai_selection" for r in result["recommendations"])


def test_missing_inputs_and_unavailable_model(client, monkeypatch):
    def respond(messages):
        if len(messages) == 2:
            return calls(("cutting", {"operation": "turn"}), ("time_norm", {"operation": "turn"}))
        assert all(json.loads(m["content"])["status"] == "нужны данные"
                   for m in messages if m["role"] == "tool")
        raise ModelError("provider_unavailable")
    monkeypatch.setattr(assistant, "provider_for", lambda _: ScriptedModel(respond))
    result = run(client, assist=True)
    assert result["variant"]["variant"] == "00" and result["variant"]["figure"] == "1"
    assert result["summary"]["operations"] == 8
    assert operation(result)["unit_min"] is None
    assert [c["status"] for c in result["genai"]["calls"]] == ["needs_data", "needs_data"]
    assert result["genai"]["fallback_reason"] == "provider_unavailable"
    assert not main.DB.exists()


def test_gigachat_cannot_receive_project_or_upload(client, monkeypatch):
    monkeypatch.setenv("TECHNOAI_GENAI_PROVIDER", "gigachat")
    monkeypatch.setenv("TECHNOAI_GENAI_MODEL", "test")
    monkeypatch.delenv("TECHNOAI_GIGACHAT_KEY", raising=False)
    def forbidden(*args, **kwargs):
        pytest.fail("No network call expected")
    monkeypatch.setattr(model_provider, "post_json", forbidden)
    assert run_demo()["fallback_reason"] == "missing_api_key"
    assert run(client, assist=True)["genai"]["fallback_reason"] == "external_project_blocked"
    monkeypatch.setenv("TECHNOAI_GIGACHAT_KEY", "dGVzdA==")
    response = client.get(path()).json()
    doc, _ = main.get_project(response["id"])
    pdf = next(p for p in main.resolve_files() if p.name == doc["name"])
    result = client.post("/api/drawings/upload", data={"development": '{"assist":true}'},
                         files={"file": (pdf.name, pdf.read_bytes())}).json()
    assert result["genai"]["requests"] == 0
    assert result["genai"]["fallback_reason"] == "external_project_blocked"


def test_gigachat_synthetic_wire_shape(monkeypatch):
    monkeypatch.setenv("TECHNOAI_GENAI_PROVIDER", "gigachat")
    monkeypatch.setenv("TECHNOAI_GENAI_MODEL", "test-model")
    monkeypatch.setenv("TECHNOAI_GIGACHAT_KEY", "dGVzdA==")
    requests = []
    def fake_post(url, deadline, **kwargs):
        requests.append(url)
        if url == model_provider.OAUTH_URL:
            assert kwargs["headers"]["Authorization"].startswith("Basic ")
            assert kwargs["headers"]["RqUID"]
            return {"access_token": "test-token", "expires_at": int((time() + 1800) * 1000)}
        assert url == model_provider.GIGA_URL
        assert kwargs["headers"]["Authorization"] == "Bearer test-token"
        body = kwargs["json"]
        assert body["function_call"] == "auto" and body["functions"]
        assert "Гидропривод" not in json.dumps(body, ensure_ascii=False)
        if len(body["messages"]) == 2:
            message = {"role": "assistant", "content": "", "functions_state_id": "test-id",
                       "function_call": {"name": "drawing_facts", "arguments": {}}}
        else:
            assert body["messages"][-2]["functions_state_id"] == "test-id"
            feedback = body["messages"][-1]
            assert feedback["role"] == "function" and feedback["name"] == "drawing_facts"
            assert json.loads(feedback["content"])["drawing"]["id"] == "demo"
            message = {"role": "assistant", "content": '{"choices":[],"questions":[]}'}
        return {"choices": [{"message": message}]}
    monkeypatch.setattr(model_provider, "post_json", fake_post)
    assert run_demo()["status"] == "completed"
    assert requests == [model_provider.OAUTH_URL, model_provider.GIGA_URL, model_provider.GIGA_URL]


def test_bounded_calls_and_local_configuration(monkeypatch):
    monkeypatch.setenv("TECHNOAI_GENAI_PROVIDER", "ollama")
    monkeypatch.setenv("TECHNOAI_GENAI_MODEL", "model:local")
    monkeypatch.delenv("TECHNOAI_OLLAMA_OFFLINE", raising=False)
    with pytest.raises(ModelError, match="local_offline_required"):
        model_provider.provider_for("project")
    monkeypatch.setenv("TECHNOAI_OLLAMA_OFFLINE", "1")
    monkeypatch.setenv("TECHNOAI_OLLAMA_PORT", "11434")
    assert model_provider.provider_for("project").url == "http://127.0.0.1:11434/api/chat"
    monkeypatch.setattr(assistant, "MAX_ROUNDS", 2)
    monkeypatch.setattr(assistant, "provider_for", lambda _: ScriptedModel(lambda _: calls(("route", {}))))
    result = assistant.run_assistance(synthetic_project(), True, data_scope="synthetic")
    assert result["genai"]["requests"] == 2 and result["genai"]["fallback_reason"] == "request_limit"
    limit = model_provider.RequestLimit(1, 60)
    limit.take()
    with pytest.raises(ModelError, match="rate_limit"):
        limit.take()


def test_ollama_transport_no_redirects_and_tool_response(monkeypatch):
    monkeypatch.setenv("TECHNOAI_GENAI_PROVIDER", "ollama")
    monkeypatch.setenv("TECHNOAI_GENAI_MODEL", "test:local")
    monkeypatch.setenv("TECHNOAI_OLLAMA_OFFLINE", "1")
    monkeypatch.setenv("TECHNOAI_OLLAMA_PORT", "11434")
    requests = []
    def handle(request):
        requests.append(request.url)
        assert request.url.host == "127.0.0.1"
        body = json.loads(request.content)
        assert body["stream"] is False
        if len(requests) == 1:
            return httpx.Response(200, json={"message": {"content": "", "tool_calls": [
                {"function": {"name": "route", "arguments": {}}}]}})
        assert body["messages"][-1]["tool_name"] == "route"
        return httpx.Response(307, headers={"Location": "https://example.invalid/leak"})
    client = httpx.Client
    def mocked_client(**kwargs):
        assert kwargs["trust_env"] is False and kwargs["follow_redirects"] is False
        return client(transport=httpx.MockTransport(handle), **kwargs)
    monkeypatch.setattr(model_provider.httpx, "Client", mocked_client)
    monkeypatch.setattr(model_provider, "REQUESTS", model_provider.RequestLimit(4, 60))
    result = assistant.run_assistance(synthetic_project(), True, data_scope="synthetic")
    assert result["genai"]["fallback_reason"] == "provider_unavailable"
    assert len(requests) == 2 and result["genai"]["calls"] == [{"name": "route", "status": "completed"}]
    with pytest.raises(ModelError, match="timeout"):
        model_provider.post_json("http://127.0.0.1:11434/api/chat", monotonic() - 1)


def test_answers_recalculate_without_changing_review_and_preset_revision(client, monkeypatch):
    assert client.post(path() + "/review", json={"operation": "turn", "calculation": TURN,
                                                "checked": True}).status_code == 200
    before = main.DB.read_bytes()
    base = run(client)
    cleared = run(client, source_revision=base["source_revision"], preset_revision=base["preset_revision"],
                  operations={"turn": {"calculation": {"actual_rpm": None}}})
    assert operation(cleared)["parameters"]["actual_rpm"]["value"] is None
    assert operation(cleared)["unit_min"] is None
    resolved = run(client, blank={"method": "rolled", "dimensions": "Учебная запись", "source": "Тест"})
    assert resolved["blank"]["selection"]["method"] == "rolled"
    assert not any(q["id"] == "blank" for q in resolved["questions"])
    assert "turn" in resolved["reviews_to_recheck"] and operation(resolved)["review"] is None
    assert main.DB.read_bytes() == before and operation(run(client))["unit_min"] == pytest.approx(3.08)
    monkeypatch.setitem(PRESETS[PRESET_ID], "planning_load_factor", .6)
    assert client.post(path() + "/develop", json={"preset_revision": base["preset_revision"]}).status_code == 409


def test_variant_and_material_answers(client, monkeypatch):
    second = run(client, "Вал 2")
    variant = second["variant_options"][0].rsplit("-", 1)[1]
    updated = run(client, "Вал 2", variant={"variant": variant, "figure": "1", "source": "Тест"})
    assert updated["variant"]["origin"] == "answer"
    assert not any(q["id"] == "variant" for q in updated["questions"])
    assert any(q["id"] == "variant.geometry" for q in updated["questions"])
    conflict = run(client, variant={"variant": "99", "figure": "1", "source": "Тест"})
    assert conflict["variant"]["variant"] == "00"
    assert any(q["id"] == "variant.conflict" for q in conflict["questions"])
    original, data = main.get_project(client.get(path()).json()["id"])
    synthetic = {**original, "pages": ["Вал 1"], "fragments": [[]]}
    monkeypatch.setattr(main, "get_project", lambda _: (synthetic, data))
    filled = run(client, material={"value": "Сталь Учебная", "source": "Тест"})
    assert filled["material"]["origin"] == "answer" and operation(filled)["id"] == "turn"
