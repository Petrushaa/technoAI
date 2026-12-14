"""Literal metric callouts and conservative stock compatibility, without OCR or default pitches."""
from decimal import Decimal
from hashlib import sha256
import re

SIZE = r"[MМmм]\s*(?P<diameter>\d{1,3})(?:\s*[xхХ×X]\s*(?P<pitch>\d{1,2}(?:[.,]\d{1,6})?))?"
CALLOUT = re.compile(r"(?:(?P<count>\d+)\s*отв\.?\s*)?" + SIZE + r"\s*[-–—]\s*(?P<tolerance>\d{1,2}[HНhgG])")
STOCK_SIZE = re.compile(r"(?<!\w)" + SIZE + r"(?![\w.,×]|\s*[xхХ×X]\s*\d)")
TOLERANCE = re.compile(r"\s*[-–]?\s*(\d{1,2}[HНhнgG])(?!\w)")
OTHER_STANDARD = re.compile(r"\b(?:NPT\w*|BSP\w*|UNC|UNF|UNEF|G|Rc|Rp)\b", re.I)
LEFT = re.compile(r"\b(?:LH|лев\w*)\b", re.I)


def decimal(raw):
    return str(Decimal(raw.replace(",", ".")).normalize()) if raw else None


def callouts(drawing):
    """Keep exact literals and pages. Repeated PDF objects do not prove hole groups or views."""
    found = {}
    pages = drawing.get("fragments") or [p.splitlines() for p in drawing["pages"]]
    for page, tokens in enumerate(pages, 1):
        for token in tokens:
            literal = " ".join(token.split()).strip()
            m = CALLOUT.fullmatch(literal)
            if not m or int(m["diameter"]) <= 0:
                continue
            tol = m["tolerance"].replace("Н", "H")
            side = "internal" if tol.endswith(("H", "G")) else "external"
            identity = (int(m["diameter"]), decimal(m["pitch"]), tol, page)
            if identity in found:
                if literal not in found[identity]["evidence"]:
                    found[identity]["evidence"].append(literal)
                if found[identity]["count_per_callout"] != (int(m["count"]) if m["count"] else None):
                    found[identity]["count_per_callout"] = None
                continue
            spec = {"standard": "metric", "standard_number": None, "diameter": identity[0], "pitch": identity[1],
                    "tolerance": tol, "side": side, "hand": "unspecified", "hole_type": None,
                    "page": page, "evidence": [literal], "count_per_callout": int(m["count"]) if m["count"] else None,
                    "view_verified": False}
            spec["id"] = sha256(repr(identity).encode()).hexdigest()[:12]
            spec["label"] = (f'M{spec["diameter"]}' + ("×" + spec["pitch"].replace(".", ",") if spec["pitch"] else "")
                             + "-" + tol + (" · внутренняя" if side == "internal" else " · наружная"))
            found[identity] = spec
    return list(found.values())


def stock_type(name):
    """A thread gauge insert is not a cutting insert, irrespective of the coarse stock kind."""
    low = name.casefold()
    if OTHER_STANDARD.search(name) or LEFT.search(name):
        return None
    if re.match(r"(?:калибр|пробк|кольц|в-ки|вставк)", low) and re.search(r"резьб|кольц|пробк", low):
        if re.search(r"контр\.|контркалибр|установоч", low):
            return None  # Setting/master gauges are not working gauges for a part.
        if "кольц" in low:
            return "external_gauge"
        if re.search(r"пробк|вставк|в-ки", low):
            return "internal_gauge"
        return None
    if low.startswith("метчик"):
        return "internal_cut"
    if low.startswith("плашк") or (low.startswith("резец") and "резьб" in low and "наруж" in low):
        return "external_cut"
    return None


def candidates(spec, rows, role="cut", limit=24):
    result = []
    expected = spec["side"] + ("_cut" if role == "cut" else "_gauge")
    for row in rows:
        name = row["name"]
        if not (row.get("quantity") or 0) > 0 or stock_type(name) != expected:
            continue
        marks = set(re.findall(r"(?<!\w)(ПР|НЕ)(?!\w)", name, re.I))
        marks = {s.upper() for s in marks}
        if role != "cut" and ("ПР" if role == "go" else "НЕ") not in marks:
            continue
        matches = list(STOCK_SIZE.finditer(name))
        generic = expected == "external_cut" and name.casefold().startswith("резец") and not matches
        constraints = []
        if generic:
            constraints.append("Только тип инструмента: профиль, диапазон диаметров, шаг и державка не подтверждены.")
        else:
            if len(matches) != 1:
                continue
            m = matches[0]
            if int(m["diameter"]) != spec["diameter"]:
                continue
            pitch = decimal(m["pitch"])
            if spec["pitch"] is not None and pitch != spec["pitch"]:
                continue
            tolerance = TOLERANCE.match(name[m.end():])
            tol = tolerance[1].replace("Н", "H").replace("н", "H") if tolerance else None
            if tol and tol != spec["tolerance"]:
                continue
            if role != "cut" and not tol:
                continue  # Do not present an unknown gauge tolerance as the required control.
            if not tol:
                constraints.append("Поле допуска инструмента не установлено по строке склада.")
            if spec["pitch"] is None:
                constraints.append("Шаг выноски не указан: вариант требует сверки шага, стандартный шаг не подставлен.")
            if role != "cut":
                constraints.append("Проверьте условия контроля и покрытие; " +
                                   ("ПР/НЕ указаны в одной позиции." if marks == {"ПР", "НЕ"} else "это только " + next(iter(marks)) + ", не комплект ПР/НЕ."))
                if "покрыти" in name.casefold():
                    constraints.append("Калибр под покрытие: условия контроля детали нужно установить отдельно.")
        if role == "cut" and spec["side"] == "internal":
            constraints.append("Только сквозное отверстие; тип и глубина отверстия не подтверждены." if re.search(r"скв", name, re.I)
                               else "Проверьте тип отверстия, рабочую глубину и исполнение метчика.")
            if re.search(r"глух", name, re.I):
                constraints.append("Исполнение для глухого отверстия: сопоставьте с разрезом.")
            if re.search(r"бесструж|раскат", name, re.I):
                constraints.append("Бесстружечное формирование: не замена режущему метчику без отдельного решения.")
        constraints.append("Привязку выноски к рисунку и группам поверхностей сверить; направление резьбы не подтверждено.")
        constraints.append("Обозначение метрическое; номер стандарта и паспорт инструмента отдельно не установлены.")
        date = (row.get("source") or {}).get("date")
        constraints.append("Исторический срез склада" + (" на " + date if date else " (дата не установлена)") + "; фактическое наличие не подтверждено.")
        result.append({"key": row["key"], "label": name, "quantity": row["quantity"], "unit": row.get("unit"),
                       "source": row.get("source"), "constraints": constraints, "compatibility": "conditional",
                       "match_level": "type_only" if generic else "known_constraints",
                       "thread_role": role, "gauge_marks": sorted(marks) if role != "cut" else []})
    ordered = sorted(result, key=lambda x: x["label"])
    return ordered[:limit] if limit is not None else ordered
