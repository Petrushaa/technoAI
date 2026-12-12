"""Run the provider with a fixed synthetic case. This entry point accepts no project data."""
import json

from .assistant import run_assistance
from .orchestrator import develop
from .production import DevelopmentInput


def synthetic_project():
    doc = {"id": "demo", "name": "Синтетический пример", "sha256": "0" * 64,
           "pages": ["Вал 99 Сталь Учебная ГОСТ 0000-00."], "uploaded": True}
    data = {"files": [], "task": {"file": None, "paragraphs": [], "production": "Учебная серия",
                                  "load_factor": None}, "warnings": [], "curated": {},
            "equipment": [{"id": "demo-machine", "file": "Учебный каталог", "page": 1,
                           "line": "Токарный станок 1А999 (вымышленный)"}],
            "stock": {"date": None, "file": None, "rows": []}}
    options = DevelopmentInput.model_validate({
        "batch": 5, "batch_source": "Условие синтетического теста",
        "operations": {"turn": {"calculation": {
            "diameter_mm": 40, "length_mm": 60, "cutting_speed_m_min": 60, "feed_mm_rev": .2,
            "passes": 1, "actual_rpm": 300, "machine_min_rpm": 20, "machine_max_rpm": 800,
            "auxiliary_min": .5, "service_rest_pct": 5, "setup_min": 8, "input_source": "Условные числа",
        }}},
    })
    # The demo uses the same pipeline but the model must see only synthetic conditions.
    project = develop(doc, data, {}, "demo", options)
    project["production"] = {key: value for key, value in project["production"].items() if key == "batch"}
    project["questions"] = [q for q in project["questions"] if q["id"] != "production"]
    project["summary"]["questions"] = len(project["questions"])
    return project


def run_demo():
    return run_assistance(synthetic_project(), True, data_scope="synthetic")["genai"]


if __name__ == "__main__":
    audit = run_demo()
    print(json.dumps(audit, ensure_ascii=False))
    raise SystemExit(0 if audit["status"] == "completed" else 1)
