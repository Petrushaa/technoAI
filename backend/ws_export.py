"""Выгрузки проекта: сводная Тшт/Тпз по всем деталям и XLSX по детали."""
from .export import xlsx
from .workspace import STEPS, STEP_TITLE

STATUS = {"auto": "посчитано программой", "edited": "изменено технологом", "confirmed": "сверено",
          "agent": "предложено агентом", "skipped": "оставлено пустым", "empty": "нет данных"}


def _src(f):
    items = []
    for s in (f.get("source"), f.get("thread_source")):
        if s:
            page = f'стр. {s["page"]}' if s.get("page") else None
            items.append(" · ".join(str(x) for x in (s.get("file"), page, s.get("section"), s.get("excerpt")) if x))
    if f.get("note"):
        items.append(str(f["note"]))
    return " · ".join(dict.fromkeys(x for x in items if x))


def _status(f, stale=False):
    if not f or f.get("value") in (None, ""):
        return "нет данных" if not f or f.get("status") != "skipped" else STATUS["skipped"]
    if f.get("recheck") or f.get("plant_issue") or (f.get("status") == "confirmed" and (stale or f.get("provisional"))):
        return "требует повторной сверки"
    if f.get("title_cell") and f["status"] == "auto":
        return "На сверку"
    return STATUS.get(f["status"], f["status"])


def _draft(ws, pid):
    ov = ws.overview(pid)
    return ov, ov["stats"]["release_draft"]


def summary_workbook(ws, pid):
    ov, draft = _draft(ws, pid)
    p = ov["params"]
    head = [["TechnoAI — сводная норм времени", ov["project"]["name"]],
            ["Статус", "ЧЕРНОВИК, требует проверки технологом" if draft else "Сверено технологом"],
            ["Тип производства", p.get("production") or ""], ["Коэффициент загрузки", p.get("load_factor") or ""],
            ["Размер партии", p.get("batch") or "не задан (в ТЗ нет)"], [],
            ["Деталь", "Операция", "Наименование", "Станок", "То, мин", "Тв, мин", "а, %", "Тшт, мин", "Тпз, мин",
             "Тшт-к, мин", "Статус Тшт", "Статус Тпз"]]
    rows = []
    machines = {m["key"]: m for m in ws.plant_for(pid).all("machine")} if ov["parts"] else {}
    for part in ov["parts"]:
        st = ws.state(pid, part["id"])
        f8 = st["steps"].get("8", {}).get("fields", {})
        f3 = st["steps"].get("3", {}).get("fields", {})
        for op in ws.operations(pid, part["id"], st):
            o = op["id"]
            g = lambda k: (f8.get(f"{o}:{k}") or {}).get("value")
            machine = machines.get((f3.get(f"{o}:choice") or {}).get("value"), {})
            rows.append([part["title"], op["number"], op["title"], machine.get("model") or "", g("to"), g("tv"), g("a"),
                         g("tsht"), g("tpz"), g("tshtk"),
                         _status(f8.get(f"{o}:tsht"), part["steps"][7]["state"] == "recheck"),
                         _status(f8.get(f"{o}:tpz"), part["steps"][7]["state"] == "recheck")])
    coverage = [["Деталь", "Добавлено операций", "Сверено Тшт и Тпз", "Сверено этапов из 8", "Покрытие"]]
    for part in ov["parts"]:
        coverage.append([part["title"], part["ops"], part["confirmed_ops"], part["done"],
                         "Нет операций" if not part["ops"] else "Требует сверки" if part["done"] < 8 or part["confirmed_ops"] < part["ops"] else "Сверено"])
    return xlsx([("Тшт и Тпз", head + rows), ("Покрытие деталей", coverage)])


def part_workbook(ws, pid, part):
    ov, draft = _draft(ws, pid)
    st = ws.state(pid, part)
    title = next((p["title"] for p in ov["parts"] if p["id"] == part), part)
    sheets = []
    summary = [["Деталь", title], ["Статус", "ЧЕРНОВИК, требует проверки технологом" if draft else "Сверено"], [],
               ["Шаг", "Состояние"]]
    view_steps = next(p["steps"] for p in ov["parts"] if p["id"] == part)
    summary += [[f'{s["n"]} {s["title"]}', s["label"]] for s in view_steps]
    sheets.append(("Сводка", summary))
    for n, _, title_ in STEPS:
        v = ws.step_view(pid, part, n)
        rows = [["Поле", "Значение", "Ед.", "Состояние", "Было", "Источник", "Формула", "Причина / ограничения"]]
        for f in v["fields"]:
            val = f["value"]
            if f.get("thread_legacy") and val:
                val = f.get("legacy_label") or val
            if f["kind"] == "machine" and f.get("machine_label"):
                val = f["machine_label"]
            elif f["kind"] in ("machine", "tool") and f.get("options"):
                val = next((c["label"] for c in f["options"] if c["key"] == val), val)
            selected = next((c for c in (f.get("options") or []) if isinstance(c, dict) and c.get("key") == f["value"]), {})
            notes = [f.get("reason"), f.get("thread_note"),
                     f.get("geometry_note") if f.get("title_cell") else None,
                     "Сохранено в истории: " + f["thread_history"]["label"] if f.get("thread_history") else None,
                     *(selected.get("constraints") or [])]
            rows.append([f["label"], val, f.get("unit") or "", _status(f, v["step"]["state"] == "recheck"), f.get("was"),
                         _src(f), f.get("formula") or "", " · ".join(n for n in notes if n)])
        sheets.append((f"{n} {title_}"[:31], rows))
    return xlsx(sheets)


__all__ = ["summary_workbook", "part_workbook", "STEP_TITLE"]
