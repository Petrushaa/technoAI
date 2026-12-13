from io import BytesIO
import json
import sqlite3
from zipfile import ZipFile

import pytest

from backend.engine import analyze_drawing, stock_candidates, tool_type
from backend import main
from backend.sources import bundle
from test_development import TURN, client, operation, path, run, save_scoped_turn


def test_saw_classification_does_not_change_stock_search():
    names=["Заклёпки для пилы сегментной", "Пила дер. обр.", "Пила ленточная по дереву",
           "Полотно машинное без указания назначения", "Пила ленточная для стали"]
    rows=[dict(name=n,quantity=2,sheet="test",row=i) for i,n in enumerate(names)]
    data={"stock":{"file":"Учебные позиции","rows":rows}}
    assert len(stock_candidates(data,"пил|полотно"))==5
    candidates=stock_candidates(data,"пила|полотно",stage="blank")
    assert [r["name"] for r in candidates]==[names[-1]]
    assert candidates[0]["availability"]=="unknown"
    assert tool_type("turn","Державка под резец")=="не классифицировано"


def test_all_case_operations_keep_route_and_filtered_candidate_types():
    data=bundle()
    routes=[analyze_drawing(doc,data) for doc in data["drawings"]]
    assert sorted(len(route["operations"]) for route in routes)==[5,5,6,8]
    for route in routes:
        for op in route["operations"]:
            assert all(tool_type(op["id"],t["name"])!="не классифицировано" for t in op["tools"])
    shaft=next(r for r in routes if r["title"]=="Вал 1")
    assert operation(shaft)["turning_scope"]["variant_source"]
    assert operation(shaft,"blank")["tools"]


def test_turn_time_without_setup_and_stale_after_resource_change(client):
    review=save_scoped_turn(client,inputs={**TURN,"setup_min":None},setup=False)
    before=operation(run(client))
    assert before["unit_min"]==pytest.approx(3.08)
    assert before["setup_min"] is None and before["time"]["t_unit_calc_min"] is None
    with ZipFile(BytesIO(client.get(path()+"/export.xlsx").content)) as workbook:
        xml=workbook.read("xl/worksheets/sheet1.xml").decode()
        assert "Тпз не подтверждено" in xml and "3.08" in xml

    changed=next(r for r in before["equipment"] if r["key"]!=review["machine_key"])
    payload={k:review[k] for k in ("operation","checked","tool_key","calculation","turn_evidence")}
    updated=client.post(path()+"/review",json={**payload,"machine_key":changed["key"]})
    assert updated.status_code==200 and updated.json()["calculation"] is None
    assert not updated.json()["checked"] and updated.json()["recheck_reason"]
    assert operation(run(client))["unit_min"] is None


def test_missing_passes_or_changed_source_cannot_export_active_time(client):
    review=save_scoped_turn(client)
    changed=run(client,operations={"turn":{"calculation":{"input_source":"Другой учебный источник"}}})
    assert operation(changed)["unit_min"] is None
    without_passes={k:v for k,v in TURN.items() if k!="passes"}
    payload={k:review[k] for k in ("operation","checked","machine_key","tool_key","turn_evidence")}
    response=client.post(path()+"/review",json={**payload,"calculation":without_passes})
    assert response.status_code==200 and "passes" not in response.json()["calculation"]
    result=operation(run(client))
    assert result["unit_min"] is None and result["setup_min"]==15


def test_legacy_conflict_preserves_review_for_recheck(client):
    review=save_scoped_turn(client)
    review.update(tool_key="retired-key",selected_tool={"key":"retired-key","name":"Учебная устаревшая строка"})
    with sqlite3.connect(main.DB) as db:
        db.execute("UPDATE draft SET content=? WHERE operation='turn'", (json.dumps(review),))
    before=main.DB.read_bytes()
    current=client.get(path()).json()["reviews"]["turn"]
    assert current["stale"] and current["checked"] and current["recheck_reason"]
    assert current["selected_tool"]["key"]=="retired-key"
    assert operation(run(client))["unit_min"] is None
    assert main.DB.read_bytes()==before
