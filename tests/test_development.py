"""Automatic development is a preview. All engineer writes use a disposable database."""
from math import pi

import pytest
from fastapi.testclient import TestClient

from backend import engine, main
from backend.calc import TurningInput, turning
from backend.orchestrator import CHECK, DONE, ERROR, NEED, STEPS, SUGGEST
from backend.sources import bundle, FOLDER

# Synthetic arithmetic fixtures only. They are never defaults for the plant.
TURN = dict(diameter_mm=50, length_mm=120, cutting_speed_m_min=90, feed_mm_rev=.25,
            passes=2, machine_min_rpm=12.5, machine_max_rpm=900, actual_rpm=400,
            auxiliary_min=.4, service_rest_pct=10, setup_min=15, input_source="Тестовый замер")
NORM = dict(t0_min=2, auxiliary_min=0, service_rest_pct=0, setup_min=5, input_source="Тест")
LAYER = dict(kind="external", pre_min_mm=52, pre_max_mm=52.2, post_min_mm=50,
             post_max_mm=50.1, input_source="Тестовая цепочка")


@pytest.fixture
def client(tmp_path, monkeypatch):
    monkeypatch.setattr(main, "DB", tmp_path / "reviews.sqlite3")
    with TestClient(main.app, base_url="http://127.0.0.1") as session:
        yield session


def path(name="Вал 1"):
    doc = next(d for d in bundle()["drawings"] if d["name"].startswith(name))
    return "/api/drawings/" + doc["id"]


def run(client, name="Вал 1", **answers):
    response = client.post(path(name) + "/develop", json=answers)
    assert response.status_code == 200, response.text
    return response.json()


def operation(project, key="turn"):
    return next(o for o in project["operations"] if o["id"] == key)


def save_scoped_turn(client, inputs=TURN, setup=True, **extra):
    op=operation(client.get(path()).json())
    response=client.post(path()+"/review",json={"operation":"turn","checked":True,
        "machine_key":op["equipment"][0]["key"],"tool_key":op["tools"][0]["key"],
        "calculation":inputs,"turn_evidence":{"surface":"Учебная поверхность","transition":"Учебный переход",
            "geometry_source":"Условие теста","resource_source":"Учебный паспорт",
            "setup_source":"Отдельная учебная карта" if setup else ""}, **extra})
    assert response.status_code==200, response.text
    return response.json()


def test_no_fabricated_values_and_legacy_parity(client):
    preset = client.get("/api/project").json()["presets"][0]
    result = run(client, preset_id=preset["id"])
    legacy = client.get(path()).json()
    assert result["draft_only"] and result["mode"] == "deterministic"
    assert result["source_revision"] == legacy["source_revision"]
    assert result["variant"]["variant"] == "00" and result["variant"]["figure"] == "1"
    assert result["variant"]["origin"] == "task"
    assert "38Х2МЮА" in result["material"]["value"]
    assert any("40xh8x2x9g" in x["value"] and x["source"]["page"] for x in result["features"])
    assert result["requirements"][0]["label"] == "Азотирование"
    assert result["production"]["planning_load_factor"]["value"] == .75
    assert result["production"]["batch"]["value"] is None
    assert list(result["steps"]) == list(STEPS)
    assert result["steps"]["cutting"] == result["steps"]["allowances"] == result["steps"]["time"] == NEED
    assert result["steps"]["summary"] == DONE
    assert [o["id"] for o in result["operations"]] == [o["id"] for o in legacy["operations"]]
    for o in legacy["operations"]:
        auto = operation(result, o["id"])
        for resource in ("tools", "equipment"):
            assert [v["key"] for v in auto[resource]] == [v["key"] for v in o[resource]]
        assert auto["unit_min"] is auto["setup_min"] is auto["review"] is None
    assert any("5350А" in v["excerpt"] and v["status"] == SUGGEST
               for v in operation(result, "spline")["equipment"])
    for key in ("diameter_mm", "passes", "actual_rpm", "machine_min_rpm", "service_rest_pct"):
        assert operation(result)["parameters"][key]["value"] is None
    assert sum(q["id"] == "batch" for q in result["questions"]) == 1
    assert not main.DB.exists()


