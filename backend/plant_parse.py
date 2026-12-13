"""Разбор «Оборудование предприятия.pdf» в справочник станков.

Результат — начальные данные справочника. Технолог правит их в программе,
поэтому разбор старается не терять станки, а неуверенные поля оставляет пустыми.
"""
import re
from hashlib import sha256

from .sources import read_pdf, compact, file_digest

# Таблицы ЧПУ этого файла сверены вручную (plant_cnc.py). Для любого другого файла — общий разбор.
CURATED_CNC_SHA256 = "24d751033fabab8f217e61f87d928c6506378d22c43b9f02e13ad478594bce7d"

SECTIONS = (
    (r"Термозаготовительный участок №1", "Участок №1 (термозаготовительный)"),
    (r"Литейный участок №9", "Участок №9 (литейный)"),
    (r"Механический участок №2", "Участок №2 (механический)"),
    (r"Финишно-сборочный участок №3", "Участок №3 (финишно-сборочный)"),
    (r"Инструментальный участок №7", "Участок №7 (инструментальный)"),
    (r"Экспериментальный участок", "Экспериментальный участок"),
    (r"СРТО|Служба ремонта", "Служба ремонта (СРТО)"),
    (r"Модельный участок", "Модельный участок ОГМет"),
)

KINDS = (
    ("turning", r"токарн|карусел|сферотокар|копироваль|револьвер|multus"),
    ("milling", r"фрез|обрабатывающ(ий|ие) центр|сверлильно-\s*фрезер"),
    ("drilling", r"сверлил|центроваль"),
    ("boring", r"расточ|координатно"),
    ("grinding", r"шлиф|доводоч"),
    ("gear", r"зубо|шлице"),
    ("broaching", r"протяж"),
    ("sawing", r"пил|отрезн|резк"),
    ("forging", r"молот|пресс"),
    ("heat", r"печь|азотир|закалк|цемента|установка ионного"),
    ("casting", r"литей|формовоч|индукцион|стержнев|линия"),
    ("edm", r"эрозион"),
    ("sharpening", r"заточн"),
)

KIND_LABEL = {
    "turning": "Токарная", "milling": "Фрезерная", "drilling": "Сверлильная", "boring": "Расточная",
    "grinding": "Шлифовальная", "gear": "Зубо- и шлицеобработка", "broaching": "Протяжная",
    "sawing": "Заготовительная (резка)", "forging": "Кузнечно-прессовая", "heat": "Термическая",
    "casting": "Литейная", "edm": "Электроэрозионная", "sharpening": "Заточная", "other": "Прочее",
}

MODEL_TOKEN = re.compile(r"^(?=.*\d)|^[A-Z][A-Za-z\-]*$|^[А-ЯЁ]{2,}[\-0-9А-ЯЁ.,/]*$")
NUM = r"(\d+(?:[.,]\d+)?)"
X = r"\s*[xх×*]\s*"


def kind_of(text):
    low = text.lower()
    for kind, pattern in KINDS:
        if re.search(pattern, low):
            return kind
    return "other"


def _f(value):
    return float(value.replace(",", ".")) if value else None


def envelope(text):
    """Рабочее пространство из свободного текста. Пустое, если не найдено."""
    env = {"max_diameter_mm": None, "max_length_mm": None, "table_mm": None,
           "max_part_mm": None, "max_mass_kg": None, "range": None}
    low = re.sub("[Ø\uf0c6\uf0c7]", "", text)
    m = re.search(r"Стол\s*:?\s*" + NUM + X + NUM, low, re.I)
    if m:
        env["table_mm"] = f"{m.group(1)}×{m.group(2)}"
    m = re.search(r"(?:деталь|детали|деталей|размерами)[^0-9]{0,30}" + NUM + X + NUM + X + NUM, low, re.I)
    if m:
        env["max_part_mm"] = f"{m.group(1)}×{m.group(2)}×{m.group(3)}"
    m = (re.search(r"(?:диаметр|диметр)[^0-9]{0,25}" + NUM + r"\s*мм", low, re.I)
         or re.search(r"(?:деталь|Типа вал)[^0-9]{0,12}:?\s*" + NUM + r"\s*мм\.?\s*длиной", low, re.I))
    if m:
        env["max_diameter_mm"] = _f(m.group(1))
    m = re.search(r"длин\w*\s*(?:до|[–-])?\s*" + NUM + r"\s*мм", low, re.I) or \
        re.search(r"длина\s*[–-]?\s*" + NUM, low, re.I)
    if m:
        env["max_length_mm"] = _f(m.group(1))
    m = re.search(r"(?:вес|Нагрузка|Масса)[^0-9]{0,40}" + NUM + r"\s*кг", low, re.I)
    if m:
        env["max_mass_kg"] = _f(m.group(1))
    m = re.search(r"от\s*" + NUM + r"\s*мм\s*до\s*" + NUM + r"\s*мм", low, re.I)
    if m:
        env["range"] = f"{m.group(1)}–{m.group(2)} мм"
    return env


