from copy import deepcopy
from io import BytesIO
from zipfile import ZipFile

import unittest

from backend.workspace import Workspace
from backend.ws_export import part_workbook, summary_workbook


MACHINE = dict(kind="turning", available=True, quantity=1, name="Test lathe", key="S", model="Small",
               max_diameter_mm=60, max_length_mm=300, max_mass_kg=10, source={"file": "Small catalog"})
TOOL = dict(kind="cutter", quantity=2, key="T", name="Test cutter", source={"file": "Tool catalog"})
DRAWING = {"id": "D", "pages": ["Сталь 45 ГОСТ 1050-88\nМасса: 2 кг\nЗаготовка: Ø40×150 мм"],
           "name": "Учебная деталь.pdf", "sha256": "abc"}
OPERATION = dict(id="turn", title="Точение", number="010", origin="program")


class MemoryPlant:
    def __init__(self):
        self.machines = [deepcopy(MACHINE)]
        self.stock = [deepcopy(TOOL)]

    def all(self, kind):
        return deepcopy(self.machines if kind == "machine" else self.stock)

    def revision(self, kind):
        return 1


class MemoryWorkspace(Workspace):
    """Run the real workflow against a fictional drawing and a dictionary instead of SQLite."""

    def __init__(self):
        self.bundle = {"drawings": [deepcopy(DRAWING)], "files": [], "source_version": "a", "curated": {}}
        super().__init__(None, lambda: self.bundle, MemoryPlant())
        self.snapshot = {"steps": {}}

    def has_files(self, pid):
        return False

    def project_row(self, pid):
        return dict(id=pid, name="QA", created="a", updated="b", params=dict(parts=["D"], batch=10, variants={}))

    def state(self, pid, part):
        return deepcopy(self.snapshot)

    def save(self, pid, part, st):
        self.snapshot = deepcopy(st)

    def route(self, part):
        return {"operations": [deepcopy(OPERATION)]}

    def write(self, step, key, value):
        self.set_value("p", "D", step, key, value)

    def view(self, step, key):
        return next(f for f in self.step_view("p", "D", step)["fields"] if f["id"] == key)

    def fill(self):
        self.run_all("p")
        for step, items in ((4, dict(surface="A", z=1)), (6, dict(d=36, l=60, i=1, s=.2, v=60, n=300, t=1)),
                            (8, dict(tv=.4, a=5, tpz=8))):
            for key, value in items.items():
                self.write(step, "turn:" + key, value)
        self.review()
        assert not self.overview("p")["stats"]["release_draft"]
        return self

    def review(self):
        for step in range(1, 9):
            self.confirm("p", "D", step)


def sheet(data, n):
    with ZipFile(BytesIO(data)) as book:
        return book.read(f"xl/worksheets/sheet{n}.xml").decode()


def assert_incompatible(ws, reason):
    overview = ws.overview("p")
    assert overview["stats"]["release_draft"]
    assert overview["parts"][0]["steps"][2]["state"] == "recheck"
    assert overview["parts"][0]["steps"][6]["state"] == "recheck"
    assert reason in ws.view(3, "turn:choice")["plant_issue"]
    assert any(reason in t["text"] for t in ws.view(7, "turn:line")["blocker_targets"])
    assert "ЧЕРНОВИК" in sheet(summary_workbook(ws, "p"), 1)
    assert "требует повторной сверки" in sheet(part_workbook(ws, "p", "D"), 4)


