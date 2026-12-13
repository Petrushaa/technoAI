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
    if not (f.get("op") and f.get("editable", True) and f.get("value") in (None, "")
            and f.get("status") == "empty"):
        return False
    key = f["id"].split(":")[-1]
    if step == 8 and key == "to":
        # A cutting operation should derive its time from cutting modes, not guess.
        return "технологической карте или замеру" in (f.get("reason") or "")
    return key in FIELDS.get(step, ())

def norm_quote(field, value, basis, source):
    quote = " ".join(basis.split())
    key = field.rsplit(":", 1)[-1]
    if not quote or len(quote) > 400 or quote not in " ".join(source.split()):
        return None
    labels = {"to": r"(?<!\w)(?:то|основное время)(?!\w)",
              "tv": r"(?<!\w)(?:тв|вспомогательное время)(?!\w)",
              "a": r"(?<!\w)(?:а|обслуживание и отдых)(?!\w)",
              "tpz": r"(?<!\w)(?:тпз|подготовительно[ -]заключительное время)(?!\w)"}
    unit = r"%" if key == "a" else r"(?:мин(?:ут(?:а|ы)?)?\.?)(?!\w)"
    pattern = labels[key] + r"\s*[:=—–-]?\s*([0-9]+(?:[.,][0-9]+)?)\s*" + unit
    matches = re.findall(pattern, quote, re.I)
    if len(matches) == 1 and float(matches[0].replace(",", ".")) == value:
        return quote
    return None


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