def _key(*parts):
    return sha256("|".join(str(p) for p in parts).encode()).hexdigest()[:16]


def _split_line(line):
    """'1 Токарно-винторезные станки 1К62Д 1' -> (name, model, qty, dims)."""
    tokens = line.split()
    if len(tokens) < 2 or not re.fullmatch(r"\d{1,3}", tokens[-1]):
        return None
    qty = int(tokens[-1])
    body = tokens[:-1]
    if body and re.fullmatch(r"\d{1,2}", body[0]) and len(body) > 1:
        body = body[1:]
    dims = None
    if body and re.search(r"\d" + X + r"\d", body[-1].replace("Ø", "")):
        dims = body[-1]
        body = body[:-1]
    start = None
    for i, tok in enumerate(body):
        if MODEL_TOKEN.search(tok) and not re.fullmatch(r"\d+(мм|мм\.)?", tok):
            start = i
            break
    if start is None:
        if not body:
            return None
        name, model = " ".join(body), ""
    else:
        name, model = " ".join(body[:start]), " ".join(body[start:])
    if not model or len(model) > 40:
        return None
    return name.strip(" -–:"), model.strip(), qty, dims


def parse_plain(pages, file_name, skip_cnc=True):
    machines, section, table, group, group_text, name = [], "", "", "", "", ""
    cnc_mode = False
    for page_no, text in enumerate(pages, 1):
        lines = [re.sub(r"\bNo\s*(?=\d)", "№", compact(x)) for x in text.splitlines()]
        for line in lines:
            if not line:
                continue
            for pattern, label in SECTIONS:
                if re.match(pattern, line) and len(line) < 60:
                    section, group, name = label, "", ""
            m = re.match(r"Табл\.\s*№\s*([\d.]+)\.?\s*(.*)", line)
            if m:
                table = m.group(1).rstrip(".")
                cnc_mode = "числовым программным" in line
                group, name = "", ""
                continue
            if cnc_mode and skip_cnc:
                continue
            parsed = _split_line(line)
            if not parsed:
                if len(line) > 6 and not re.match(r"^\d+\s*$", line) and not line.startswith(("№", "Наименование")):
                    group_text = line
                    group = line.rstrip(":")
                    name = ""
                continue
            nm, model, qty, dims = parsed
            if nm:
                name = nm
            full = name or group
            env = envelope(" ".join(filter(None, [group_text, line, dims and f"деталь {dims}"])))
            if dims and not env["max_part_mm"]:
                env["max_part_mm"] = dims.replace("x", "×").replace("х", "×")
            machines.append({
                "key": _key(file_name, page_no, table, full, model, len(machines)),
                "section": section, "table": table, "group": group, "name": full or "Станок",
                "model": model, "quantity": qty, "cnc": "ЧПУ" if cnc_mode else None, "kind": kind_of(f"{full} {group}"),
                "available": True,
                "note": "Строка таблицы ЧПУ разобрана автоматически — проверьте модель, ЧПУ и количество." if cnc_mode else "",
                **env,
                "source": {"file": file_name, "page": page_no, "section": f"табл. {table}" if table else section,
                           "excerpt": line},
            })
    return machines


def parse_cnc(file_name):
    from .plant_cnc import T5, T81, NOTES
    machines = []
    for table, rows, section in (("5", T5, "Участок №2 (механический)"), ("8.1", T81, "Участок №7 (инструментальный)")):
        for n, name, model, cnc, qty, d, length, tbl, part, mass in rows:
            machines.append({
                "key": _key(file_name, "cnc", table, n, model),
                "section": section, "table": table, "group": "Станки с ЧПУ", "name": name, "model": model,
                "quantity": qty, "cnc": cnc, "kind": kind_of(name), "available": True,
                "note": NOTES.get((table, n), ""),
                "max_diameter_mm": d, "max_length_mm": length, "table_mm": tbl, "max_part_mm": part,
                "max_mass_kg": mass, "range": None,
                "source": {"file": file_name, "page": None, "section": f"табл. {table}, строка {n} (ЧПУ)",
                           "excerpt": f"{n} {name} {model} {cnc or ''} {qty}"},
            })
    return machines


def parse_equipment(path):
    pages = [re.sub(r"\bNo\s*(?=\d)", "№", x) for x in read_pdf(str(path))]
    name = path.name
    if file_digest(path) == CURATED_CNC_SHA256:
        return parse_plain(pages, name) + parse_cnc(name)
    return parse_plain(pages, name, skip_cnc=False)