class MachineEligibilityTests(unittest.TestCase):
    def test_review_does_not_restore_incompatible_choice_after_part_change(self):
        for key, value, reason in (("blank_d", 80, "Диаметр"), ("blank_l", 320, "Длина"), ("mass", 20, "Масса")):
            with self.subTest(key=key):
                ws = MemoryWorkspace().fill()
                ws.write(1, key, value)
                ws.review()
                assert_incompatible(ws, reason)

    def test_catalog_edit_checks_already_selected_machine_without_recomputing(self):
        cases = (({"max_length_mm": 100}, "Длина"), ({"max_mass_kg": 1}, "Масса"),
                 ({"kind": "milling"}, "Тип станка"), ({"quantity": 0}, "Выбранный станок"))
        for change, reason in cases:
            with self.subTest(change=change):
                ws = MemoryWorkspace().fill()
                ws._kit_plant.machines[0].update(change)
                assert_incompatible(ws, reason)
                ws.review()
                assert_incompatible(ws, reason)

    def test_reviewed_choice_is_independent_of_top_twelve_and_keeps_source(self):
        ws = MemoryWorkspace().fill()
        ws._kit_plant.machines += [{**MACHINE, "key": f"A{i}", "model": f"A{i:02}",
                                    "source": {"file": "Other catalog"}} for i in range(12)]
        ws.run_all("p")
        ws.review()
        choice = ws.view(3, "turn:choice")
        assert choice["value"] == "S" and choice["status"] == "confirmed"
        assert choice["source"] == MACHINE["source"]
        assert not choice.get("recheck") and not choice["plant_issue"]
        assert not ws.overview("p")["stats"]["release_draft"]
        ws.write(3, "turn:choice", "A0")
        ws.review()
        assert ws.view(3, "turn:choice")["source"] == {"file": "Other catalog"}
        assert "Other catalog" in sheet(part_workbook(ws, "p", "D"), 4)

    def test_unknown_capacity_remains_a_candidate_and_equal_capacity_is_accepted(self):
        ws = MemoryWorkspace()
        ws._kit_plant.machines[0].update(max_length_mm=150, max_diameter_mm=40, max_mass_kg=None)
        ws.fill()
        assert ws.view(3, "turn:choice")["options"][0]["envelope_check"] == "dimensions_pass"

    def test_stale_machine_proposal_cannot_be_accepted(self):
        ws = MemoryWorkspace().fill()
        ws._kit_plant.machines[0]["max_diameter_mm"] = 20
        with self.assertRaisesRegex(ValueError, "Диаметр"):
            ws.accept_proposal("p", "D", 3, "turn:choice")
        assert_incompatible(ws, "Диаметр")

    def test_explicit_mass_from_drawing_also_limits_initial_shortlist(self):
        ws = MemoryWorkspace()
        ws.bundle["drawings"][0]["pages"][0] = DRAWING["pages"][0].replace("2 кг", "20 кг")
        ws.run_all("p")
        assert ws.view(1, "mass")["value"] == 20
        assert not ws.view(3, "turn:choice")["options"]


class NormSourceTests(unittest.TestCase):
    def test_ambiguous_norm_is_not_imported_as_verified_time(self):
        from backend.ai_draft import norm_candidate, norm_quote

        cases = ("Тв: 0,4 мин или 1,5 мин.", "Тв: 0,4 мин. или 1,5 мин.",
                 "Тв: 0,4 мин. ± 0,1 мин.", "Тв: 0,4 мин. / дет.",
                 "Тв: 0,4 мин. до 1,5 мин.", "Тв: 0,4 мин. либо 1,5 мин.",
                 "Тв: 0,4 мин. … 1,5 мин.", "Тв: 0,4 мин. ...1,5 мин.",
                 "а: 5%. или 8%")
        for text in cases:
            with self.subTest(text=text):
                key, value, quote = ("tv", .4, "Тв: 0,4 мин") if text.startswith("Тв") else ("a", 5, "а: 5%")
                fid = "turn:" + key
                assert norm_candidate(fid, text) is None
                assert norm_quote(fid, value, quote, text) is None
                ws = MemoryWorkspace().fill()
                ws.write(8, fid, None)
                ws.write(8, "turn:norm_source", text)
                packet = ws.draft_packet("p", "D", 8)
                result = ws.apply_draft("p", "D", 8, {"estimates": [
                    {"field": fid, "value": value, "basis": quote}], "remarks": []}, None, packet["fingerprint"])
                assert not result["applied"]
                ws.confirm("p", "D", 8)
                assert ws.view(8, fid)["value"] is None
                assert ws.view(8, "turn:tsht")["value"] is None
                assert ws.overview("p")["stats"]["release_draft"]

    def test_period_does_not_prevent_importing_one_clear_value(self):
        from backend.ai_draft import norm_candidate

        for text in ("Тв: 0,4 мин.", "Тв: 0,4 мин. Следующая строка.", "Тв: 0,4 минуты."):
            with self.subTest(text=text):
                result = norm_candidate("turn:tv", text)
                assert result and result["value"] == .4


