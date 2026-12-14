"""Round-trip synthetic vector PDF → upload → compute, without external OCR."""
import re
import unittest
from hashlib import sha256
from io import BytesIO
from pathlib import Path
from tempfile import TemporaryDirectory
from types import SimpleNamespace
from unittest.mock import Mock, patch

from fastapi.testclient import TestClient
from PIL import Image, ImageDraw
from pypdf import PdfReader, PdfWriter
from pypdf.generic import DecodedStreamObject, NameObject

from backend import drawing_vision, main, plant_api, sources, workspace_api
from backend.plant_store import PlantStore
from backend.workspace import Workspace

DEMO = Path(__file__).resolve().parents[1] / "demo" / "TechnoAI-demo-shaft.pdf"
DRAW = [(40, 510, 'Наружный диаметр:'), (40, 480, 'Общая длина:'), (155, 510, '40,5 мм'), (155, 480, '60 мм')]


def make_pdf(*pages, rotate=0, transform="", overlay=""):
    # Reuse the demo's embedded Cyrillic font; no system fonts or third-party PDF writer required.
    template = PdfReader(DEMO)
    font = template.pages[0]['/Resources']['/Font']['/F3+0']
    cmap = {chr(int(code, 16)): int(char, 16)
            for char, code in re.findall(rb'<([0-9A-F]{2})> <([0-9A-F]{4})>', font['/ToUnicode'].get_data())}
    writer = PdfWriter()
    for runs in pages:
        page = writer.add_page(template.pages[0])
        if rotate:
            page.rotate(rotate)
        entries = [transform]
        for x, y, text, *mode in runs:
            encoded = bytes(cmap[c] for c in text).hex()
            entries.append(f"q BT /F3+0 12 Tf {mode[0] if mode else 0} Tr 1 0 0 1 {x} {y} Tm <{encoded}> Tj ET Q")
        entries.append(overlay)
        stream = DecodedStreamObject()
        stream.set_data('\n'.join(entries).encode('ascii'))
        page[NameObject('/Contents')] = writer._add_object(stream)
    out = BytesIO()
    writer.write(out)
    return out.getvalue()


def read_fields(pdf, optical=None, warnings=None, inspect=None):
    with TemporaryDirectory(prefix="technoai-vector-") as name:
        db = Path(name) / "qa.sqlite3"
        def empty_bundle():
            return sources.bundle_of(Path(name) / "empty")
        plant = PlantStore(db, empty_bundle)
        ws = Workspace(db, empty_bundle, plant)
        with (patch.object(plant_api, "STORE", plant), patch.object(workspace_api, "WS", ws),
              TestClient(main.app, base_url="http://127.0.0.1") as client):
            r = client.post("/api/ws/projects/upload", data={"name": "QA"},
                            files={"files": ("учебный.pdf", pdf, "application/pdf")})
            r.raise_for_status()
            body = r.json()
            step = f"/api/ws/projects/{body['project']['id']}/parts/{body['parts'][0]['id']}/steps/1"
            if warnings is not None:
                project_files = client.get(f"/api/ws/projects/{body['project']['id']}/files")
                project_files.raise_for_status()
                warnings.extend(project_files.json()["warnings"])
            if optical:
                mock = drawing_vision._result({"fields": optical, "warnings": []}, 1, 1, sha256(pdf).hexdigest())
                with patch.object(drawing_vision, "extract", return_value=(mock, "offline")):
                    r = client.post(step.removesuffix("/steps/1") + "/drawing-vision",
                                    json={"allow_external": True})
                    r.raise_for_status()
            r = client.post(step + "/compute")
            r.raise_for_status()
            fields = {f["id"]: f for f in r.json()["fields"]}
            if inspect is not None:
                inspect(client, step)
            return fields


