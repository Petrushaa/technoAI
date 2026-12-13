from backend import drawing_vision, openai_agent, workspace_api
from test_project_files import client
from test_time_draft_and_blockers import draft, put_value, read_fields, setup


def test_route_cannot_confirm_outdated_speed_and_manual_text_can_be_corrected(client):
    project, base = setup(client)
    for k, v in {"d":40, "l":60, "i":1, "s":.1, "v":80, "n":600}.items():
        put_value(client, base, 6, f"turn:{k}", v)
    put_value(client, base, 7, "turn:instruction", "Точить, n=637 об/мин.")
    r = client.post(f"{base}/steps/7/confirm", json={})
    assert r.status_code == 200
    view = r.json()
    text = next(f for f in view["fields"] if f["id"] == "turn:instruction")
    assert text["status"] != "confirmed" and text["provisional"]
    assert view["step"]["state"] != "confirmed"
    assert "другие обороты" in text["recheck"]
    ov = client.get(project).json()
    assert ov["parts"][0]["steps"][6]["state"] != "confirmed"
    put_value(client, base, 7, "turn:instruction", "Точить, n=600 об/мин.")
    r = client.post(f"{base}/steps/7/confirm", json={"fields": ["turn:instruction"]})
    assert next(f for f in r.json()["fields"] if f["id"] == "turn:instruction")["status"] == "confirmed"


def test_route_draft_with_obsolete_setup_can_be_regenerated(client, monkeypatch):
    _, base = setup(client)
    put_value(client, base, 6, "turn:n", 600)
    def ask(packet):
        assert "turn:instruction" in packet["data"]["eligible"]
        return {"estimates":[{"field":"turn:instruction","value":"Выполнить точение и контроль.",
                              "basis":"Учебная операция"}],"remarks":[]}, "mock"
    monkeypatch.setattr(openai_agent, "ask", ask)
    url = f"{base}/steps/7/ai-draft"
    assert client.post(url, json={"allow_external":True}).json()["result"]["applied"] == ["turn:instruction"]
    put_value(client, base, 6, "turn:n", 650)
    assert read_fields(client, base, 7)["turn:instruction"]["provisional"]
    r = client.post(url, json={"allow_external":True})
    assert r.json()["result"]["applied"] == ["turn:instruction"]
    assert not read_fields(client, base, 7)["turn:instruction"].get("provisional")


def test_time_from_card_and_calculated_total_confirm_in_one_action(client):
    project, base = setup(client)
    for oid in ("blank", "control"):
        put_value(client, base, 8, f"{oid}:norm_source", "Карта: То: 1,2 мин. Тв: 0,4 мин. а: 5%. Тпз: 3 мин.")
    assert len(draft(client, base)["applied"]) == 8
    for oid in ("blank", "control"):
        row = read_fields(client, base, 8)
        assert not row[f"{oid}:to"]["provisional"]
        assert row[f"{oid}:tsht"]["provisional"]
    r = client.post(f"{base}/steps/8/confirm", json={})
    assert r.status_code == 200
    row = {f["id"]: f for f in r.json()["fields"]}
    for oid in ("blank", "control"):
        assert row[f"{oid}:to"]["status"] == row[f"{oid}:tsht"]["status"] == row[f"{oid}:tpz"]["status"] == "confirmed"
        assert row[f"{oid}:tsht"]["value"] == 1.68 and not row[f"{oid}:tsht"]["provisional"]
    assert client.get(project).json()["stats"]["confirmed_ops"] == 2


def test_no_route_cannot_confirm_route_or_time_even_in_old_state(client):
    project, base = setup(client)
    assert client.put(f"{base}/operations", json={"operations":[]}).status_code == 200
    for n in (7, 8):
        url = f"{base}/steps/{n}"
        view = client.post(url+"/compute").json()
        assert view["step"]["state"] == "questions" and not view["operations"]
        assert client.post(url+"/confirm", json={}).status_code == 422
        assert client.get(url).json()["step"]["state"] != "confirmed"


def test_ocr_units_and_unreadable_pdf_quotes():
    base = {"kind":"dimension","page":1,"label":"Размеры","value":"40 на 60 мм","unit":"мм",
            "evidence":"• œ¢§ 40 ¡™ 60 .","confidence":"clear"}
    other = {**base, "value":"Ø55", "evidence":"Чистый размер Ø55 мм"}
    r = drawing_vision._result({"fields":[base,other],"warnings":[]},1,1,"hash")["fields"]
    assert r[0]["unit"] == "" and r[0]["confidence"] == "uncertain"
    assert "Проверьте изображение листа" in r[0]["evidence"]
    assert r[1]["unit"] == "мм" and r[1]["confidence"] == "clear"


def test_exact_question_uses_glossary_without_external_service(client, monkeypatch):
    _, base = setup(client)
    def no_call(*args, **kwargs):
        raise AssertionError("This question should not query a model")
    monkeypatch.setattr(openai_agent, "explain", no_call)
    r = client.post(base+"/steps/8/ask-question", json={"allow_external":True,
        "question":"Что означает Тв в учебном примере? Дай короткое определение без вымышленных нормативов."})
    assert r.status_code == 200, r.text
    assert "вспомогательное время" in r.json()["answer"]
    assert r.json()["model"] == "Справка TechnoAI"


def test_release_labels_empty_route_in_overview_and_download(client):
    from io import BytesIO
    from zipfile import ZipFile
    project, base = setup(client)
    assert client.put(f"{base}/operations", json={"operations": []}).status_code == 200
    ov = client.get(project).json()
    assert ov["parts"][0]["ops"] == 0
    assert ov["parts"][0]["confirmed_ops"] == 0
    assert ov["stats"]["release_draft"] is True
    z = ZipFile(BytesIO(client.get(project + "/export/summary.xlsx").content))
    assert z.testzip() is None
    assert "ЧЕРНОВИК" in z.read("xl/worksheets/sheet1.xml").decode()
    assert "Покрытие деталей" in z.read("xl/workbook.xml").decode()
    assert "Нет операций" in z.read("xl/worksheets/sheet2.xml").decode()


def test_old_noisy_ocr_accepts_legitimate_engineering_punctuation():
    for text in ("_¤™Ÿ¨ 45 ””— 1050-88", "“™££™ 1,23"):
        assert drawing_vision.unreadable_pdf_text(text)
    for text in ("Сталь 45 ГОСТ 1050-88", "«Вал» — Ø40 ±0,1 мм"):
        assert not drawing_vision.unreadable_pdf_text(text)


def test_api_keeps_last_valid_blank_size_on_signed_or_zero_input(client):
    _, base = setup(client)
    assert client.post(f"{base}/steps/1/compute").status_code == 200
    put_value(client, base, 1, "blank_d", "45,5")
    for value in ("-12,5", "−12.5", 0):
        response = client.post(f"{base}/steps/1/value", json={"field": "blank_d", "value": value})
        assert response.status_code == 422, response.text
        assert read_fields(client, base, 1)["blank_d"]["value"] == 45.5