class RouteTitleTests(unittest.TestCase):
    def assert_current_title(self, ws, new_title):
        title = ws.view(2, "turn:title")
        assert title["value"] == new_title and title["label"] == "015"
        assert not title.get("recheck")
        assert "добавлено технологом" in title["source"]["section"]
        assert ws.step_view("p", "D", 2)["step"]["state"] == "confirmed"
        assert new_title in sheet(summary_workbook(ws, "p"), 1)
        assert new_title in sheet(part_workbook(ws, "p", "D"), 3)
        assert not ws.overview("p")["stats"]["release_draft"]

    def test_ui_operation_rename_has_one_title_in_both_exports(self):
        ws = MemoryWorkspace().fill()
        updated = {**OPERATION, "title": "Чистовое точение", "number": "015"}
        ws.set_ops("p", "D", [updated])
        ws.review()
        self.assert_current_title(ws, updated["title"])

    def test_review_repairs_older_saved_duplicate_title(self):
        ws = MemoryWorkspace().fill()
        updated = {**OPERATION, "title": "Чистовое точение", "number": "015"}
        # An older saved project may already have the new name in its list,
        # but the stale confirmed step field still contains the original name.
        ws.snapshot["steps"]["2"]["ops"] = [updated]
        ws.review()
        self.assert_current_title(ws, updated["title"])


class OperationKindTests(unittest.TestCase):
    def put_ops(self, ws, operations):
        from fastapi import FastAPI
        from fastapi.testclient import TestClient
        from unittest.mock import patch
        from backend import workspace_api

        app = FastAPI()
        app.include_router(workspace_api.router)
        with patch.object(workspace_api, "WS", ws), TestClient(app) as client:
            return client.put("/api/ws/projects/p/parts/D/operations", json={"operations": operations})

    def test_api_explicit_kind_enables_two_independent_turning_operations(self):
        ws = MemoryWorkspace().fill()
        new = dict(id="opnew", kind="turn", title="Точение второй поверхности", number="015")
        response = self.put_ops(ws, [OPERATION, new])
        assert response.status_code == 200
        view = response.json()
        assert [o["kind"] for o in view["operations"]] == ["turn", "turn"]
        assert {"turn", "control"} <= {k["key"] for k in view["operation_kinds"]}
        assert ws.view(3, "opnew:choice")["value"] == "S"
        assert ws.view(5, "opnew:choice")["value"] == "T"
        assert ws.view(4, "opnew:z")["value"] is None
        for key, value in (("l", 30), ("i", 1), ("s", .2), ("n", 300)):
            ws.write(6, "opnew:" + key, value)
        assert ws.view(8, "turn:to")["value"] == 1
        assert ws.view(8, "opnew:to")["value"] == .5
        assert ws.view(8, "opnew:to")["formula"] == "То = L·i / (n·S)"

    def test_api_rejects_missing_or_unknown_kind_for_new_operation_without_mutation(self):
        ws = MemoryWorkspace().fill()
        before = ws.state("p", "D")
        for extra in ({}, {"kind": "unknown"}, {"kind": None}):
            with self.subTest(extra=extra):
                response = self.put_ops(ws, [OPERATION, dict(id="opnew", title="Новое точение", **extra)])
                assert response.status_code == 422
                assert ws.state("p", "D") == before

    def test_legacy_custom_without_kind_can_still_be_loaded_and_saved_as_draft(self):
        ws = MemoryWorkspace().fill()
        legacy = dict(id="oplegacy", title="Старый переход", number="015", origin="user")
        ws.snapshot["steps"]["2"]["ops"] = [OPERATION, legacy]
        view = ws.step_view("p", "D", 2)
        assert view["operations"][1]["kind"] is None
        assert view["step"]["state"] == "questions"
        response = self.put_ops(ws, [{**OPERATION, "title": "Первое точение"}, {**legacy, "kind": None}])
        assert response.status_code == 200
        assert response.json()["operations"][1]["kind"] is None
        assert ws.overview("p")["stats"]["release_draft"]

    def test_switching_kind_clears_only_related_values(self):
        ws = MemoryWorkspace().fill()
        mill = {**MACHINE, "key": "M", "kind": "milling", "model": "Test mill"}
        ws._kit_plant.machines.append(mill)
        new = dict(id="opnew", kind="turn", title="Обработка второй поверхности", number="015")
        assert self.put_ops(ws, [OPERATION, new]).status_code == 200
        ws.write(4, "opnew:z", 1.5)
        ws.write(6, "opnew:n", 500)
        ws.write(8, "opnew:tv", .45)
        response = self.put_ops(ws, [OPERATION, {**new, "kind": "mill"}])
        assert response.status_code == 200
        assert response.json()["operations"][1]["id"] == "opnew"
        assert ws.view(3, "opnew:choice")["value"] == "M"
        assert ws.view(4, "opnew:z")["value"] is None
        assert ws.view(6, "opnew:n")["n_actual"] is None
        assert ws.view(8, "opnew:tv")["value"] is None
        assert ws.view(4, "turn:z")["value"] == 1
        assert ws.view(6, "turn:n")["n_actual"] == 300
        assert ws.view(8, "turn:tv")["value"] == .4

    def test_manual_control_has_no_machine_and_no_cutting_formula(self):
        ws = MemoryWorkspace().fill()
        new = dict(id="opcontrol", kind="control", title="Контроль поверхности", number="015")
        response = self.put_ops(ws, [OPERATION, new])
        assert response.status_code == 200
        assert ws.view(3, "opcontrol:choice")["kind"] == "text"
        assert not [f for f in ws.step_view("p", "D", 6)["fields"] if f["op"] == "opcontrol"]
        assert ws.view(8, "opcontrol:to")["formula"] is None


