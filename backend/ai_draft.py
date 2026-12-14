"""Structured estimates for review, never a source of approved shop-floor norms."""
import math
import re

FIELDS = {
    4: {"surface", "z"},
    6: {"d", "l", "i", "t", "s", "v"},  # actual spindle RPM must come from an engineer/machine
    7: {"instruction"},
    8: {"to", "tv", "a", "tpz"},        # totals remain deterministic
}
TASKS = {
    4: "Предложи поверхность и ориентировочный припуск на сторону, если материал, геометрия, тип заготовки и переход это обосновывают.",
    6: "Предложи предварительные D, L, i, t, S и V для конкретного перехода. D и L бери с чертежа; не подменяй фактические обороты.",
    7: "Предложи краткое черновое содержание каждой существующей операции: действие, поверхность, контроль и что сверить. Используй выбранные ресурсы; не добавляй операции или вымышленные назначения. Числа не дублируй и не заменяй.",
    8: "Перенеси явно указанные То, Тв, процент обслуживания и Тпз из выдержки для этой же операции. Не используй данные другой операции, не пересчитывай единицы и не вычисляй итоги.",
}

def eligible(step, f):
    if step == 7 and f.get("id", "").endswith(":instruction") and f.get("ai_draft") and f.get("recheck"):
        return True
    if not (f.get("op") and f.get("editable", True) and f.get("value") in (None, "")
            and f.get("status") == "empty"):
        return False
    key = f["id"].split(":")[-1]
    if step == 8 and key == "to":
        # A cutting operation should derive its time from cutting modes, not guess.
        return "технологической карте или замеру" in (f.get("reason") or "")
    return key in FIELDS.get(step, ())

def norm_candidate(field, source):
    """Read one explicitly labelled scalar, scoped to one operation."""
    key = field.rsplit(":", 1)[-1]
    labels = {"to": r"(?:то|основное время)",
              "tv": r"(?:тв|вспомогательное время)",
              "a": r"(?:[аa]|обслуживание и отдых)",
              "tpz": r"(?:тпз|подготовительно[ -]заключительное время)"}
    unit = r"%" if key == "a" else r"(?:мин(?:ут(?:а|ы)?)?\.?)(?!\w)"
    text = " ".join(source.split())
    pattern = (r"(?<!\w)" + labels[key] + r"(?!\w)\s*[:=—–]\s*"
               r"([0-9]+(?:[.,][0-9]+)?)\s*" + unit +
               # A trailing dot can end an abbreviation, not the value. Do not let the
               # regex backtrack over it to mistake a range or a qualifier for a scalar.
               r"(?!\s*\.?\s*(?:[/±–−-]|(?:или|либо)\b|до\s+\d|(?:\.{2,}|…)\s*\d))")
    matches = list(re.finditer(pattern, text, re.I))
    values = {float(m[1].replace(",", ".")) for m in matches}
    labels_seen = len(re.findall(r"(?<!\w)" + labels[key] + r"(?!\w)\s*[:=—–]", text, re.I))
    if len(values) != 1 or labels_seen != len(matches):
        return None
    return {"field": field, "value": values.pop(), "basis": matches[0][0]}


def norm_quote(field, value, basis, source):
    match = norm_candidate(field, source)
    return match["basis"] if match and match["value"] == value and basis == match["basis"] else None


def proposal_value(f, raw):
    key = f["id"].split(":")[-1]
    if key in {"surface", "instruction"}:
        return raw.strip()[:(500 if key == "instruction" else 160)] if isinstance(raw, str) and raw.strip() else None
    if isinstance(raw, bool) or not isinstance(raw, (float, int)) or not math.isfinite(raw):
        return None
    # Generous bounds reject broken units/output, not an engineering validation.
    limits = {"z": 500, "d": 20000, "l": 50000, "i": 500, "t": 300, "s": 100, "v": 10000,
              "to": 10080, "tv": 10080, "a": 100, "tpz": 10080}
    if not 0 <= raw <= limits[key] or (key in {"d", "l", "i", "s", "v"} and raw <= 0):
        return None
    if key == "i" and int(raw) != raw:
        return None
    return raw

def schema(packet):
    prop = {"type": "object", "additionalProperties": False, "required": ["field", "value", "basis"],
            "properties": {"field": {"type": "string"}, "value": {"type": ["string", "number"]},
                           "basis": {"type": "string"}}}
    note = {"type": "object", "additionalProperties": False, "required": ["field", "text"],
            "properties": {"field": {"type": "string"}, "text": {"type": "string"}}}
    return {"type": "object", "additionalProperties": False, "required": ["estimates", "remarks"],
            "properties": {"estimates": {"type": "array", "items": prop},
                           "remarks": {"type": "array", "items": note}}}
