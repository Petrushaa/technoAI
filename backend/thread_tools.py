"""Literal metric callouts and conservative stock compatibility, without OCR or default pitches."""
from decimal import Decimal
from hashlib import sha256
import re

from .thread_review import annotation

SIZE = r"[MМmм]\s*(?P<diameter>\d{1,3})(?:\s*%s\s*(?P<pitch>\d{1,2}(?:[.,]\d{1,6})?))?"
CALLOUT = re.compile(r"(?:(?P<count>\d+)\s*отв\.?\s*)?" + SIZE % "[xхХ×X]" + r"\s*[-–—]\s*(?P<tolerance>\d{1,2}[HНhgG])")
# Stock uses both M12*1 and M12х1; a comma in "М5, шт" is not a decimal separator.
STOCK_SIZE = re.compile(r"(?<!\w)" + SIZE % "[xхХ×X*]" + r"(?![\w×*]|[.,]\d|\s*[xхХ×X*]\s*\d)")
TOLERANCE = re.compile(r"\s*[-–]?\s*(\d{1,2}[HНhнgG])(?!\w)")
OTHER_STANDARD = re.compile(r"\b(?:NPT\w*|BSP\w*|UNC|UNF|UNEF|G|Rc|Rp)\b", re.I)
LEFT = re.compile(r"\b(?:LH|лев\w*)\b", re.I)


def decimal(raw):
    return str(Decimal(raw.replace(",", ".")).normalize()) if raw else None


def text_origin(cm, tm, crop):
    """Translation of text matrix × current matrix, in unrotated top-left PDF points."""
    x = tm[4] * cm[0] + tm[5] * cm[2] + cm[4] - float(crop.left)
    y = float(crop.top) - (tm[4] * cm[1] + tm[5] * cm[3] + cm[5])
    # pypdf can report the reset matrix at a page corner for an unresolved run.
    if 0 < x < float(crop.width) and 0 < y < float(crop.height):
        return (round(x, 2), round(y, 2))
    return None


def _key(identity):
    return sha256(repr(identity).encode()).hexdigest()[:12]


def callouts(drawing):
    """Deduplicate overprinted text at one position, not every literal on the page."""
    groups = {}
    pages = drawing.get("fragments") or [p.splitlines() for p in drawing["pages"]]
    points = drawing.get("thread_positions") or []
    for page, tokens in enumerate(pages, 1):
        locations = points[page - 1] if page <= len(points) else {}
        for index, token in enumerate(tokens):
            literal = " ".join(token.split()).strip()
            m = CALLOUT.fullmatch(literal)
            if not m or int(m["diameter"]) <= 0:
                continue
            tol = m["tolerance"].replace("Н", "H")
            identity = (int(m["diameter"]), decimal(m["pitch"]), tol, page)
            point = locations.get(str(index))
            position = tuple(point) if point else None
            occurrences = groups.setdefault(identity, {}).setdefault(position, [])
            occurrences.append((literal, int(m["count"]) if m["count"] else None))
    found = []
    for identity, positions in groups.items():
        diameter, pitch, tolerance, page = identity
        designation = f"M{diameter}" + ("×" + pitch.replace(".", ",") if pitch else "") + "-" + tolerance
        side = "internal" if tolerance.endswith(("H", "G")) else "external"
        for position, copies in sorted(positions.items(), key=lambda pair: pair[0] or ()):
            counts = {count for _, count in copies}
            count = counts.pop() if len(counts) == 1 else None
            review = annotation(drawing.get("sha256"), page, position, designation, count)
            spec = {"standard": "metric", "standard_number": None, "diameter": diameter, "pitch": pitch,
                    "tolerance": tolerance, "side": side, "hand": "unspecified", "hole_type": None,
                    "page": page, "evidence": sorted({text for text, _ in copies}), "count_per_callout": count,
                    "position_pt": position, "text_copies": len(copies), "view_verified": bool(review)}
            # Keep the existing field IDs for unambiguous single locations (e.g. M12, M48).
            spec["id"] = _key(identity)
            label = designation + (" · внутренняя" if side == "internal" else " · наружная")
            if count:
                label += f" · {count} отв."
            if len(positions) > 1:
                spec["legacy_id"] = spec["id"]
                spec["id"] = _key((*identity, position))
                if not review:
                    label += f" · лист {page}, " + (f"x={position[0]}, y={position[1]} пт" if position else "позиция не определена")
            if review:
                spec.update(review=review, hole_type=review["hole_type"], bolt_circle_mm=review.get("bolt_circle_mm"))
                if spec["bolt_circle_mm"]:
                    label += " · окружность Ø" + str(spec["bolt_circle_mm"]).replace(".", ",")
                if spec["hole_type"]:
                    label += " · " + ("сквозные" if spec["hole_type"] == "through" else "глухие" if count else "глухое отверстие")
            spec["label"] = label
            found.append(spec)
    return found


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
            through = bool(re.search(r"\bскв", name, re.I))
            blind = bool(re.search(r"\b(?:глух|гл\b)", name, re.I))
            if spec.get("hole_type") == "blind" and ((through and not blind) or re.search(r"\bгаеч", name, re.I)):
                continue
            if blind and not through and spec.get("hole_type") == "through":
                continue
            if through and not blind:
                constraints.append("Только сквозное отверстие; сверьте рабочую глубину и выход инструмента.")
            elif blind and not through:
                constraints.append("Маркировка «гл.» или «глух.»: сверьте исполнение для глухого отверстия с паспортом.")
            else:
                constraints.append("Проверьте тип отверстия, рабочую глубину и исполнение метчика.")
            if re.search(r"бесструж|раскат", name, re.I):
                constraints.append("Бесстружечное формирование: не замена режущему метчику без отдельного решения.")
        if not spec.get("view_verified"):
            constraints.append("Привязку выноски к рисунку и группам поверхностей сверить.")
        constraints.append("Направление резьбы не подтверждено.")
        constraints.append("Обозначение метрическое; номер стандарта и паспорт инструмента отдельно не установлены.")
        date = (row.get("source") or {}).get("date")
        constraints.append("Исторический срез склада" + (" на " + date if date else " (дата не установлена)") + "; фактическое наличие не подтверждено.")
        result.append({"key": row["key"], "label": name, "quantity": row["quantity"], "unit": row.get("unit"),
                       "source": row.get("source"), "constraints": constraints, "compatibility": "conditional",
                       "match_level": "type_only" if generic else "known_constraints",
                       "thread_role": role, "gauge_marks": sorted(marks) if role != "cut" else []})
    ordered = sorted(result, key=lambda x: x["label"])
    return ordered[:limit] if limit is not None else ordered