class ReplacingWorkspace(MemoryWorkspace):
    def __init__(self, replacement_pages=None):
        super().__init__()
        self.replacement_pages = replacement_pages or ["Новая учебная деталь\nМасса: 2 кг\nЗаготовка: Ø40×150 мм"]
        self.bundle["files"] = [{"id": "D", "name": DRAWING["name"], "role": "Чертёж"}]

    def files_dir(self, pid):
        ws = self

        class SyntheticFile:
            def mkdir(self, **kw):
                pass

            def __truediv__(self, path):
                assert path == DRAWING["name"]
                return self

            def is_file(self):
                return True

            def read_bytes(self):
                return b"%PDF old drawing"

            def write_bytes(self, content):
                assert content == b"%PDF replacement drawing"
                replacement = deepcopy(ws.bundle)
                d = replacement["drawings"][0]
                d.update(pages=ws.replacement_pages, sha256="new")
                ws.bundle = replacement

        return SyntheticFile()

    def touch_project(self, pid):
        pass

class DrawingReplacementTests(unittest.TestCase):
    def test_confirmed_material_from_old_pdf_cannot_verify_a_replacement_with_no_material(self):
        ws = ReplacingWorkspace().fill()
        assert ws.view(1, "material")["status"] == "confirmed"
        result = ws.add_files("p", [(DRAWING["name"], b"%PDF replacement drawing")])
        assert result["saved"] == [DRAWING["name"]]
        for field, value in (("mass", 2.01), ("blank_d", 40.1), ("blank_l", 150.1)):
            ws.write(1, field, value)
        ws.review()
        old_material = ws.view(1, "material")
        assert old_material["value"] == "Сталь 45 ГОСТ 1050-88"
        assert old_material["recheck"] and old_material["provisional"]
        assert ws.overview("p")["stats"]["release_draft"]
        assert ws.view(1, "blank_type")["recheck"]
        assert old_material["source"]["file"] is None
        ws.write(1, "material", "Сталь 20 ГОСТ 1050-88")
        ws.write(1, "blank_type", "Круглый прокат")
        ws.review()
        assert ws.view(1, "material")["value"] == "Сталь 20 ГОСТ 1050-88"
        assert not ws.view(1, "material").get("recheck")
        assert not ws.overview("p")["stats"]["release_draft"]


    def test_replacement_refreshes_blank_type_options_and_clears_the_old_source_links(self):
        ws = ReplacingWorkspace(["Сталь 20 ГОСТ 1050-88\nМасса: 2 кг\nЗаготовка: Ø40×150 мм"]).fill()
        ws.add_files("p", [(DRAWING["name"], b"%PDF replacement drawing")])
        proposed = "Круглый прокат: Сталь 20 ГОСТ 1050-88"
        old = ws.view(1, "blank_type")
        assert old["recheck"] and proposed in old["options"]
        for key in ("material", "blank_type", "mass", "blank_d", "blank_l"):
            f = ws.view(1, key)
            assert f["source"]["file"] is None and f["source"]["file_id"] is None
            assert "Предыдущая версия" in f["source"]["section"]
        ws.write(1, "blank_type", None)
        current = ws.view(1, "blank_type")
        assert current["value"] == proposed
        assert current["status"] == "auto" and not current.get("recheck")
        assert current["source"]["file"] == DRAWING["name"]


