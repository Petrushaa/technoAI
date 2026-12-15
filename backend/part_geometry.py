"""Literal PDF labels and conservative, auditable estimates for round parts."""
import math
import re
from decimal import Decimal

N = r"([0-9]{1,6}(?:[.,][0-9]{1,4})?)"
MM = r"\s*(?:мм|mm)"
MASS_LABEL = r"масса(?:\s+(?:готовой\s+)?детали)?"
MATERIAL = re.compile(r"(?:материал\s*[:=]\s*)?((?:Сталь\s+[\w.-]+|[ВС]Ч\s?\d+)\s+"
                      r"ГОСТ\s+\d{2,6}(?:[-–]\d{2}(?:\d{2})?)?)", re.I)
ROWS = {
    "mass": re.compile(MASS_LABEL + r"\s*[:=]\s*" + N + r"\s*(кг|kg|г|g)", re.I),
    "part_d": re.compile(r"(?:(?:наибольший|максимальный)\s+(?:наружный\s+)?|наружный\s+)диаметр(?:\s+(?:готовой\s+)?детали)?\s*[:=]\s*[ø⌀∅]?\s*" + N + MM, re.I),
    "part_l": re.compile(r"(?:общая|полная|габаритная)\s+длина(?:\s+(?:готовой\s+)?детали)?\s*[:=]\s*" + N + MM, re.I),
    "shape": re.compile(r"(?:форма(?:\s+(?:готовой\s+)?детали)?|геометрия(?:\s+детали)?)\s*[:=]\s*(сплошной цилиндр|постоянное круглое сечение|сложная геометрия|ступенчатый вал|полый цилиндр|труба)", re.I),
    "density": re.compile(r"плотность(?:\s+материала)?\s*[:=]\s*" + N + r"\s*(кг|kg)\s*/\s*(?:м|m)\s*(?:³|3|[＾^]3)", re.I),
    "blank_d": re.compile(r"диаметр\s+(?:круглой\s+)?заготовки\s*[:=]\s*[ø⌀∅]?\s*" + N + MM, re.I),
    "blank_l": re.compile(r"длина\s+заготовки\s*[:=]\s*" + N + MM, re.I),
    "stock_allowance_d": re.compile(r"суммарный\s+(?:запас|припуск)\s+на\s+диаметр\s*[:=]\s*" + N + MM, re.I),
    "stock_allowance_l": re.compile(r"суммарный\s+(?:запас|припуск)\s+по\s+длине\s*[:=]\s*" + N + MM, re.I),
}
PAIR = re.compile(r"(?:круглая\s+)?заготовка\s*[:=]\s*[ø⌀∅]\s*" + N + r"\s*[xх×✕]\s*" + N + MM, re.I)
COMPLEX = re.compile(r"\b(?:сквозн\w+\s+отверсти\w*|глух\w+\s+отверсти\w*|сверлен\w+\s+отверсти\w*|полый\s+(?:вал|цилиндр)|ступенчатый\s+вал|паз\w*\s+шпоночн\w*)\b", re.I)
SOLID = "Сплошной цилиндр"
OTHER = "Другая или неизвестная форма"
DENSITY_REF = "https://siderticino.it/en/steel-datasheets/c45/"


_UNIT = r"(?:кг|kg|г|g|мм|mm)"
TABLE_HEADER = re.compile(r"([а-яё ]{2,85}?)\s*(?:,\s*(" + _UNIT + r")|\(\s*(" + _UNIT + r")\s*\))", re.I)
_TABLE = re.compile(TABLE_HEADER.pattern + r"(?:\s*[:=]\s*|\s+)" + N, re.I)


def table_quantity(line):
    """Match the same strict labels with the unit in the row heading, not after the number."""
    match = _TABLE.fullmatch(line)
    if not match:
        return None
    label, unit, parens, value = match.groups()
    canonical = f"{label}: {value} {unit or parens}"
    if any(ROWS[key].fullmatch(canonical) for key in ("mass", "part_d", "part_l", "blank_d", "blank_l")):
        return canonical
    return None


def _num(raw):
    return float(Decimal(raw.replace(",", ".")))


