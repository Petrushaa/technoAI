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
    return {"value": val, "page": page, "evidence": evidence[:360]}


def suggestions(vision):
    """No fallback from dimensions of the finished part, or from conflicting evidence."""
    count = vision.get("pages_analyzed")
    rows = vision.get("fields")
    if type(count) is not int or not isinstance(rows, list) or not 1 <= count <= 3:
        return {}
    collected = {}
    for row in rows[:100]:
        if not isinstance(row, dict):
            continue
        candidate = _candidate(row, count)
        if candidate is not None:
            fid = KINDS[row["kind"]]
            collected.setdefault(fid, {})[candidate["value"]] = candidate
    if ("blank_d" in collected and "blank_section" in collected
            or any(len(entries) != 1 for entries in collected.values())):
        return {}
    return {f: next(iter(entries.values())) for f, entries in collected.items()}
