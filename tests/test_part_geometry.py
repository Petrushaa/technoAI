from pathlib import Path

import pytest

from backend import part_geometry
from test_project_files import client


def test_literal_values_and_conflicts():
    facts, conflicts, complex_shape = part_geometry.scan([
        "Масса детали: 592 г\nМасса заготовки: 2 кг\nЗаготовка: Ø50×120 мм\n"
        "Максимальный наружный диаметр детали: Ø40 мм\nОбщая длина: 60 мм\n4 отв. Ø8\n"
        "Суммарный запас по длине: 0 мм\nФорма детали: сплошной цилиндр"])
    assert not conflicts and not complex_shape
    assert {k: v["value"] for k, v in facts.items()} == {
        "mass": .592, "part_d": 40, "part_l": 60, "blank_d": 50,
        "blank_l": 120, "stock_allowance_l": 0, "shape": part_geometry.SOLID}
    facts, conflicts, complex_shape = part_geometry.scan([
        "Масса: 0,52 кг\nМасса детали: 0,64 кг\nФорма детали: сплошной цилиндр\nПолый вал\n"
        "Диаметр заготовки: -40 мм\nОбщая длина: 100 см\nСуммарный припуск на сторону: 2 мм"])
    assert {"mass", "shape"} <= conflicts and not facts and complex_shape


def test_ocr_mass_matches_literal_print_and_units():
    row = {"kind": "mass", "page": 1, "confidence": "clear", "unit": "г", "value": "592",
           "evidence": "Масса детали: 592 г"}
    v = {"pages_analyzed": 1, "fields": [row]}
    assert part_geometry.ocr_mass(v)[0]["value"] == .592
    for patch in ({"evidence":"Масса заготовки: 592 г"}, {"unit":"кг"}, {"confidence":"uncertain"}):
        assert part_geometry.ocr_mass({**v, "fields":[{**row, **patch}]})[0] is None


def test_formula_and_density_boundaries():
    assert part_geometry.cylinder_mass(40, 60, 7850) == pytest.approx(.591876)
    assert part_geometry.cylinder_mass(40, 0, 7850) is None
    assert part_geometry.cylinder_mass(40, 60, None) is None
    assert part_geometry.steel_density("Сталь 45 ГОСТ 1050-88") == 7850
    assert part_geometry.steel_density("Сталь неизвестная") is None


def test_demo_pdf_prefills_without_ocr_and_keeps_confirmed_values_stale(client):
    pdf = (Path(__file__).resolve().parents[1]/"demo"/"TechnoAI-demo-shaft.pdf").read_bytes()
    r = client.post("/api/ws/projects/upload", data={"name":"Geometry QA"},
                    files={"files":("val-demo.pdf", pdf, "application/pdf")})
    assert r.status_code == 200, r.text
    p = r.json()
    base = f"/api/ws/projects/{p['project']['id']}/parts/{p['parts'][0]['id']}/steps/1"

    def fields(res):
        assert res.status_code == 200, res.text
        return {f["id"]: f for f in res.json()["fields"]}

    def change(fid, value):
        return fields(client.post(base + "/value", json={"field":fid,"value":value}))

    fs = fields(client.post(base + "/compute"))
    assert fs["mass"]["value"] == pytest.approx(.591876)
    assert fs["mass"]["status"] == "auto" and "сплошного цилиндра" in fs["mass"]["geometry_note"]
    assert fs["part_d"]["value"] == 40 and fs["part_l"]["value"] == 60
    assert fs["blank_d"]["value"] is fs["blank_l"]["value"] is None
    assert "Расчётная" in fs["mass"]["source"]["section"]
    assert change("stock_allowance_d", 2)["blank_d"]["value"] == 42
    fs = change("stock_allowance_l", 4)
    assert fs["blank_l"]["value"] == 64 and fs["mass"]["value"] == pytest.approx(.591876)
    assert fields(client.post(base + "/confirm", json={"fields":["blank_d","mass"]}))["mass"]["status"] == "confirmed"
    fs = change("part_d", 41)
    assert fs["blank_d"]["value"] == 42 and fs["blank_d"]["provisional"] and fs["blank_d"]["recheck"]
    assert fs["mass"]["value"] == pytest.approx(.591876) and fs["mass"]["recheck"]
    assert change("blank_d", None)["blank_d"]["value"] == 43
    assert change("mass", .61)["mass"]["value"] == .61
    assert change("part_l", 62)["mass"]["value"] == .61


def test_ocr_mass_never_guesses_from_number_without_title_block_evidence():
    row = {"kind": "mass", "page": 1, "confidence": "clear", "unit": "kg",
           "value": "2.03", "evidence": "Масса 2,03", "label": "Масса в основной надписи ЕСКД"}
    context = [{"kind": kind, "value": literal, "evidence": literal, "page": 1, "confidence": "clear"}
               for kind, literal in (("designation", "158.02.375"), ("name", "Вал"),
                                      ("material", "Сталь 45 ГОСТ 1050-88"), ("scale", "1:1"))]
    def run(**patch):
        return part_geometry.ocr_mass({"pages_analyzed": 2, "fields": [{**row, **patch}, *context]})[0]
    assert run()["value"] == 2.03
    assert run(evidence="2,03") is None
    assert run(label="Масса")["value"] == 2.03
    assert run(page=2) is None
    assert run(unit="g") is None
    assert run(evidence="Масса 2,30") is None
    assert run(evidence="Масса заготовки 2,03") is None
