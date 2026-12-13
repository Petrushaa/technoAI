from io import BytesIO

import pytest
from pypdf import PdfWriter

from backend import drawing_vision
from backend.blank_vision import suggestions
from test_project_files import client


def row(kind, value, evidence, *, page=1, confidence="clear", unit="мм"):
    return {"kind": kind, "value": str(value), "evidence": evidence, "label": kind,
            "page": page, "confidence": confidence, "unit": unit}


def data(*rows):
    return {"pages_analyzed": 1, "total_pages": 1, "warnings": [], "fields": list(rows)}


round_rows = (row("blank_diameter", "Ø50", "Заготовка: Ø50×120 мм"),
              row("blank_length", "120", "Заготовка: Ø50×120 мм"))


def test_round_and_rectangular_explicit_dimensions():
    found = suggestions(data(*round_rows))
    assert {k: v["value"] for k, v in found.items()} == {"blank_d": 50, "blank_l": 120}
    found = suggestions(data(row("blank_section", "125,5×30", "Сечение заготовки 125,5×30 мм"),
                             row("blank_length", 80, "Длина заготовки 80 мм")))
    assert {k: v["value"] for k, v in found.items()} == {"blank_section": "125.5 × 30", "blank_l": 80}
    line = "Заготовка: 50×30×120 мм (Ш×В×Д)"
    found = suggestions(data(row("blank_section", "50×30", line), row("blank_length", 120, line)))
    assert {k: v["value"] for k, v in found.items()} == {"blank_section": "50 × 30", "blank_l": 120}


@pytest.mark.parametrize("bad", [
    row("dimension", 40, "Ø40"),
    row("blank_diameter", 40, "Ø40"),
    row("blank_diameter", 40, "Из заготовки выточить до Ø40"),
    row("blank_length", 50, "Заготовка Ø50×120 мм"),
    row("blank_length", 120, "Заготовка Ø50×120×30 мм"),
    row("blank_section", "50×120", "Заготовка Ø50×120 мм"),
    row("blank_section", "50×30", "Заготовка 50×30×120 мм"),
    row("blank_section", "50×30", "Заготовка 50×30 мм"),
    row("blank_diameter", 5, "Заготовка Ø50×120 мм"),
    row("blank_diameter", 50, "Заготовка Ø50×120 мм", confidence="uncertain"),
    row("blank_diameter", 50, "Заготовка Ø50×120 мм", page=2),
])
def test_finished_unsupported_or_uncertain_annotation_is_not_applied(bad):
    assert not suggestions(data(bad))


def test_conflicting_blanks_do_not_mix():
    assert not suggestions(data(*round_rows, row("blank_diameter", 52, "Заготовка Ø52")))
    assert not suggestions(data(*round_rows, row("blank_section", "40×30", "Сечение заготовки 40×30")))


def pdf(size):
    src = BytesIO()
    writer = PdfWriter()
    writer.add_blank_page(size, 100)
    writer.write(src)
    return src.getvalue()


def test_stage_one_prefill_preserves_user_confirmation_and_invalidates_changed_pdf(client, monkeypatch):
    make = client.post("/api/ws/projects/upload", data={"name":"QA blank"},
                       files={"files": ("test.pdf", pdf(100), "application/pdf")}).json()
    pid, part = make["project"]["id"], make["parts"][0]["id"]
    root = f"/api/ws/projects/{pid}"
    base = f"{root}/parts/{part}"
    url = f"{base}/steps/1"
    monkeypatch.setattr(drawing_vision, "extract", lambda _: (data(*round_rows), "mock-vision"))
    assert client.post(f"{base}/drawing-vision", json={}).status_code == 422
    res = client.post(f"{base}/drawing-vision", json={"allow_external":True})
    assert res.status_code == 200, res.text
    assert res.json()["drawing_vision"]["blank_dimensions"]["blank_l"]["value"] == 120
    def fields():
        return {f["id"]: f for f in client.get(url).json()["fields"]}
    fs = fields()
    assert fs["blank_d"]["status"] == fs["blank_l"]["status"] == "agent"
    assert fs["blank_d"]["source"]["page"] == 1
    assert client.post(f"{url}/confirm", json={"fields":["blank_d"]}).status_code == 200
    assert client.post(f"{url}/value", json={"field":"blank_d","value":55}).status_code == 200
    assert client.post(f"{base}/drawing-vision", json={"allow_external":True}).status_code == 200
    fs = fields()
    assert fs["blank_d"]["value"] == 55 and fs["blank_d"]["status"] == "edited"
    assert not fs["blank_d"].get("drawing_ocr")
    assert client.post(f"{root}/files", files={"files": ("test.pdf", pdf(110), "application/pdf")}).status_code == 200
    fs = fields()
    assert fs["blank_d"]["value"] == 55  # separate manual decision
    assert fs["blank_l"]["value"] is None
    assert client.get(url).json()["drawing_vision"] is None