class SkippedNormTests(unittest.TestCase):
    def test_skip_removes_a_saved_norm_and_recomputes_dependent_totals(self):
        for key, tsht in (("tv", None), ("a", None), ("tpz", 1.47)):
            with self.subTest(norm=key):
                ws = MemoryWorkspace().fill()
                reason = "На карте нет проверенного значения"
                ws.skip("p", "D", 8, "turn:" + key, reason)
                ws.confirm("p", "D", 8)
                skipped = ws.view(8, "turn:" + key)
                assert skipped["value"] is None and skipped["status"] == "skipped"
                assert skipped["reason"] == reason
                assert ws.view(8, "turn:tsht")["value"] == tsht
                assert ws.view(8, "turn:tshtk")["value"] is None
                overview = ws.overview("p")
                assert not overview["stats"]["confirmed_ops"]
                assert overview["stats"]["release_draft"]
                assert any(p["field"] == "turn:" + key and p["text"] == reason for p in overview["problems"])

    def test_skipped_norm_can_be_replaced_by_a_sourced_zero(self):
        ws = MemoryWorkspace().fill()
        ws.skip("p", "D", 8, "turn:tpz", "Нет замера")
        ws.write(8, "turn:tpz", 0)
        ws.review()
        assert ws.view(8, "turn:tpz")["value"] == 0
        assert ws.view(8, "turn:tshtk")["value"] == 1.47
        assert not ws.overview("p")["stats"]["release_draft"]


class MachineIdentityTests(unittest.TestCase):
    def assert_machine_in_exports(self, ws, model, obsolete):
        assert model in sheet(summary_workbook(ws, "p"), 1)
        assert obsolete not in sheet(summary_workbook(ws, "p"), 1)
        detail = part_workbook(ws, "p", "D")
        assert model in sheet(detail, 4)
        assert model in sheet(detail, 8)
        assert obsolete not in sheet(detail, 8)

    def test_selected_model_rename_requires_review_and_displays_consistent_model(self):
        ws = MemoryWorkspace().fill()
        ws._kit_plant.machines[0].update(model="Corrected-230")
        overview = ws.overview("p")
        assert overview["stats"]["release_draft"]
        assert [overview["parts"][0]["steps"][i]["state"] for i in (2, 6)] == ["recheck", "recheck"]
        assert ws.view(7, "turn:line")["parts"]["machine"]["model"] == "Corrected-230"
        self.assert_machine_in_exports(ws, "Corrected-230", "Small")
        ws.compute("p", "D", 3)
        assert ws.view(3, "turn:choice")["status"] == "edited"
        assert ws.step_view("p", "D", 3)["step"]["state"] == "computed"
        assert ws.overview("p")["stats"]["release_draft"]
        ws.review()
        assert not ws.overview("p")["stats"]["release_draft"]
        self.assert_machine_in_exports(ws, "Corrected-230", "Small")

    def test_legacy_snapshot_can_notice_rename_of_selected_machine(self):
        ws = MemoryWorkspace().fill()
        ws.snapshot["steps"]["3"]["fields"]["turn:choice"].pop("machine_identity", None)
        ws._kit_plant.machines[0].update(name="Renamed")
        assert ws.overview("p")["stats"]["release_draft"]
        assert ws.view(7, "turn:line")["parts"]["machine"]["name"] == "Renamed"

    def test_rename_of_other_machine_does_not_invalidate_review(self):
        ws = MemoryWorkspace().fill()
        ws._kit_plant.machines.append({**MACHINE, "key": "other", "model": "Renamed alternative"})
        assert not ws.overview("p")["stats"]["release_draft"]
        assert ws.view(3, "turn:choice")["value"] == "S"


class ReopenReviewTests(unittest.TestCase):
    def test_explicit_recompute_after_earlier_change_reopens_manual_review(self):
        from fastapi import FastAPI
        from fastapi.testclient import TestClient
        from unittest.mock import patch
        from backend import workspace_api

        ws = MemoryWorkspace().fill()
        app = FastAPI()
        app.include_router(workspace_api.router)
        base = "/api/ws/projects/p/parts/D/steps"
        with patch.object(workspace_api, "WS", ws), TestClient(app) as client:
            response = client.post(base + "/1/value", json={"field": "mass", "value": 3})
            assert response.status_code == 200
            assert client.post(base + "/1/confirm", json={}).status_code == 200
            assert client.get(base + "/2").json()["step"]["state"] == "recheck"
            # Ordinary background updates still invalidate the old date.
            assert client.get(base + "/8").json()["step"]["state"] == "recheck"
            for step in (2, 3, 4, 5, 6, 7, 8):
                r = client.post(f"{base}/{step}/compute")
                assert r.status_code == 200
                assert r.json()["step"]["state"] == "computed"
                assert r.json()["step"]["confirmed_at"] is None
                r = client.post(f"{base}/{step}/confirm", json={})
                assert r.status_code == 200
                assert r.json()["step"]["state"] == "confirmed"
            assert not client.get("/api/ws/projects/p").json()["stats"]["release_draft"]

    def test_explicit_recompute_does_not_clear_a_real_catalog_conflict(self):
        ws = MemoryWorkspace().fill()
        ws.write(1, "blank_d", 80)
        ws.confirm("p", "D", 1)
        ws.compute("p", "D", 3, reopen_review=True)
        assert_incompatible(ws, "Диаметр")