def test_all_available_calculations_and_batch_recalculation(client):
    operations = {o["id"]: {"norm": NORM} for o in client.get(path()).json()["operations"]}
    del operations["turn"]
    save_scoped_turn(client)
    before=main.DB.read_bytes()
    answers = dict(operations=operations, batch=10, batch_source="Тест", allowances={"A": LAYER})
    result = run(client, **answers)
    assert result["summary"]["with_unit_time"] == result["summary"]["with_setup_time"] == 8
    assert result["summary"]["status"] == CHECK
    assert all(result["steps"][k] == DONE for k in ("allowances", "cutting", "time"))
    assert result["allowances"]["A"]["result"]["min_mm_on_surface"] == pytest.approx(.95)
    assert operation(result, "bore")["time"]["t_unit_calc_min"] == 2.5
    current = operation(result)
    assert current["cutting"]["t0_min"] == pytest.approx(2.4)
    assert current["parameters"]["batch"]["source"] == "Тест"
    assert current["time"]["t_unit_min"] == pytest.approx(3.08)
    assert current["time"]["t_unit_calc_min"] == turning(TurningInput(**TURN, batch=10))["t_unit_calc_min"]
    answers.update(batch=5, source_revision=result["source_revision"])
    other = operation(run(client, **answers))
    assert other["unit_min"] == current["unit_min"]
    assert other["time"]["t_unit_calc_min"] == pytest.approx(6.08)
    assert main.DB.read_bytes()==before


def test_partial_results_and_independent_failures(client, monkeypatch):
    def broken(*args):
        raise RuntimeError("internal detail")
    monkeypatch.setattr(engine, "machine_candidates", broken)
    result = run(client, operations={
        "turn": {"calculation": dict(diameter_mm=50, cutting_speed_m_min=90, input_source="Тест")},
        "control": {"norm": NORM}},
        allowances={"bad": {**LAYER, "pre_min_mm": 60}, "good": LAYER, "partial": {"kind": "plane"}})
    assert result["summary"]["errors"] == ["equipment"]
    assert result["steps"]["equipment"] == ERROR and result["steps"]["tools"] == SUGGEST
    assert result["steps"]["allowances"] == CHECK and result["steps"]["summary"] == DONE
    assert result["allowances"]["good"]["result"]["positive"]
    assert result["allowances"]["bad"]["result"] is None
    assert result["allowances"]["partial"]["result"] is None
    assert operation(result, "control")["unit_min"] == 2
    op = operation(result)
    assert op["tools"] and op["cutting"]["rpm_theoretical"] == pytest.approx(90000 / (pi * 50))
    assert op["unit_min"] is None and op["cutting"]["t0_min"] is None
    q = next(q for q in result["questions"] if q["id"] == "operations.turn.calculation")
    assert "passes" in q["fields"] and "diameter_mm" not in q["fields"]
    assert "internal detail" not in str(result)


def test_reuse_review_merge_and_invalidation(client, monkeypatch):
    saved = save_scoped_turn(client,note="Сверено в тесте")
    before = main.DB.read_bytes()
    result = run(client, batch=4, batch_source="Тест", operations={
        "turn": {"calculation": {"passes": 1, "input_source": "Уточнение"}}})
    op = operation(result)
    assert op["review"]["selected_machine"]["key"] == saved["machine_key"]
    assert op["review"]["selected_tool"]["key"] == saved["tool_key"]
    assert op["parameters"]["passes"]["origin"] == "answer"
    assert op["parameters"]["diameter_mm"]["source"] == TURN["input_source"]
    assert op["cutting"]["t0_min"] is None
    assert op["unit_min"] is None
    assert op["time"]["status"] == CHECK
    assert main.DB.read_bytes() == before
    assert operation(run(client))["cutting"]["t0_min"] == pytest.approx(2.4)
    monkeypatch.setattr(main, "bundle", lambda: {**bundle(), "source_version": "changed"})
    assert client.post(path() + "/develop", json={"source_revision": result["source_revision"]}).status_code == 409
    updated = run(client)
    assert updated["stale_reviews"] == ["turn"]
    assert operation(updated)["review"] is None and operation(updated)["cutting"] is None
    assert "Сверено в тесте" not in str(updated)


