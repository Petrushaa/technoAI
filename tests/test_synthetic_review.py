import pytest
from fastapi.testclient import TestClient

from backend import main


def test_demo_turning_is_read_only_and_does_not_infer_setup(tmp_path, monkeypatch):
    monkeypatch.setattr(main, "DB", tmp_path / "reviews.sqlite3")
    inputs = dict(diameter_mm=50, length_mm=120, cutting_speed_m_min=90,
                  feed_mm_rev=.25, passes=2, machine_min_rpm=100,
                  machine_max_rpm=500, auxiliary_min=.4, service_rest_pct=10,
                  setup_min=None, demo=True)
    with TestClient(main.app, base_url="http://127.0.0.1") as client:
        before = client.post("/api/calc/turn", json=inputs)
        assert before.status_code == 200 and before.json()["t_unit_min"] is None
        after = client.post("/api/calc/turn", json={**inputs, "actual_rpm":400,
                                                   "input_source":"Учебный замер"})
        assert after.status_code == 200
        result = after.json()
        assert result["t_unit_min"] == pytest.approx(3.08)
        assert result["t_setup_min"] is None and result["t_unit_calc_min"] is None
        assert not main.DB.exists()