class UnresolvedGeometryTests(unittest.TestCase):
    def test_conflicting_drawing_values_stay_open_after_skip(self):
        cases = (("mass", "Масса: 15 кг", 2), ("blank_d", "Диаметр заготовки: 80 мм", 40),
                 ("blank_l", "Длина заготовки: 350 мм", 150))
        for key, line, checked_value in cases:
            with self.subTest(field=key):
                ws = MemoryWorkspace()
                drawing = ws.bundle["drawings"][0]
                drawing["geometry_pages"] = [drawing["pages"][0] + "\n" + line]
                ws.run_all("p")
                assert ws.view(1, key)["value"] is None
                ws.skip("p", "D", 1, key, "")
                for n, items in ((4, dict(surface="A", z=1)), (6, dict(d=36, l=60, i=1, s=.2, v=60, n=300, t=1)),
                                 (8, dict(tv=.4, a=5, tpz=8))):
                    for suffix, value in items.items():
                        ws.write(n, "turn:" + suffix, value)
                ws.review()
                overview = ws.overview("p")
                assert overview["stats"]["release_draft"]
                assert ws.view(1, key)["status"] == "skipped"
                assert any(p["field"] == key and any(word in p["text"] for word in ("разн", "противореч"))
                           for p in overview["problems"])
                ws.write(1, key, checked_value)
                ws.review()
                assert not ws.overview("p")["stats"]["release_draft"]

    def test_zero_mass_does_not_replace_a_positive_recorded_mass(self):
        ws = MemoryWorkspace().fill()
        with self.assertRaisesRegex(ValueError, "Масса"):
            ws.write(1, "mass", 0)
        assert ws.view(1, "mass")["value"] == 2
        ws.write(4, "turn:z", 0)
        assert ws.view(4, "turn:z")["value"] == 0

    def test_zero_mass_left_by_an_older_version_does_not_pass_review(self):
        ws = MemoryWorkspace().fill()
        ws.snapshot["steps"]["1"]["fields"]["mass"]["value"] = 0
        assert ws.overview("p")["stats"]["release_draft"]
        assert any(p["field"] == "mass" for p in ws.overview("p")["problems"])


class ThreadMatchingTests(unittest.TestCase):
    def test_numeric_thread_pairs_do_not_confuse_punctuation_or_pitch(self):
        from backend.workspace import drawing_facts

        ws = MemoryWorkspace()
        stock = [
            {"key": "wrong-diameter", "kind": "tap", "name": "Метчик М6", "quantity": 1},
            {"key": "right-dot", "kind": "tap", "name": "Метчик М18x1.50", "quantity": 1},
            {"key": "right-comma", "kind": "tap", "name": "Метчик M18×1,5", "quantity": 1},
            {"key": "wrong-pitch", "kind": "tap", "name": "Метчик М18х1,25", "quantity": 1},
            {"key": "pitch-absent", "kind": "tap", "name": "Метчик М18", "quantity": 1},
            {"key": "larger-diameter", "kind": "tap", "name": "Метчик М180×1,5", "quantity": 1},
            {"key": "out-of-stock", "kind": "tap", "name": "Метчик М18х1,5", "quantity": 0},
        ]
        for text in ("М18×1,5-6Н", "M18x1,5-6H", "M18x1.5-6H", "М18 Х 1,50 – 6Н"):
            with self.subTest(drawing=text):
                facts = drawing_facts({"pages": [text]})
                assert facts["threads"] == ["18х1,5"]
                assert {r["key"] for r in ws.tool_candidates("thread", facts, stock_rows=stock)} == {
                    "right-dot", "right-comma"}
        facts = drawing_facts({"pages": ["M18-6H"]})
        choices = ws.tool_candidates("thread", facts, stock_rows=stock)
        assert {r["key"] for r in choices} == {"right-dot", "right-comma", "wrong-pitch", "pitch-absent"}
        assert all(r["compatibility"] == "conditional" for r in choices)
