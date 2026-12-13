"""Conservative conversion of visual blank readings into reviewable input suggestions."""
import re
from decimal import Decimal

KINDS = {"blank_diameter": "blank_d", "blank_length": "blank_l", "blank_section": "blank_section"}
_NUMBER = r"(\d{1,5}(?:[.,]\d{1,4})?)(?![\d.,])"
_JOIN = r"\s*[xх×✕*]\s*"
_DIA = r"(?:[ø⌀∅φф]|\bдиаметр(?:\s+заготовки)?\b|\bdiameter\b|\bd(?=\s*[:=]))"
_BLANK = r"(?:заготовк[аиуеой]+|прут[о]?к\w*|прокат\w*|stock\b|blank\b|billet\b)"
_UNIT = r"\s*(?:мм|mm)?\s*"
_DIAMETER_FORM = _DIA + r"\s*[:=]?\s*" + _NUMBER
_ROUND = re.compile(_DIAMETER_FORM + _UNIT + _JOIN + _NUMBER + r"(?!\s*(?:мм|mm)?\s*[xх×✕*])")
_LENGTH = re.compile(r"(?:\bдлина(?:\s+заготовки)?\b|\blength\b|\bl\b)\s*[:=]?\s*" + _NUMBER)
_SECTION = re.compile(r"(?:\bсечени[ея](?:\s+заготовки)?\b|\bcross[\s-]*section\b)\s*[:=]?\s*"
                      + _NUMBER + _UNIT + _JOIN + _NUMBER)
_ORDER_2 = r"(?:ш|w)\s*[xх×✕*]\s*(?:в|h)"
_ORDER_3 = _ORDER_2 + r"\s*[xх×✕*]\s*(?:д|l)"
_RECT = re.compile(_BLANK + r"\s*[:=]?\s*" + _NUMBER + _UNIT + _JOIN + _NUMBER
                   + _UNIT + r"\(\s*" + _ORDER_2 + r"\s*\)")
_RECT_WITH_LENGTH = re.compile(_BLANK + r"\s*[:=]?\s*" + _NUMBER + _UNIT + _JOIN + _NUMBER
                               + _UNIT + _JOIN + _NUMBER + _UNIT + r"\(\s*" + _ORDER_3 + r"\s*\)")


def _number(raw):
    value = Decimal(raw.replace(",", "."))
    return value if 0 < value <= 50000 else None


def _candidate(row, total):
    kind = row.get("kind")
    if not isinstance(kind, str) or kind not in KINDS or row.get("confidence") != "clear":
        return None
    page, evidence, raw, unit = (row.get(k) for k in ("page", "evidence", "value", "unit"))
    if (type(page) is not int or not 1 <= page <= total
            or not all(isinstance(v, str) for v in (evidence, raw, unit))
            or unit.casefold().strip().rstrip(".") not in {"мм", "mm"}):
        return None
    parts = []
    # The identifier and the printed measurements must be in the same quoted line.
    for line in evidence[:360].casefold().splitlines():
        # Do not conflate an annotation for the finished part with a blank.
        if not re.search(_BLANK, line) or re.search(r"\b(?:готовая деталь|готовой детали|finished part|после обработки|диаметр детали|длина детали|выточить до|обработать до)\b", line):
            continue
        if kind == "blank_diameter":
            parts.extend((x,) for x in re.findall(_DIAMETER_FORM, line))
        elif kind == "blank_length":
            parts.extend((x,) for x in _LENGTH.findall(line))
            parts.extend((length,) for _, length in _ROUND.findall(line))
            parts.extend((length,) for _, _, length in _RECT_WITH_LENGTH.findall(line))
        else:
            parts.extend(_SECTION.findall(line))
            parts.extend(_RECT.findall(line))
            parts.extend((width, height) for width, height, _ in _RECT_WITH_LENGTH.findall(line))
    value_text = raw.casefold().strip()
    if kind == "blank_diameter":
        value_text = re.sub(r"^[ø⌀∅φф]\s*", "", value_text)
    groups = re.fullmatch(_NUMBER + (_UNIT + _JOIN + _NUMBER if kind == "blank_section" else ""), value_text)
    if not groups:
        return None
    claimed = tuple(_number(x) for x in groups.groups())
    if None in claimed:
        return None
    measured = {tuple(_number(x) for x in group) for group in parts}
    if measured != {claimed}:
        return None
    val = " × ".join(format(x.normalize(), "f") for x in claimed) if len(claimed) == 2 else float(claimed[0])
    return {"value": val, "page": page, "evidence": evidence[:360], "basis": "explicit_blank"}


