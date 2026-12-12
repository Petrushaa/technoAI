from math import pi
from io import BytesIO
from pathlib import Path
from zipfile import ZipFile
from xml.etree import ElementTree as ET
import pytest
from fastapi.testclient import TestClient
from backend import main
from backend.calc import TurningInput, DEMO, turning
from backend.public_norms import PublicInput, public_estimate, example, factor_for

BASE=dict(standard_lathe=True,single_station=True,power_kw=10,swing_mm=400,
          fixture="general",complexity="simple",tool_count=2,replace_fixture=False,
          handling="keyed_none",blank_mass_kg=3.1,applicability_note="Условный проверочный набор.")

@pytest.fixture
def client(tmp_path,monkeypatch):
    monkeypatch.setattr(main,"DB",tmp_path/"test.sqlite")
    with TestClient(main.app,base_url="http://127.0.0.1") as c: yield c

def first_route(c):
    p=c.get("/api/project").json()
    id=next(d["id"] for d in p["drawings"] if d["name"].startswith("Вал 1"))
    return "/api/drawings/"+id

def test_public_reference_example():
    r=example()
    assert r["t_unit_min"]==pytest.approx(93.86)
    assert r["t_setup_min"]==17
    assert r["t_unit_calc_min"]==pytest.approx(97.26)
    assert "Не Вал 1" in r["label"]

def test_cards_only_single_documented_conditions():
    card=public_estimate(PublicInput(**BASE))
    assert card["t_setup_min"]==7    # card 2, no replacement, 400 mm, pos. 1
    assert card["t_handling_min"]==.71   # card 3, pos. 1, <=5 kg
    assert card["t_unit_min"] is None
    changed=public_estimate(PublicInput(**{**BASE,"replace_fixture":True,"blank_mass_kg":3}))
    assert changed["t_setup_min"]==10 and changed["t_handling_min"]==.59
    for changes,key in [({"power_kw":18.5},"t_setup_min"),({"standard_lathe":False},"t_setup_min"),
                        ({"swing_mm":631},"t_setup_min"),({"blank_mass_kg":20.01},"t_handling_min"),
                        ({"applicability_note":""},"t_setup_min"),({"tool_count":8},"t_setup_min"),
                        ({"handling":"tail_none","blank_length_mm":501},"t_handling_min")]:
        assert public_estimate(PublicInput(**{**BASE,**changes}))[key] is None

def test_public_without_duplicate_service_or_invented_k():
    full=public_estimate(PublicInput(**BASE,incomplete_unit_min=2,transition_source="Карта перехода",
                                     batch=3))
    assert full["t_unit_base_min"]==pytest.approx(2.71)
    assert full["batch_factor"]==1.4
    assert full["t_unit_min"]==pytest.approx(3.794)
    assert full["t_unit_calc_min"]==pytest.approx(3.794+7/3)
    assert public_estimate(PublicInput(**{**BASE,"single_station":False},incomplete_unit_min=2,
                                      transition_source="Карта перехода",batch=3))["t_unit_min"] is None
    assert factor_for(3,3)==(1.4,1)
    assert factor_for(3.00001,3)==(1.2,2)
    assert factor_for(60.01,30)==(None,4)

def test_decimal_machine_rpm_from_manufacturer():
    params={**DEMO,"machine_min_rpm":12.5,"actual_rpm":12.5,"cutting_speed_m_min":100}
    r=turning(TurningInput(**params))
    assert r["actual_speed_m_min"]==pytest.approx(pi*65*12.5/1000)

def test_public_api_review_and_reference_export(client):
    base=first_route(client)
    ref=client.get("/api/reference/turning/example")
    assert ref.status_code==200 and ref.json()["t_unit_calc_min"]==pytest.approx(97.26)
    assert client.post("/api/reference/turning",json=BASE).json()["t_setup_min"]==7
    payload={"operation":"turn","public":BASE}
    r=client.post(base+"/review",json=payload)
    assert r.status_code==200
    assert client.get(base).json()["reviews"]["turn"]["public"]["tool_count"]==2
    assert client.post(base+"/review",json={**payload,"operation":"spline"}).status_code==422
    with ZipFile(BytesIO(client.get(base+"/export.xlsx").content)) as z:
        txt=z.read("xl/worksheets/sheet3.xml").decode()
        assert "https://meganorm.ru" in txt and "карта 2" in txt.lower()