def test_envelope_uses_largest_outside_diameter_and_only_full_length():
    readings = (
        row("part_outer_diameter", 32, "Ø32"),
        row("part_outer_diameter", 55, "Ø55"),
        row("part_overall_length", 300, "300"),
        row("dimension", 800, "800"),
        row("part_outer_diameter", 80, "4 отв. Ø80"),
        row("part_overall_length", 85, "85", confidence="uncertain"),
    )
    found = suggestions(data(*readings))
    assert {k: v["value"] for k, v in found.items()} == {"blank_d": 55, "blank_l": 300}
    assert {v["basis"] for v in found.values()} == {"part_envelope"}
    assert not suggestions({**data(*readings), "total_pages": 2})
    assert {k: v["value"] for k, v in suggestions(data(*readings, *round_rows)).items()} == {
        "blank_d": 50, "blank_l": 120,
    }
    assert not suggestions(data(*readings, row("blank_diameter", 54, "Заготовка Ø54", confidence="uncertain")))


def test_envelope_rectangular_and_conflicting_axial_dimensions():
    readings = (
        row("part_overall_width", 80, "80"),
        row("part_overall_height", 55, "55"),
        row("part_overall_length", 250, "250"),
    )
    assert {k: v["value"] for k, v in suggestions(data(*readings)).items()} == {
        "blank_section": "80 × 55", "blank_l": 250,
    }
    assert "blank_l" not in suggestions(data(*readings, row("part_overall_length", 275, "275")))
    assert "blank_section" not in suggestions(data(*readings, row("blank_diameter", 100, "Заготовка Ø100")))


def test_prefill_stage_after_ocr_without_overwriting_manual_length(client, monkeypatch):
    make = client.post("/api/ws/projects/upload", data={"name":"QA envelope"},
                       files={"files": ("test.pdf", pdf(100), "application/pdf")}).json()
    base = f"/api/ws/projects/{make['project']['id']}/parts/{make['parts'][0]['id']}"
    url = f"{base}/steps/1"
    result = data(row("part_outer_diameter", 55, "Ø55"), row("part_overall_length", 300, "300"))
    monkeypatch.setattr(drawing_vision, "extract", lambda _: (result, "mock-vision"))
    assert client.post(f"{base}/drawing-vision", json={"allow_external":True}).status_code == 200
    fields = {f["id"]: f for f in client.get(url).json()["fields"]}
    assert fields["part_d"]["status"] == "agent"
    assert fields["part_l"]["drawing_ocr"]["basis"] == "part_envelope"
    assert (fields["part_d"]["value"], fields["part_l"]["value"]) == (55, 300)
    assert fields["blank_d"]["value"] is fields["blank_l"]["value"] is None
    assert client.post(f"{url}/value", json={"field":"blank_l","value":305}).status_code == 200
    assert client.post(f"{base}/drawing-vision", json={"allow_external":True}).status_code == 200
    fields = {f["id"]: f for f in client.get(url).json()["fields"]}
    assert fields["blank_l"]["value"] == 305 and not fields["blank_l"].get("drawing_ocr")