class VectorPdfTests(unittest.TestCase):
    def test_column_major_drawing_and_page_provenance(self):
        for rows in (DRAW, DRAW[2:] + DRAW[:2]):
            with self.subTest(first=rows[0][2]):
                fields = read_fields(make_pdf([], rows))
                self.assertEqual(fields["part_d"]["value"], 40.5)
                self.assertEqual(fields["part_l"]["value"], 60)
                self.assertEqual(fields["part_d"]["status"], "auto")
                self.assertEqual(fields["part_d"]["source"]["page"], 2)
                self.assertEqual(fields["part_d"]["source"]["excerpt"], "Наружный диаметр: 40,5 мм")
                self.assertIsNone(fields["blank_d"]["value"])
                self.assertIsNone(fields["blank_l"]["value"])
                self.assertIsNone(fields["mass"]["value"])

    def test_no_invisible_or_unrelated_mass(self):
        for rows in (
            [(40, 510, "Масса:"), (600, 510, "500 г")],
            [(40, 510, "Масса: 500 г", 3)],
            [(40, 510, "Масса:"), (90, 510, "500 г", 3)],
            [(40, 510, "Масса:"), (90, 503, "500 г")],
            [(40, 510, "Масса:"), (90, 510, "500 г"), (140, 510, "400 г")],
            [(40, 510, "Масса:"), (90, 510, "500")],
            [(40, 510, "Масса: 500 г"), (40, 480, "Масса: 800 г")],
            [(40, 710, "Масса: 500 г")],
        ):
            with self.subTest(rows=rows):
                self.assertIsNone(read_fields(make_pdf(rows))["mass"]["value"])

    def test_masked_digits_or_whole_row_are_not_evidence(self):
        rows = [(40, 510, "Масса: 500 г"), (40, 480, "Общая длина: 60 мм")]
        for overlay in (
            "q 1 g 35 500 100 25 re f Q",  # white cover
            "q 0 g 35 500 100 25 re f Q",  # black cover
            "q 1 g 89 508 6 13 re f Q",  # a single missing zero
        ):
            with self.subTest(overlay=overlay):
                fields = read_fields(make_pdf(rows, overlay=overlay))
                self.assertIsNone(fields["mass"]["value"])
                self.assertEqual(fields["part_l"]["value"], 60)
        # Background drawn before the text and a non-covering outline after it.
        fields = read_fields(make_pdf(rows, transform="q 1 g 35 500 100 25 re f Q",
                                      overlay="q 0 G 35 500 100 25 re S Q", rotate=90))
        self.assertEqual(fields["mass"]["value"], .5)

    def test_two_columns_keep_units_and_conflicts(self):
        entries = [(40, 510, "Масса:"), (390, 510, "Общая длина:"),
                   (480, 510, "150 мм"), (90, 510, "400 г")]
        fields = read_fields(make_pdf(entries))
        self.assertEqual(fields["mass"]["value"], 0.4)
        self.assertEqual(fields["part_l"]["value"], 150)
        other = read_fields(make_pdf(entries, [(40, 510, "Масса: 800 г")]))
        self.assertIsNone(other["mass"]["value"])
        self.assertIn("несколько", other["mass"]["reason"])

    def test_nearby_complete_columns_do_not_erase_a_visible_conflict(self):
        for x in (125, 175, 240):
            with self.subTest(x=x):
                rows = [(40, 510, "Масса: 500 г"), (40, 480, "Масса: 15 кг"),
                        (40, 420, "Сталь 45 ГОСТ 1050-88"), (x, 480, "Наружный диаметр: 600 мм")]
                fields = read_fields(make_pdf(rows))
                self.assertIsNone(fields["mass"]["value"])
                self.assertIn("несколько", fields["mass"]["reason"])
                self.assertEqual(fields["part_d"]["value"], 600)
                self.assertEqual(fields["part_d"]["source"]["excerpt"], "Наружный диаметр: 600 мм")

    def test_crowded_cell_can_veto_but_never_supply_a_value(self):
        independent = [(40, 510, "Масса: 500 г"), (40, 420, "Общая длина: 60 мм")]
        for x_mass, x_other in ((40, 175), (120, 40)):
            for neighbour in ("A1", "17 кг"):
                with self.subTest(x_mass=x_mass, neighbour=neighbour):
                    crowded = [(x_mass, 480, "Масса: 15 кг"), (x_other, 480, neighbour)]
                    rows = [independent[0], crowded[0], independent[1], crowded[1]]
                    fields = read_fields(make_pdf(rows))
                    self.assertIsNone(fields["mass"]["value"])
                    self.assertTrue(fields["mass"]["source_conflict"])
                    self.assertEqual(fields["part_l"]["value"], 60)
                    self.assertIsNone(read_fields(make_pdf(crowded))["mass"]["value"])
        for repeated in ((40, 480, "Масса: 0,5 кг"), (40, 480, "Масса: 15 кг", 3)):
            with self.subTest(repeated=repeated):
                rows = [*independent, repeated, (175, 480, "A1")]
                fields = read_fields(make_pdf(rows))
                self.assertEqual(fields["mass"]["value"], .5)
                self.assertEqual(fields["mass"]["source"]["excerpt"], "Масса: 500 г")

    def test_page_and_drawing_rotation(self):
        for options in ({"rotate": 90}, {"transform": "0 1 -1 0 620 0 cm"},
                        {"transform": "-1 0 0 -1 600 580 cm"}, {"transform": "0 -1 1 0 0 580 cm"}):
            with self.subTest(**options):
                fields = read_fields(make_pdf(DRAW, **options))
                self.assertEqual(fields["part_d"]["value"], 40.5)
                self.assertEqual(fields["part_l"]["value"], 60)

    def test_surname_does_not_establish_a_mass_or_a_unit(self):
        for mode in (0, 3):
            with self.subTest(mode=mode):
                rows = [(40, 510, "7,39 Сидоров М.", mode)]
                self.assertIsNone(read_fields(make_pdf(rows))["mass"]["value"])
                fields = read_fields(make_pdf(rows, [(40, 510, "Масса: 500 г")]))
                self.assertEqual(fields["mass"]["value"], .5)
                self.assertEqual(fields["mass"]["source"]["page"], 2)

    def test_only_a_visible_unambiguous_material_reaches_step_one(self):
        value = "Сталь 45 ГОСТ 1050-88"
        hidden = [(40, 510, value, 3)]
        visible = [(40, 510, "Материал: Сталь 35 ГОСТ 1050-88")]
        self.assertIsNone(read_fields(make_pdf(hidden))["material"]["value"])
        covered = make_pdf([(40, 510, value)], overlay="q 1 g 35 500 260 30 re f Q")
        self.assertIsNone(read_fields(covered)["material"]["value"])
        fields = read_fields(make_pdf(hidden, visible))
        self.assertEqual(fields["material"]["value"], "Сталь 35 ГОСТ 1050-88")
        self.assertEqual(fields["material"]["source"]["page"], 2)
        optical = [dict(kind="material", label="Материал", value=value, evidence=value,
                        unit="", page=1, confidence="clear")]
        conflicting = make_pdf([(40, 510, value)], visible)
        self.assertIsNone(read_fields(conflicting, optical)["material"]["value"])
        scanned = read_fields(make_pdf([]), optical)
        self.assertEqual(scanned["material"]["value"], value)
        self.assertEqual(scanned["material"]["status"], "agent")
        explicit = read_fields(make_pdf(visible), optical)
        self.assertEqual(explicit["material"]["value"], "Сталь 35 ГОСТ 1050-88")
        self.assertEqual(explicit["material"]["status"], "auto")

    def test_table_units_in_same_row_can_precede_the_value(self):
        rows = [(40, 510, "Масса, г"), (40, 480, "Общая длина, мм"), (40, 450, "Наружный диаметр, мм"),
                (120, 510, "500"), (170, 480, "60"), (193, 450, "40,5")]
        fields = read_fields(make_pdf([], rows))
        for key, value, excerpt in (("mass", .5, "Масса, г 500"), ("part_l", 60, "Общая длина, мм 60"),
                                    ("part_d", 40.5, "Наружный диаметр, мм 40,5")):
            with self.subTest(key=key):
                self.assertEqual(fields[key]["value"], value)
                self.assertEqual(fields[key]["source"]["page"], 2)
                self.assertEqual(fields[key]["source"]["excerpt"], excerpt)
        explicit = read_fields(make_pdf([(40, 510, "Масса (кг)"), (120, 510, "0,75")]))
        self.assertEqual(explicit["mass"]["value"], .75)
        self.assertIsNone(explicit["blank_d"]["value"])
        conflict = read_fields(make_pdf(rows, [(40, 510, "Масса: 700 г")]))
        self.assertIsNone(conflict["mass"]["value"])
        self.assertIn("несколько", conflict["mass"]["reason"])

    def test_table_header_does_not_grant_units_to_an_arbitrary_number(self):
        label = (40, 510, "Масса, кг")
        value = (120, 510, "0,75")
        for rows in (
            [label, (120, 495, "0,75")],  # different row
            [label, (560, 510, "0,75")],  # remote column
            [label, value, (170, 510, "0,50")],  # two values
            [label, value, (520, 510, "0,50")],  # two distant variants
            [label, (120, 510, "0,75-0,85")],
            [label, (120, 510, "0,75 г")],  # inconsistent suffix
            [label, (120, 510, "0,75", 3)],
            [(40, 510, "Масса"), value],
            [(40, 510, "Масса, см"), value],
            [(40, 510, "Масса, мм"), value],
            [(40, 510, "Масса заготовки, кг"), (175, 510, "0,75")],
            [(40, 510, "Общая длина, кг"), (175, 510, "0,75")],
        ):
            with self.subTest(rows=rows):
                fields = read_fields(make_pdf(rows))
                self.assertIsNone(fields["mass"]["value"])
                self.assertIsNone(fields.get("part_l", {}).get("value"))

    def test_dense_sheet_does_not_restore_hidden_text(self):
        # A dense synthetic page: 160 rows in a small typeface, over 20 000 glyphs.
        dense = [(40, 2750, "Масса: 500 г", 3)]
        dense.extend((30, 2650 - i * 15, f"{i:04d} " + "A" * 130) for i in range(160))
        writer = PdfWriter()
        writer.add_page(PdfReader(BytesIO(make_pdf([(40, 510, "Общая длина: 60 мм")]))).pages[0])
        writer.add_page(PdfReader(BytesIO(make_pdf(dense, transform=".2 0 0 .2 0 0 cm"))).pages[0])
        out = BytesIO()
        writer.write(out)
        warnings = []
        fields = read_fields(out.getvalue(), warnings=warnings)
        self.assertIsNone(fields["mass"]["value"])
        self.assertEqual(fields["part_l"]["value"], 60)
        self.assertTrue(any("лист 2" in w.casefold() and "20000" in w for w in warnings))

    def test_dense_sheet_with_separate_mass_label_blocks_skip_but_accepts_review(self):
        main_sheet = [(40, 510, "Масса: 2 кг"), (40, 480, "Общая длина: 60 мм")]
        alt = [(40, 550, "Масса:"), (40, 540, "A1"), (125, 550, "15 кг")]
        for n in (25, 160):
            with self.subTest(rows=n):
                filler = [(30, 2650 - i * 15, f"{i:04d} " + "A" * 130) for i in range(n)]
                writer = PdfWriter()
                writer.add_page(PdfReader(BytesIO(make_pdf(main_sheet))).pages[0])
                crowded = writer.add_page(PdfReader(BytesIO(make_pdf(alt))).pages[0])
                crowded.merge_page(PdfReader(BytesIO(make_pdf(filler, transform=".2 0 0 .2 0 0 cm"))).pages[0])
                out = BytesIO()
                writer.write(out)
                warnings = []

                def verify_review(client, step):
                    def action(suffix, **body):
                        response = client.post(step + suffix, json=body)
                        response.raise_for_status()
                        return {f["id"]: f for f in response.json()["fields"]}

                    self.assertTrue(action("/skip", field="mass")["mass"]["source_conflict"])
                    self.assertNotEqual(action("/confirm", fields=["mass"])["mass"]["status"], "confirmed")
                    self.assertEqual(action("/value", field="mass", value=15, note="Сверено по листу 2")["mass"]["value"], 15)
                    self.assertEqual(action("/confirm", fields=["mass"])["mass"]["status"], "confirmed")

                fields = read_fields(out.getvalue(), warnings=warnings, inspect=verify_review)
                self.assertIsNone(fields["mass"]["value"])
                self.assertTrue(fields["mass"]["source_conflict"])
                self.assertEqual(fields["part_l"]["value"], 60)
                self.assertEqual(bool(warnings), n == 160)
                if n == 160:
                    self.assertIn("не удалось сверить", fields["mass"]["reason"])

    def test_one_unreadable_sheet_does_not_discard_other_checked_pages(self):
        from backend import vector_pdf

        page_text = vector_pdf._page_text

        def unavailable(api, page, raw, normalize):
            if "120 мм" in raw:
                raise ValueError("synthetic renderer failure")
            return page_text(api, page, raw, normalize)

        pdf = make_pdf(DRAW, [(40, 510, "Общая длина: 120 мм"), (40, 480, "Масса: 500 г", 3)])
        warnings = []
        with patch.object(vector_pdf, "_page_text", unavailable):
            fields = read_fields(pdf, warnings=warnings)
        self.assertIsNone(fields["mass"]["value"])
        self.assertEqual(fields["part_d"]["value"], 40.5)
        self.assertIsNone(fields["part_l"]["value"])  # Unverified conflicting 120 mm.
        self.assertTrue(any("лист 2" in w.casefold() for w in warnings))

    def test_scanned_page_still_uses_only_opt_in_ocr(self):
        image = Image.new("RGB", (200, 80), "white")
        ImageDraw.Draw(image).text((4, 10), "D40", fill="black")
        out = BytesIO()
        image.save(out, format="PDF")
        with patch.object(drawing_vision.openai_agent, "client") as external:
            self.assertIsNone(read_fields(out.getvalue())["mass"]["value"])
            external.assert_not_called()
        provider = Mock()
        message = SimpleNamespace(content='{"fields":[],"warnings":[]}')
        provider.chat.completions.create.return_value = SimpleNamespace(
            choices=[SimpleNamespace(message=message, finish_reason="stop")], model="offline")
        with TemporaryDirectory(prefix="technoai-scan-") as name:
            path = Path(name) / "scan.pdf"
            path.write_bytes(out.getvalue())
            with patch.object(drawing_vision.openai_agent, "settings", return_value={"key": "", "model": "offline"}):
                result, model = drawing_vision.extract(path, _client=provider)
        self.assertEqual(model, "offline")
        self.assertEqual(result["status"], "needs_review")
        sent = provider.chat.completions.create.call_args.kwargs["messages"][1]["content"]
        self.assertIn('text layer: ""', sent[0]["text"])
        self.assertTrue(sent[1]["image_url"]["url"].startswith("data:image/jpeg;base64,"))

    def test_demo_text_and_no_text(self):
        fields = read_fields(DEMO.read_bytes())
        self.assertEqual(fields["part_d"]["value"], 40)
        self.assertEqual(fields["part_l"]["value"], 60)
        self.assertEqual(fields["mass"]["value"], .591876)
        empty = read_fields(make_pdf([]))
        self.assertIsNone(empty["mass"]["value"])
        self.assertIsNone(empty["blank_d"]["value"])


if __name__ == "__main__":
    unittest.main()