def test_review_changes_when_catalog_revisions_change(client,monkeypatch):
    base=first_route(client)
    assert client.post(base+"/review",json={"operation":"turn","checked":True,"note":"Старый снимок"}).status_code==200
    actual=main.bundle
    monkeypatch.setattr(main,"bundle",lambda: {**actual(),"source_version":"changed"})
    r=client.get(base).json()["reviews"]["turn"]
    assert r["stale"] is True and r["note"]=="Старый снимок"
    with ZipFile(BytesIO(client.get(base+"/export.xlsx").content)) as z:
        txt=z.read("xl/worksheets/sheet1.xml").decode()
        assert "Источники изменились" in txt and "Старый снимок" not in txt
    assert client.post(base+"/review",json={"operation":"turn","note":"Пересмотрено"}).status_code==200
    assert client.get(base).json()["reviews"]["turn"]["stale"] is False

def test_overlapping_save_uses_revision_and_known_pdf_metadata(client,monkeypatch):
    base=first_route(client)
    route=client.get(base).json()
    head=client.head("/api/source/"+route["id"])
    assert head.status_code==200 and head.content==b""
    frag=client.get("/api/source/"+route["id"],headers={"Range":"bytes=0-4"})
    assert frag.status_code==206 and frag.content==b"%PDF-"
    invalid=client.get("/api/source/"+route["id"],headers={"Range":"bytes=999999999-"})
    assert invalid.status_code==416
    actual=main.bundle
    monkeypatch.setattr(main,"bundle",lambda: {**actual(),"source_version":"new snapshot"})
    assert client.post(base+"/review",json={"operation":"turn","checked":True,
                                           "source_revision":route["source_revision"]}).status_code==409

def test_time_modes_are_mutually_exclusive_and_demo_not_saved(client):
    base=first_route(client)
    r=client.post(base+"/review",json={"operation":"turn","public":BASE,"norm":{"t0_min":2}})
    assert r.status_code==422
    r=client.post(base+"/review",json={"operation":"turn","public":{**BASE,"power_kw":18.5}})
    assert r.status_code==422
    blank=client.post("/api/reference/turning",json={})
    assert blank.status_code==200 and blank.json()["t_unit_min"] is None

def test_analytic_time_properties_deterministic():
    from random import Random
    rng=Random(2612)
    for _ in range(120):
        diameter=rng.uniform(8,150)
        speed=rng.uniform(35,110)
        rpm=1000*speed/(pi*diameter)*.75
        feed=rng.uniform(.08,.38)
        length=rng.uniform(2,450)
        passes=rng.randrange(1,6)
        aux=rng.uniform(.05,3)
        setup=rng.uniform(1,30)
        batch=rng.randrange(1,60)
        out=turning(TurningInput(diameter_mm=diameter,length_mm=length,cutting_speed_m_min=speed,
            feed_mm_rev=feed,passes=passes,actual_rpm=rpm,machine_min_rpm=10,machine_max_rpm=8000,
            auxiliary_min=aux,service_rest_pct=6,setup_min=setup,batch=batch))
        expected=(length*passes/(rpm*feed)+aux)*1.06
        assert out["t_unit_min"]==pytest.approx(expected)
        assert out["t_unit_calc_min"]-out["t_unit_min"]==pytest.approx(setup/batch)
        assert 0<out["actual_speed_m_min"]<speed

def test_catalog_progress_is_derived_and_private(client,monkeypatch):
    def item():
        return next(d for d in client.get("/api/project").json()["drawings"] if d["title"]=="Вал 1")
    d=item()
    assert d["material"]=="Сталь 38Х2МЮА ГОСТ 4543-71" and d["variant"]=="00"
    assert d["operations"]>0 and d["checked"]==0 and d["progress"]=="fresh"
    route="/api/drawings/"+d["id"]
    assert client.post(route+"/review",json={"operation":"turn","checked":True,"note":"Не выдавать заметку в каталог."}).status_code==200
    d=item()
    assert d["checked"]==1 and d["progress"]=="working"
    assert "note" not in d and "reviews" not in d
    current=main.bundle
    monkeypatch.setattr(main,"bundle",lambda: {**current(),"source_version":"invalidated"})
    d=item()
    assert d["checked"]==0 and d["progress"]=="stale"