def suggestions(vision):
    """Prefer explicit blank dimensions; use a clear part envelope only as a draft."""
    count = vision.get("pages_analyzed")
    rows = vision.get("fields")
    if type(count) is not int or not isinstance(rows, list) or not 1 <= count <= 3:
        return {}
    collected = {}
    rows = [row for row in rows[:100] if isinstance(row, dict)]
    for row in rows:
        candidate = _candidate(row, count)
        if candidate is not None:
            fid = KINDS[row["kind"]]
            collected.setdefault(fid, {})[candidate["value"]] = candidate
    if ("blank_d" in collected and "blank_section" in collected
            or any(len(entries) != 1 for entries in collected.values())):
        return {}
    explicit = {f: next(iter(entries.values())) for f, entries in collected.items()}
    if vision.get("total_pages", count) != count:
        return explicit
    fallback = _envelope(rows, count)
    if "blank_section" in explicit:
        fallback.pop("blank_d", None)
    if "blank_d" in explicit:
        fallback.pop("blank_section", None)
    # A visible but uncertain/invalid stock annotation is a review case, not an invitation to guess.
    if any(isinstance(row.get("kind"), str) and row["kind"] in KINDS
           and _candidate(row, count) is None for row in rows):
        return explicit
    return {**fallback, **explicit}


PART_KINDS = ("part_outer_diameter", "part_overall_length", "part_overall_width", "part_overall_height")
_SINGLE = re.compile(r"\s*[:=]?\s*(?:[ø⌀∅φф]\s*)?" + _NUMBER + _UNIT
                     + r"(?:[a-zа-я]\d{1,2})?\s*(?:±\s*\d+(?:[.,]\d+)?)?\s*")
_DIAMETER_MARK = re.compile(r"^\s*[ø⌀∅φф]\s*")


def diameter_conflict(row):
    """Detect plain numeric readings that disagree with a literal diameter callout."""
    if row.get("kind") not in {"dimension", "part_outer_diameter"}:
        return False
    evidence = row.get("evidence", "").casefold()
    measured = _SINGLE.fullmatch(evidence) if _DIAMETER_MARK.match(evidence) else None
    claimed = _SINGLE.fullmatch(row.get("value", "").casefold())
    return bool(measured and claimed and _number(measured[1]) != _number(claimed[1]))


def _envelope(rows, count):
    """Use only model-identified exterior/overall callouts with legible printed values."""
    candidates = {}
    for row in rows:
        kind = row.get("kind")
        if (kind not in PART_KINDS or row.get("confidence") != "clear"
                or type(row.get("page")) is not int or not 1 <= row["page"] <= count):
            continue
        evidence, raw, unit = (row.get(k) for k in ("evidence", "value", "unit"))
        if not all(isinstance(v, str) for v in (evidence, raw, unit)) or unit.strip().casefold() not in {"мм", "mm"}:
            continue
        evidence = evidence.strip().casefold()
        measured = _SINGLE.fullmatch(evidence)
        claimed = _SINGLE.fullmatch(raw.strip().casefold())
        diameter = kind == "part_outer_diameter"
        if not measured or not claimed or diameter != bool(_DIAMETER_MARK.match(evidence)):
            continue
        value = _number(measured[1])
        if value is None or value != _number(claimed[1]):
            continue
        candidates.setdefault(kind, {})[value] = {
            "value": float(value), "page": row["page"], "evidence": row["evidence"][:360],
            "basis": "part_envelope",
        }

    def unambiguous(kind):
        options = candidates.get(kind, {})
        return next(iter(options.values())) if len(options) == 1 else None

    length = unambiguous("part_overall_length")
    width, height = (unambiguous(k) for k in ("part_overall_width", "part_overall_height"))
    diameters = candidates.get("part_outer_diameter", {})
    result = {"blank_l": length} if length else {}
    if diameters and not (width or height):
        result["blank_d"] = diameters[max(diameters)]
    elif width and height and not diameters and width["page"] == height["page"]:
        result["blank_section"] = {
            "value": " × ".join(format(Decimal(str(f["value"])).normalize(), "f") for f in (width, height)),
            "page": width["page"], "evidence": f'{width["evidence"]} / {height["evidence"]}',
            "basis": "part_envelope",
        }
    return result
