"""Conservative, local recovery of labelled quantities from PDF text coordinates.

This does not measure graphics. Only full statements already supported by
part_geometry are eligible. Pypdf's original text and fragments stay untouched.
"""
from contextlib import closing
from ctypes import c_double, c_uint, c_void_p, cast
from math import isfinite, pi
import re
from threading import Lock
from typing import NamedTuple

from .part_geometry import MASS_LABEL, MATERIAL, N, PAIR, ROWS, TABLE_HEADER, printed_facts, scan, table_quantity

# PDFium is not thread-safe, including across documents and OCR rendering.
PDFIUM_LOCK = Lock()
_MAX_GLYPHS = 20_000
_LABEL = re.compile(r"масса|диаметр|длина|заготовк|запас|припуск|плотность|геометрия|форма", re.I)
_MASS_HEADING = re.compile(MASS_LABEL + r"\s*(?:[:=]|,\s*(?:кг|kg|г|g)|\(\s*(?:кг|kg|г|g)\s*\)\s*[:=]?)", re.I)


class Glyph(NamedTuple):
    direction: int
    baseline: float
    left: float
    right: float
    height: float
    text: str
    index: int


class _DensePage(ValueError):
    pass


def _fields(text):
    """Fields that could be filled by the complete statement on this line."""
    line = " ".join(text.split()).strip(" .")
    if MATERIAL.fullmatch(line):
        return ("material",)
    line = table_quantity(line) or line
    if ":" not in line and "=" not in line:
        return ()
    if PAIR.fullmatch(line):
        return ("blank_d", "blank_l")
    return tuple(key for key, row in ROWS.items() if row.fullmatch(line))


def _painted(api, layer, index):
    obj = api.FPDFText_GetTextObject(layer, index)
    if not obj:
        return False
    mode = api.FPDFTextObj_GetTextRenderMode(obj)
    # Modes 3 and 7 (invisible and clip-only) have no painted characters.
    colors = []
    if mode in (0, 2, 4, 6):
        colors.append(api.FPDFText_GetFillColor)
    if mode in (1, 2, 5, 6):
        colors.append(api.FPDFText_GetStrokeColor)
    r, g, b, alpha = c_uint(), c_uint(), c_uint(), c_uint()
    return any(fn(layer, index, r, g, b, alpha) and alpha.value and
               min(r.value, g.value, b.value) < 245 for fn in colors)


def _glyphs(api, layer, crop, count):
    x, y = c_double(), c_double()
    for i in range(count):
        char = chr(api.FPDFText_GetUnicode(layer, i))
        if char.isspace():
            continue
        angle = api.FPDFText_GetCharAngle(layer, i) / (pi / 2)
        if abs(angle - round(angle)) > 0.002 or not api.FPDFText_GetCharOrigin(layer, i, x, y):
            continue
        d = round(angle) % 4
        l, b, r, t = layer.get_charbox(i, loose=True)
        if not all(map(isfinite, (l, b, r, t, x.value, y.value))) or l >= r or b >= t:
            continue
        # Rotate each cardinal text direction into its own left-to-right frame.
        base = (y.value, x.value, -y.value, -x.value)[d]
        start, end = ((l, r), (-t, -b), (-r, -l), (b, t))[d]
        inside = crop[0] <= l and r <= crop[2] and crop[1] <= b and t <= crop[3]
        # Never fuse the two halves of a number across a rejected character.
        if not inside or not _painted(api, layer, i):
            char = "\ufffd"
        yield Glyph(d, base, start, end, r - l if d % 2 else t - b, char, i)