def scan(pages, *, blocked=()):
    pool = {}
    complex_shape = False

    def add(key, value, page, line):
        pool.setdefault(key, {}).setdefault(value, {"value": value, "page": page, "evidence": line[:260]})

    for page, page_text in enumerate(pages, 1):
        for raw in page_text.splitlines():
            line = " ".join(raw.split()).strip(" .")
            complex_shape = complex_shape or bool(COMPLEX.search(line))
            pair = PAIR.fullmatch(line)
            if pair:
                for key, raw_value in zip(("blank_d", "blank_l"), pair.groups()):
                    if 0 < (value := _num(raw_value)) <= 50000:
                        add(key, value, page, line)
            # Keep the actual PDF wording as evidence; reorder only for validation.
            quantity = table_quantity(line) or line
            for key, regex in ROWS.items():
                m = regex.fullmatch(quantity)
                if not m:
                    continue
                if key == "shape":
                    add(key, SOLID if m[1].casefold() in ("сплошной цилиндр", "постоянное круглое сечение") else OTHER, page, line)
                    continue
                value = _num(m[1])
                if key == "mass" and m[2].casefold() in ("г", "g"):
                    value /= 1000
                if (value >= 0 if key.startswith("stock_allowance_") else value > 0) and value <= (1e7 if key == "mass" else 50000):
                    add(key, value, page, line)
    distinct = {k: next(iter(v.values())) for k, v in pool.items() if len(v) == 1}
    conflicts = {k for k, v in pool.items() if len(v) != 1} | set(blocked)
    for k in conflicts:
        distinct.pop(k, None)
    if complex_shape and distinct.get("shape", {}).get("value") == SOLID:
        distinct.pop("shape")
        conflicts.add("shape")
    return distinct, conflicts, complex_shape


def title_materials(drawing):
    """Recover whole PDF text objects, never split a glued standard by guessing its year.

    Stream order is evidence of a complete material literal, not of which numeric
    cell belongs to the mass heading. Bare numbers in this group remain unassigned.
    """
    found = []
    headings = []
    for page, tokens in enumerate(drawing.get("fragments", []), 1):
        for i, token in enumerate(tokens):
            if not re.fullmatch(r"Масса\s+Масштаб", token, re.I):
                continue
            group = []
            for text in tokens[i + 1:i + 33]:
                if re.match(r"(?:Инв\.|Копировал\b)", text, re.I):
                    break
                group.append(text)
            if not (any(re.fullmatch(r"Разраб\.?", t, re.I) for t in group)
                    and any(re.fullmatch(r"Пров\.?", t, re.I) for t in group)
                    and any(re.fullmatch(r"\d+\s*:\s*\d+", t) for t in group)):
                continue
            headings.append({"page": page, "evidence": token})
            for text in group:
                if match := MATERIAL.fullmatch(text):
                    found.append({"value": match[1], "page": page, "evidence": text})
    return found, headings


MASS_CELL_SECTION = "Основная надпись · графа «Масса»"
MASS_CELL_NOTE = ("Единица в ячейке не напечатана. В форме используются кг. "
                  "Это масса готовой детали, не заготовки.")
MASS_VARIANT_NOTE = ("Масса в основной надписи может относиться к другому исполнению. "
                     "Сверьте исполнение и введите массу выбранной детали по оригиналу.")


def printed_facts(drawing):
    """Keep title-cell readings separate from explicit quantities with printed units."""
    pages = drawing.get("geometry_pages", drawing["pages"])
    materials = {}
    mass_lines = []
    for page, text in enumerate(pages, 1):
        for raw in text.splitlines():
            line = " ".join(raw.split()).strip(" .")
            if match := MATERIAL.fullmatch(line):
                materials.setdefault(match[1].casefold(), (match[1], page, line))
            elif ROWS["mass"].fullmatch(table_quantity(line) or line):
                mass_lines.append(line)
    title, headings = title_materials(drawing)
    for reading in title:
        materials[reading["value"].casefold()] = (reading["value"], reading["page"], reading["evidence"])
    blocked = drawing.get("geometry_hold", ())
    material_conflict = len(materials) > 1 or "material" in blocked
    value, page, evidence = (next(iter(materials.values())) if len(materials) == 1 and not material_conflict
                             else (None, None, None))
    # Reuse the same unit conversion, numeric bounds and conflict checks as step 1.
    quantities, conflicts, _ = scan(mass_lines, blocked=blocked)
    mass = quantities.get("mass", {}).get("value")
    cell, review = None, None
    mass_source = headings[0] if len(headings) == 1 else None
    if headings:
        cells = drawing.get("title_mass_cells", [])
        if mass_source and len(cells) == 1 and cells[0]["page"] == mass_source["page"]:
            raw = cells[0]["literal"]
            reading = _num(raw) if re.fullmatch(N, raw) else None
            if reading and "mass" not in conflicts and mass in (None, reading):
                mass, cell = reading, cells[0]
                mass_source = {"page": cell["page"], "evidence": f"Масса: «{raw}»"}
            elif reading and mass is not None and mass != reading:
                conflicts.add("mass")
        if not cell:
            mass = None
            review = ("Значения массы в источниках расходятся. Сверьте исполнение и единицы по оригиналу."
                      if "mass" in conflicts else
                      "Не удалось однозначно связать число с графой «Масса» и выбранным исполнением. "
                      "Сверьте массу детали по оригиналу; это не масса заготовки.")
    return {"material": value, "material_page": page, "material_evidence": evidence,
            "material_conflict": material_conflict, "title_material": bool(title),
            "mass_kg": mass, "mass_cell": cell, "mass_review": review, "mass_review_source": mass_source}