def test_public_reference_and_conflict(client):
    params = dict(standard_lathe=True, single_station=True, power_kw=10, swing_mm=400,
                  fixture="general", complexity="simple", tool_count=2, replace_fixture=False,
                  handling="keyed_none", blank_mass_kg=3.1, applicability_note="Тест",
                  incomplete_unit_min=2, transition_source="Тест", batch=3)
    result = run(client, operations={"turn": {"public": params}})
    op = operation(result)
    assert op["setup_min"] is None and op["unit_min"] is None
    assert op["time"]["basis"] and op["cutting"] is None
    conflict = run(client, batch=4, batch_source="Другая партия", operations={"turn": {"public": params}})
    assert operation(conflict)["unit_min"] is None
    assert any(q["id"] == "operations.turn.public.batch" for q in conflict["questions"])


def test_other_drawings_and_temporary_upload(client):
    second = run(client, "Вал 2")
    assert second["variant"] is None and any(q["id"] == "variant" for q in second["questions"])
    casting = run(client, "Корпус 2")
    assert casting["blank"]["title"] == "Отливка по чертежу"
    assert any(x["value"] == "4,1 кг" for x in casting["facts"])
    assert "blank_mass_kg" not in casting["blank"]
    pdf = next(FOLDER.glob("Вал 1*.pdf")).read_bytes()
    response = client.post("/api/drawings/upload", files={"file": ("sample.pdf", pdf)},
                           data={"development": "{}"})
    result = response.json()
    assert result["drawing"]["temporary"] and result["variant"] is None
    assert result["steps"]["summary"] == DONE and not main.DB.exists()


def test_invalid_requests_and_incomplete_sources(client):
    for body in ({"preset_id": "unknown"}, {"operations": {"turn": {"calculation": {"demo": True}}}},
                 {"operations": {"turn": {"norm": NORM, "calculation": TURN}}}, {"batch": 0},
                 {"batch": True}):
        assert client.post(path() + "/develop", json=body).status_code == 422
    result = run(client, batch=7, operations={"turn": {"calculation": TURN}})
    assert operation(result)["unit_min"] is None
    assert operation(result)["time"]["t_unit_calc_min"] is None
    assert any(q["fields"] == ["batch_source"] for q in result["questions"])


def test_source_conflict_and_missing_catalogs(client, monkeypatch):
    data = bundle()
    monkeypatch.setattr(main, "bundle", lambda: {
        **data, "task": {**data["task"], "load_factor": .5},
        "equipment": [], "stock": {**data["stock"], "rows": []}})
    result = run(client, operations={"turn": {"calculation": TURN}})
    assert result["steps"]["equipment"] == result["steps"]["tools"] == NEED
    assert any(q["id"] == "planning_load_factor" and q["status"] == CHECK for q in result["questions"])
    assert operation(result)["cutting"]["t0_min"] is None
    assert operation(result)["unit_min"] is None
    assert not operation(result)["tools"] and not operation(result)["equipment"]


def test_conflicting_rpm_keeps_independent_time_and_setup(client):
    result = run(client, operations={"turn": {"calculation": {**TURN, "actual_rpm": 1200}},
                                     "bore": {"norm": NORM}})
    assert result["steps"]["cutting"] == CHECK
    assert operation(result)["unit_min"] is None and operation(result)["setup_min"] is None
    assert operation(result, "bore")["unit_min"] == 2
    assert any(q["id"] == "cutting.turn" for q in result["questions"])


def test_failed_drawing_analysis_does_not_skip_independent_steps(client, monkeypatch):
    def broken(*args):
        raise ValueError("unreadable")
    monkeypatch.setattr(engine, "drawing_facts", broken)
    result = run(client, allowances={"A": LAYER})
    assert result["steps"]["drawing"] == ERROR and result["steps"]["route"] == NEED
    assert result["summary"]["errors"] == ["drawing"] and not result["operations"]
    assert result["steps"]["allowances"] == DONE
    assert result["production"]["planning_load_factor"]["value"] == .75


def test_unchecked_inputs_remain_visible_without_reuse(client):
    pending = {"operation": "turn", "calculation": TURN, "checked": False}
    assert client.post(path() + "/review", json=pending).status_code == 200
    result = run(client)
    op = operation(result)
    assert op["review"]["status"] == CHECK and op["review"]["calculation"]["passes"] == 2
    assert op["time"] is None and op["cutting"] is None
    assert any(q["id"] == "reviews.turn" for q in result["questions"])
    changed = run(client, operations={"turn": {"calculation": {"passes": 3, "input_source": "Тест"}}})
    assert operation(changed)["parameters"]["diameter_mm"]["value"] is None