def _segments(row):
    """Split distant columns, preserve nearby whole fields and flag ambiguous neighbours."""
    adjacent, segment, indices = [], [], []

    def complete_fields():
        # "Масса: 500 г 400 г" is not a pair of labelled fields. Keep its
        # visible statement only for conflict checking, never for auto-fill.
        cells = [*adjacent, ("".join(segment), indices)]
        ambiguous = len(cells) > 1 and not all(_fields(text) for text, _ in cells)
        for text, offsets in cells:
            yield text, offsets, ambiguous

    previous = None
    for glyph in sorted(row, key=lambda g: g.left):
        if previous is not None:
            size = min(glyph.height, previous.height)
            gap = (glyph.left - previous.right) / size
            if gap > 8:
                yield from complete_fields()
                adjacent, segment, indices = [], [], []
            elif gap < -0.15:
                segment.append("\ufffd")
            elif gap > 0.17:
                # A wide gap can separate a heading and its value, but not
                # arbitrary parts of a number, a label or a suffix.
                complete = len(segment) <= 260 and _fields("".join(segment))
                wide = gap > 1.5 and previous.text not in ":=" and not TABLE_HEADER.fullmatch("".join(segment))
                if complete or wide or gap > 7:
                    adjacent.append(("".join(segment), indices))
                    segment, indices = [], []
                else:
                    segment.append(" ")
        segment.append(glyph.text)
        indices.append(glyph.index)
        previous = glyph
    if segment:
        yield from complete_fields()


def _checked_segments(row):
    for text, indices, ambiguous in _segments(row):
        # A table value has no unit of its own. Reject multiple executions,
        # including a second numeric column far to the right of this one.
        if len(indices) != len(row) and table_quantity(text):
            ambiguous = True
        yield text, indices, ambiguous


def _positioned(glyphs):
    row = []
    for glyph in sorted(glyphs):
        if row and (glyph.direction != row[0].direction or
                    glyph.baseline - row[0].baseline > 0.12 * min(row[0].height, glyph.height)):
            yield from _checked_segments(row)
            row = []
        row.append(glyph)
    yield from _checked_segments(row)


def _visible_rows(api, page, layer, rows):
    """Check that the candidate glyphs actually contribute ink to the final page.

    Compare two bounded grayscale previews. Only the private in-memory document
    is toggled, never the source file. A covered digit invalidates its whole row.
    """
    if not rows:
        return []
    from PIL import ImageChops

    if not hasattr(api, "FPDFPageObj_SetIsActive"):
        return [(line, blocked) for line, _, blocked in rows]  # Older PDFium: coordinates only.
    width, height = page.get_size()
    if not (0 < min(width, height) and isfinite(max(width, height))):
        return []
    objects = {}
    for _, indices, _ in rows:
        for i in indices:
            obj = api.FPDFText_GetTextObject(layer, i)
            if obj:
                objects[cast(obj, c_void_p).value] = obj

    opts = dict(scale=min(3, 2048 / max(width, height)), grayscale=True, draw_annots=True)
    with closing(page.render(**opts)) as visible:
        to_pixel = visible.get_posconv(page).to_bitmap
        toggled = []
        try:
            active = api.FPDF_BOOL()
            for obj in objects.values():
                if api.FPDFPageObj_GetIsActive(obj, active) and active.value:
                    if api.FPDFPageObj_SetIsActive(obj, False):
                        toggled.append(obj)
            with closing(page.render(**opts)) as background:
                mask = ImageChops.difference(visible.to_pil(), background.to_pil())
        finally:
            for obj in toggled:
                api.FPDFPageObj_SetIsActive(obj, True)

    def has_ink(i):
        l, b, r, t = layer.get_charbox(i)
        x0, y0 = to_pixel(l, t)
        x1, y1 = to_pixel(r, b)
        left, right = sorted((x0, x1))
        top, bottom = sorted((y0, y1))
        if not (0 <= left < right <= mask.width and 0 <= top < bottom <= mask.height):
            return False
        return mask.crop((left, top, right, bottom)).getextrema()[1] >= 32

    return [(line, blocked) for line, indices, blocked in rows if all(map(has_ink, indices))]