def ocr_material(vision):
    """Use one unambiguous reading verbatim; do not infer a grade from a note."""
    hits = {}
    for f in vision.get("fields", []):
        page = f.get("page")
        if (f.get("kind") != "material" or f.get("confidence") != "clear"
                or type(page) is not int or not 1 <= page <= vision.get("pages_analyzed", 0)):
            continue
        value = " ".join(f.get("value", "").split())
        for line in f.get("evidence", "").splitlines():
            literal = re.sub(r"^материал\s*[:=]\s*", "", " ".join(line.split()), flags=re.I)
            if 1 <= len(value) <= 120 and value.casefold() == literal.casefold():
                hits.setdefault(value.casefold(), {"value": value, "page": page, "evidence": line[:260]})
    return next(iter(hits.values())) if len(hits) == 1 else None


_TITLE_MASS = re.compile(r"масса(?:\s*[:=]\s*|\s+)" + N, re.I)
_MASS_UNITS = {"kg": "кг", "кг": "кг", "g": "г", "г": "г"}


def _eskd_title_page(rows, page):
    """Require one coherent, legible group of title-block fields on the same page."""
    patterns = {
        "designation": r"[А-ЯЁA-Z0-9][А-ЯЁA-Z0-9.\- ]{2,51}",
        "name": r"[А-ЯЁ][А-ЯЁа-яё \-]{1,60}",
        "material": r"[А-ЯЁ][^\n]{1,95}\bГОСТ\s+\d+[-–]\d{2,4}",
        "scale": r"\d+\s*:\s*\d+",
    }
    prefixes = {"designation": "обозначение", "name": "наименование", "material": "материал", "scale": "масштаб"}
    found = {kind: set() for kind in patterns}
    for row in rows:
        kind = row.get("kind")
        if kind not in patterns or row.get("page") != page or row.get("confidence") != "clear":
            continue
        value = " ".join(row.get("value", "").split()).casefold()
        for line in row.get("evidence", "").splitlines():
            literal = " ".join(line.split()).casefold()
            literal = re.sub(r"^" + prefixes[kind] + r"(?:\s*:\s*|\s+)", "", literal)
            if value == literal and re.fullmatch(patterns[kind], value, re.I):
                found[kind].add(value)
    return all(len(values) == 1 for values in found.values())


def ocr_mass(vision):
    """Only accept matching literal evidence explicitly identifying the mass of the part."""
    candidates = {}
    rows = vision.get("fields", [])
    for f in rows:
        if f.get("kind") != "mass" or f.get("confidence") != "clear":
            continue
        page = f.get("page")
        if type(page) is not int or not 1 <= page <= vision.get("pages_analyzed", 0):
            continue
        evidence = f.get("evidence", "")
        for line in evidence.splitlines():
            literal = " ".join(line.split()).strip(" .")
            m = ROWS["mass"].fullmatch(literal)
            title_mass = (_TITLE_MASS.fullmatch(literal)
                          if m is None and f.get("label", "").casefold() in
                          {"масса", "масса в основной надписи ескд"} and _eskd_title_page(rows, page)
                          else None)
            raw = re.fullmatch(N + r"(?:\s*(кг|kg|г|g))?", f.get("value", "").strip(), re.I)
            if not raw:
                continue
            unit = _MASS_UNITS.get((f.get("unit") or raw[2] or "").strip().casefold())
            if not unit or (raw[2] and _MASS_UNITS.get(raw[2].casefold()) != unit):
                continue
            if (m and unit == _MASS_UNITS[m[2].casefold()] or title_mass and unit == "кг"):
                reading = (m or title_mass)[1]
                if _num(raw[1]) != _num(reading):
                    continue
                value = _num(reading) / (1000 if unit in ("г", "g") else 1)
                if 0 < value <= 1e7:
                    quote = line[:260] + (" · кг по графе «Масса» ЕСКД" if title_mass else "")
                    candidates.setdefault(value, {"value": value, "page": page, "evidence": quote})
    return (next(iter(candidates.values())) if len(candidates) == 1 else None), len(candidates) > 1


def steel_density(material):
    if re.fullmatch(r"(?:Сталь\s+45(?:\s+ГОСТ\s+1050(?:-\d+)?)?|C45(?:\s+1\.0503)?)", " ".join((material or "").split()), re.I):
        return 7850
    return None


def cylinder_mass(d_mm, length_mm, density):
    if not all(type(v) in (float, int) and math.isfinite(v) and 0 < v <= 50000
               for v in (d_mm, length_mm, density)):
        return None
    kilograms = density * math.pi * (d_mm / 1000) ** 2 * (length_mm / 1000) / 4
    return float(f"{kilograms:.6g}") if 0 < kilograms <= 1e7 else None
