"""Обоснования выбора по правилам программы (без ИИ): заготовка, маршрут, кандидаты станков и инструмента."""
from .orchestrator import SUGGEST
from .equipment_identity import MODEL_NOTE, machine_sources


def recommendation(kind, decision, basis, sources, limits, **extra):
    return {"target": kind, "decision": decision, "basis": basis, "sources": [s for s in sources if s],
            "limits": limits, "status": SUGGEST, "origin": "rule", **extra}


def resource_source(candidate):
    return candidate.get("source") or {
        key: candidate.get(key) for key in ("file", "page", "file_id", "excerpt")
    }


def base_recommendations(project):
    blank = project["blank"]
    rows = []
    if blank:
        rows.append(recommendation(
            "blank", blank["title"], "Варианты подобраны по типу детали и сведениям о заготовительных участках.",
            (blank.get("drawing_evidence"), blank.get("source")),
            ["Сверить способ получения, габариты, припуски и доступность."],
            **{k: v for k, v in blank.items() if k not in {"origin", "status"}}))
    if project["operations"]:
        rows.append(recommendation(
            "route", "Последовательность операций для проверки технологом.",
            "Маршрут построен по типу детали и распознанным требованиям.",
            ("rules.json", *(op["source"] for op in project["operations"])),
            ["Сверить базы, переходы и порядок операций."],
            operations=[op["id"] for op in project["operations"]], source="rules.json", alternatives=[]))
    for op in project["operations"]:
        rows.append(recommendation(
            "operation", op["title"], "Операция предложена правилом для данного типа детали и выносок.",
            (op["rule"], op["source"]), [op["needs"]], operation=op["id"], alternatives=[]))
        for kind, label, limit in (
            ("equipment", "Совпадение по виду обработки в каталоге.",
             "Проверить характеристики, оснастку и фактическую доступность станка."),
            ("tools", "Совпадение по виду инструмента в снимке склада.",
             "Проверить совместимость и актуальный остаток."),
        ):
            candidates = op[kind]
            if candidates:
                sources = [resource_source(v) for v in candidates]
                limits = [limit]
                if kind == "equipment" and any(v.get("source_rows") for v in candidates):
                    sources = [resource_source(s) for v in candidates for s in machine_sources(v)]
                    limits.append(MODEL_NOTE)
                rows.append(recommendation(
                    kind, "Список кандидатов для сверки.", label,
                    sources, limits, operation=op["id"],
                    alternatives=[{"id": v["key"], "title": v.get("name", v.get("excerpt"))}
                                  for v in candidates]))
    return rows


def with_recommendations(project):
    project["recommendations"] = base_recommendations(project)
    return project