def _title_mass_cell(api, page, layer, count):
    """Locate two adjacent title columns, never a number following a GOST in stream order.

    Italic CAD fonts can have a skewed glyph matrix even on horizontal baselines.
    Use ink boxes rather than the cardinal-angle filter used for narrative lines.
    All tolerances are relative to the measured column pitch, not a particular PDF.
    """
    text = "".join(chr(api.FPDFText_GetUnicode(layer, i)) for i in range(count))
    headers = list(re.finditer(r"\b(Масса)\s+(Масштаб)\b", text, re.I))
    if len(headers) != 1 or not hasattr(api, "FPDFPageObj_SetIsActive"):
        return None
    header = headers[0]
    mass_ids, scale_ids = (list(range(*header.span(k))) for k in (1, 2))
    boxes = {i: layer.get_charbox(i) for i, c in enumerate(text) if not c.isspace()}

    def bounds(ids):
        x0, y0, x1, y1 = zip(*(boxes[i] for i in ids))
        return min(x0), min(y0), max(x1), max(y1)

    mass, scale = bounds(mass_ids), bounds(scale_ids)
    cx = (mass[0] + mass[2]) / 2
    pitch = (scale[0] + scale[2]) / 2 - cx
    h = mass[3] - mass[1]
    if not (mass[2] < scale[0] and 3 * h < pitch < 9 * h and abs(mass[1] - scale[1]) < h / 3):
        return None
    left, bottom, right, top = page.get_bbox()
    # The scale directly to the right must belong to the same value row.
    columns = [[], []]
    for i, (l, b, r, t) in boxes.items():
        dx = ((l + r) / 2 - cx) / pitch
        dy = (mass[1] - (b + t) / 2) / pitch
        if -.5 < dx < 1.5 and .1 < dy < .91:
            columns[int(dx + .5)].append(i)
    ids, ratio_ids = columns
    literal, ratio = ("".join(text[i] for i in group) for group in columns)
    if not re.fullmatch(N, literal) or not re.fullmatch(r"[1-9]\d*:[1-9]\d*", ratio):
        return None
    for k, group in enumerate(columns):
        # Reject split/overlapping readings, multi-line values and adjacent numbers.
        l, b, r, t = bounds(group)
        if (group[-1] - group[0] + 1 != len(group)
                or abs((l + r) / 2 - (cx + k * pitch)) > .2 * pitch
                or r - l >= pitch or t - b > .48 * pitch
                or any(not 0 < boxes[j][0] - boxes[i][0] < .32 * pitch for i, j in zip(group, group[1:]))):
            return None
    value_box = bounds(ids)
    # A decimal separator has a lower ink box, but shares the digits' baseline.
    # A second line, even if it happens to contain only digits, is not a suffix.
    x, y = c_double(), c_double()
    for row in (mass_ids + scale_ids, ids + ratio_ids):
        bases = []
        for i in row:
            if not api.FPDFText_GetCharOrigin(layer, i, x, y) or not isfinite(y.value):
                return None
            bases.append(y.value)
        if max(bases) - min(bases) > .05 * pitch:
            return None
    check = mass_ids + scale_ids + ids + ratio_ids
    if not all(left <= boxes[i][0] < boxes[i][2] <= right and bottom <= boxes[i][1] < boxes[i][3] <= top
               and _painted(api, layer, i) for i in check):
        return None
    if not _visible_rows(api, page, layer, [(literal, check, False)]):
        return None

    def pdf_points(box):
        l, b, r, t = box
        return [round(x, 2) for x in (l - left, top - t, r - left, top - b)]

    return {"literal": literal, "heading_bbox": pdf_points(mass), "bbox": pdf_points(value_box)}


