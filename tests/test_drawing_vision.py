import json
from types import SimpleNamespace

import pytest
from pypdf import PdfWriter
from pypdf.generic import DecodedStreamObject, DictionaryObject, NameObject

from backend import drawing_vision as vision
from backend import openai_agent


def response(payload, reason="stop"):
    return SimpleNamespace(choices=[SimpleNamespace(
        finish_reason=reason, message=SimpleNamespace(content=json.dumps(payload))
    )], model="mock-vision")


def row(page=1, **kw):
    return dict({"kind": "dimension", "label": "outer diameter", "value": "40",
            "unit": "mm", "evidence": "D40", "confidence": "uncertain", "page": page}, **kw)


def test_read_real_pdf_raster_with_fake_provider(tmp_path):
    p = tmp_path / "synthetic.pdf"
    pdf = PdfWriter()
    for i in range(vision.MAX_PAGES + 1):
        page = pdf.add_blank_page(220, 320)
        if i == 0:
            stream = DecodedStreamObject()
            stream.set_data(b"BT /F1 14 Tf 10 10 Td (D40) Tj ET")
            page[NameObject("/Contents")] = pdf._add_object(stream)
            page[NameObject("/Resources")] = DictionaryObject({NameObject("/Font"): DictionaryObject({
                NameObject("/F1"): DictionaryObject({NameObject("/Type"): NameObject("/Font"),
                    NameObject("/Subtype"): NameObject("/Type1"),
                    NameObject("/BaseFont"): NameObject("/Helvetica")})})})
    pdf.write(p)
    calls = []

    def create(**payload):
        calls.append(payload)
        return response({"fields": [row(), row(), row(4), row(2, evidence="")], "warnings": []})

    mock = SimpleNamespace(chat=SimpleNamespace(completions=SimpleNamespace(create=create)))
    draft, model = vision.extract(p, _client=mock)
    assert model == "mock-vision"
    assert draft["status"] == "needs_review"
    assert draft["fields"] == [row()]
    assert draft["pages_analyzed"] == 3 and draft["total_pages"] == 4
    assert draft["warnings"] and len(draft["pdf_sha256"]) == 64
    sent = calls[0]["messages"][1]["content"]
    assert calls[0]["store"] is False
    assert "D40" in sent[0]["text"] and "D40" not in sent[2]["text"]
    assert sum(x["type"] == "image_url" for x in sent) == 3
    assert sent[1]["image_url"]["url"].startswith("data:image/jpeg;base64,/9j/")


def test_pdf_validation_before_provider(tmp_path):
    p = tmp_path / "invalid.pdf"
    p.write_bytes(b"%PDF-1.6 obviously invalid")
    with pytest.raises(ValueError):
        vision.extract(p, _client=object())


def test_model_requires_api_key_without_fake(tmp_path, monkeypatch):
    monkeypatch.setattr(openai_agent, "settings", lambda: {"key": ""})
    with pytest.raises(openai_agent.AgentUnavailable):
        vision.extract(tmp_path / "never_read.pdf")


def test_rejects_malformed_result():
    with pytest.raises(openai_agent.AgentError):
        vision._result({"fields": "invalid", "warnings": []}, 1, 1, "x")