def _page_text(api, page, raw, normalize, *, title_mass_cells=None, page_number=1):
    with closing(page.get_textpage()) as layer:
        count = layer.count_chars()
        if count > _MAX_GLYPHS:
            raise _DensePage
        if count <= 0:
            raise ValueError("No verifiable text layer")
        glyphs = _glyphs(api, layer, page.get_bbox(), count)
        # Keep all narrative text (in particular, exclusions such as a hollow part).
        # Never leave the old stream-order interpretation beside a verified row.
        lines = [line for line in raw.splitlines() if not _fields(line)]
        rows = [(line, indices, blocked) for segment, indices, blocked in _positioned(glyphs)
                if _fields(line := normalize(segment))]
        uncertain = []
        for line, blocked in _visible_rows(api, page, layer, rows):
            (uncertain if blocked else lines).append(line)
        if title_mass_cells is not None and re.search(r"Масса\s*Масштаб", raw, re.I):
            # A legacy PDFium may not support the ink verification API. Do not
            # discard the rest of the drawing or fall back to a bare number.
            try:
                cell = _title_mass_cell(api, page, layer, count)
            except AttributeError:
                cell = None
            if cell:
                title_mass_cells.append({"page": page_number, **cell})
    return "\n".join(lines), uncertain


def _keep_conflicts(pages, uncertain):
    """A crowded cell may veto an automatic reading; it can never supply one."""
    if not uncertain:
        return
    known, _, _ = scan(pages)
    material = printed_facts({"pages": pages})["material"]
    for i, line in uncertain:
        if match := MATERIAL.fullmatch(line):
            contradicts = material and match[1].casefold() != material.casefold()
        else:
            fields, _, _ = scan([line])
            contradicts = fields.keys() <= known.keys() and any(
                data["value"] != known[key]["value"] for key, data in fields.items()
            )
        if contradicts:
            pages[i] += "\n" + line


def _legacy(pages):
    # Old installations without the coordinate API keep their previous behaviour.
    # A bare number must never inherit a nearby unit without a coordinate pass.
    return ["\n".join(line for line in raw.splitlines() if not table_quantity(" ".join(line.split()).strip(" .")))
            for raw in pages]


def geometry_pages(path, pages, normalize, *, warnings=None, blocked=None, title_mass_cells=None):
    """One evidence string per page. Never re-enable unverified values after a partial failure."""
    selected = []
    for i, raw in enumerate(pages):
        flat = "".join(raw.split())
        if "гост" in flat.casefold() or _LABEL.search(flat):
            selected.append(i)
    if not selected:
        return pages
    try:
        import pypdfium2 as pdfium
    except ImportError:
        return _legacy(pages)
    if not hasattr(pdfium.raw, "FPDFText_GetTextObject"):
        return _legacy(pages)

    result = list(pages)
    failed = {}
    uncertain = []
    errors = (pdfium.PdfiumError, OSError, ValueError, OverflowError)
    try:
        with PDFIUM_LOCK, pdfium.PdfDocument(path) as document:
            if len(document) != len(pages):
                raise ValueError("Page count mismatch")
            for i in selected:
                try:
                    with closing(document[i]) as page:
                        result[i], discarded = _page_text(pdfium.raw, page, pages[i], normalize,
                                                          title_mass_cells=title_mass_cells, page_number=i + 1)
                        uncertain.extend((i, line) for line in discarded)
                except _DensePage:
                    failed[i] = f"более {_MAX_GLYPHS} символов"
                except errors:
                    failed[i] = "не удалось сверить видимость PDF-текста"
    except errors:
        failed = dict.fromkeys(selected, "недоступна проверка PDF-текста")

    _keep_conflicts(result, uncertain)
    if failed:
        # Keep independent readings from other sheets, but don't silently pick one
        # of several possible masses, sizes or grades if another sheet failed.
        hold = set()
        for i in failed:
            for raw in pages[i].splitlines():
                line = " ".join(raw.split()).strip()
                hold.update(_fields(line))
                # The stream may have separated the label and number. A known
                # mass heading is enough to require review, never to read a number.
                if _MASS_HEADING.fullmatch(line):
                    hold.add("mass")
        if blocked is not None:
            blocked.update(hold)
        if hold:
            result = ["\n".join(line for line in raw.splitlines() if hold.isdisjoint(_fields(line)))
                      for raw in result]
        if warnings is not None:
            for i, why in failed.items():
                warnings.append(f"{getattr(path, 'name', 'PDF')}, лист {i + 1}: {why}. "
                                "Сверьте материал, массу и размеры на чертеже вручную.")
    return result
