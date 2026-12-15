"""Automatic engineering projects, resource alternatives and What-If previews."""
from copy import deepcopy
from datetime import datetime, timezone
from hashlib import sha256
from time import perf_counter
from typing import Annotated

from fastapi import APIRouter, File, Form, HTTPException, UploadFile
from fastapi.responses import Response
from pydantic import Field, ValidationError
from uuid import uuid4

from . import project_store as store
from .export import cursor, turning_evidence_rows, xlsx
from .recommendations import with_recommendations
from .orchestrator import CHECK, NEED, develop, preset_revision
from .production import Answers, DevelopmentInput, PRESET_ID
from .profiles import Criteria, ProfileInput, builtin_profiles, configured, export_profile, profile_data, write_json
from .engine import RESOURCE_POLICY, machine_row
from .equipment_identity import IDENTITY_POLICY, find_machine, group_machines, machine_keys

router = APIRouter(prefix="/api/project")
Key = Annotated[str, Field(min_length=1, max_length=64)]


class Start(Answers):
    drawing_id: Key | None = None
    profile_id: Key = PRESET_ID
    conditions: DevelopmentInput = Field(default_factory=DevelopmentInput)
    requirements: str = Field(default="", max_length=2000)
    criterion: Criteria | None = None


class Changes(Answers):
    version: int = Field(ge=1)
    profile_id: Key | None = None
    answers: DevelopmentInput | None = None
    equipment_out: list[Key] = Field(default_factory=list, max_length=100)
    tools_out: list[Key] = Field(default_factory=list, max_length=100)
    assignments: dict[Key, Key] = Field(default_factory=dict, max_length=30)
    criterion: Criteria | None = None
    token: str | None = Field(default=None, max_length=64)


def all_profiles(bundle):
    return {**builtin_profiles(bundle), **store.local_profiles(main.DB)}


def lookup(key, profiles):
    if key not in profiles:
        raise HTTPException(404, "Производственный профиль не найден.")
    return profiles[key]


def profile_summary(profile):
    result = {k: profile[k] for k in ("id", "name", "version", "synthetic", "builtin", "description", "criterion")}
    result["counts"] = (profile["counts"] if "counts" in profile else
                        {kind: len(profile[kind]) for kind in ("equipment", "tools")})
    return result


@router.get("/profiles")
def profiles():
    return [profile_summary(p) for p in all_profiles(main.bundle()).values()]


@router.get("/profiles/{key}")
def profile(key: str):
    data = main.bundle()
    p = lookup(key, all_profiles(data))
    return {"profile": profile_summary(p), "config": export_profile(p, data),
            "catalogs": data["files"] if key == PRESET_ID else []}


@router.post("/profiles")
def create_profile(config: ProfileInput):
    p = configured(uuid4().hex, config, 1)
    store.save_profile(main.DB, p)
    return profile_summary(p)


@router.post("/profiles/{key}")
def edit_profile(key: str, config: ProfileInput, version: int):
    p = lookup(key, all_profiles(main.bundle()))
    if p["builtin"]:
        raise HTTPException(409, "Скопируйте встроенный профиль, чтобы редактировать.")
    if version != p["version"]:
        raise HTTPException(409, "Профиль изменился. Откройте его заново.")
    updated = configured(key, config, version + 1)
    store.save_profile(main.DB, updated, version)
    return profile_summary(updated)


@router.post("/profiles/{key}/copy")
def copy_profile(key: str):
    config = profile(key)["config"]
    config["name"] = config["name"][:220] + " (копия)"
    return create_profile(ProfileInput.model_validate(config))


def short_preset(profile):
    return {k: v for k, v in profile.items() if k not in ("equipment", "tools", "extensions")}


def get_drawing(ref, bundle):
    doc_id, name, pdf = ref
    if pdf is not None:
        return parse_project_pdf(name, pdf)
    doc = next((d for d in bundle["drawings"] if d["id"] == doc_id), None)
    if not doc:
        raise HTTPException(404, "Исходный чертёж проекта отсутствует в комплекте.")
    return doc


def parse_project_pdf(name, pdf):
    if len(pdf) > main.TECH_PDF:
        raise HTTPException(413, "Загрузите PDF до 24 МБ.")
    if not pdf.startswith(b"%PDF-"):
        raise HTTPException(415, "Загрузите PDF.")
    digest = sha256(pdf).hexdigest()
    fragments = []
    try:
        pages = main.read_pdf(pdf, fragments=fragments)
    except Exception:
        raise HTTPException(422, "Не удалось прочитать PDF.") from None
    return {"id": digest[:20], "sha256": digest, "name": name, "pages": pages,
            "fragments": fragments, "uploaded": True, **main.drawing_geometry(pdf, pages)}


def current_source(doc, data, profile):
    # Include real production data only for its enterprise. Other profiles still depend on the
    # case drawing and task; the profile fingerprint separately covers their resource catalog.
    if profile["id"] != PRESET_ID:
        task = data["task"]
        source = write_json({"task": task["paragraphs"], "file": task["file"]})
        data = {**data, "source_version": sha256(source.encode()).hexdigest()}
    return sha256(f"{main.doc_fingerprint(doc,data)}:{RESOURCE_POLICY}".encode()).hexdigest()


def render(doc, data, profile, config):
    started = perf_counter()
    answers = deepcopy(config["answers"])
    if "batch" not in answers and profile.get("batch") is not None:
        answers.update(batch=profile["batch"], batch_source=profile["batch_source"])
    args = DevelopmentInput.model_validate(answers)
    effective = profile_data(profile, data, config["excluded"])
    revision = current_source(doc, data, profile)
    output = develop(doc, effective, config["reviews"], revision, args, short_preset(profile))
    output["preset_revision"] = preset_revision(profile["id"], profile)
    output["resource_policy"] = RESOURCE_POLICY
    output["equipment_identity"] = IDENTITY_POLICY
    output["order_requirements"] = config["requirements"]
    for op in output["operations"]:
        key = op["id"]
        op["review_applies"] = bool((op["review"] or {}).get("checked")
                                    and key not in answers.get("operations", {})
                                    and "batch" not in answers)
        for kind, field in (("equipment", "machine"), ("tools", "tool")):
            confirmed = op["selected_" + field]
            preferred = config["assignments"].get(key) if kind == "equipment" else None
            candidates = op[kind]
            desired = preferred or (confirmed["key"] if confirmed else None)
            choice = (find_machine(candidates, desired) if kind == "equipment"
                      else next((r for r in candidates if r["key"] == desired), None))
            op[field] = choice
            op[field+"_status"] = ("выбран для сравнения" if preferred else "сверено инженером") if choice else "не назначен"
        if key in config["invalidated"]:
            op["invalidated"] = config["invalidated"][key]
            output["questions"].append({"id": "recheck." + key, "status": CHECK, "fields": [],
                "message": f"{op['number']} · {op['invalidated']} Проверьте связанные расчёты и выбор ресурсов."})
    with_recommendations(output)
    output["profile_limits"] = profile.get("limits", [])
    output["summary"]["questions"] = len(output["questions"])
    output["metrics"] = {"elapsed_ms": round(1000 * (perf_counter() - started), 1),
                         "facts": len(output["facts"]), "recommendations": len(output["recommendations"]),
                         "gaps": sum(q["status"] == NEED for q in output["questions"]),
                         "conflicts": sum(q["id"].endswith((".conflict", ".batch")) or
                                          q["id"] in ("production", "planning_load_factor") for q in output["questions"])}
    output["alternatives"] = alternatives(output)
    output["comparison"] = comparison(output, config["criterion"])
    return output


def alternatives(result):
    options = []
    for op in result["operations"]:
        for machine in op["equipment"]:
            if (op["machine"] or {}).get("key") in machine_keys(machine):
                continue
            options.append({"operation": op["id"], "number": op["number"], "machine": machine,
                            "previous": op["machine"], "status": CHECK,
                            "basis": machine.get("identity_note") or
                                     "Кандидат на ту же операцию по профилю. Проверьте паспорт и оснастку.",
                            "invalidates_time": op["time"] is not None})
    return options


def comparison(result, criterion):
    ops = result["operations"]
    complete = bool(ops) and all(o["time"] and o["time"]["t_unit_calc_min"] is not None for o in ops)
    # Totals across mismatched batches or incomparable reference estimates are not equivalent.
    batches = {o["time"]["inputs"].get("batch") for o in ops if o["time"]}
    comparable = complete and len(batches) == 1 and None not in batches
    criteria = {
        "balanced": {"available": True, "note": "Сопоставьте операции, покрытие расчётов и пробелы."},
        "resources": {"available": any(m.get("availability")=="available" for o in ops for m in o["equipment"]),
                      "note": "Учитываются только явно доступные станки."},
        "constraints": {"available": True, "note": "Сопоставьте известные ограничения и нерешённые вопросы."},
        "time": {"available": comparable, "note": "Требуются расчёты всех операций на одну партию."},
        "cost": {"available": False, "note": "Нет сопоставимых стоимостных норм."},
        "setups": {"available": False, "note": "Нет полной ведомости установов."},
    }
    return {"criterion": criterion, "criteria": criteria, "operations": len(ops),
            "with_candidate": sum(bool(o["equipment"]) for o in ops),
            "available_machines": sum(any(m.get("availability")=="available" for m in o["equipment"]) for o in ops),
            "calculated": sum(o["unit_min"] is not None for o in ops),
            "batch": next(iter(batches)) if comparable else None,
            "time": sum(o["time"]["t_unit_calc_min"] for o in ops) if comparable else None}


def make_record(key, version, config, result, event):
    return {"id": key, "version": version, "config": config, "result": result,
            "saved": datetime.now(timezone.utc).isoformat(), "event": event}


def start_project(options, ref, doc, data):
    profile = lookup(options.profile_id, all_profiles(data))
    reviews = main.drafts(doc["id"], doc, data) if profile["id"] == PRESET_ID and not doc.get("uploaded") else {}
    config = {"profile_id": profile["id"], "criterion": options.criterion or profile["criterion"],
              "requirements": options.requirements, "answers": options.conditions.model_dump(exclude_unset=True),
              "excluded": {"equipment": [], "tools": []}, "reviews": reviews,
              "assignments": {}, "invalidated": {}}
    result = render(doc, data, profile, config)
    key = uuid4().hex
    rec = make_record(key, 1, config, result, "Разработка")
    store.append(main.DB, key, rec, 0, ref)
    return rec


@router.get("/work")
def works():
    return store.history(main.DB)


@router.post("/work")
def create_work(options: Start):
    if options.drawing_id is None:
        raise HTTPException(422, "Выберите чертёж.")
    data = main.bundle()
    ref = (options.drawing_id, None, None)
    return start_project(options, ref, get_drawing(ref, data), data)


@router.post("/work/upload")
def upload_work(options: str = Form(...), file: UploadFile = File(...)):
    try:
        start = Start.model_validate_json(options)
    except ValidationError:
        raise HTTPException(422, "Проверьте параметры проекта.") from None
    name = (file.filename or "Чертёж.pdf").replace("\\", "/").rsplit("/", 1)[-1][:180]
    pdf = file.file.read(main.TECH_PDF + 1)
    doc = parse_project_pdf(name, pdf)
    return start_project(start, (None, name, pdf), doc, main.bundle())


@router.get("/work/{key}")
def open_work(key: str, version: int | None = None):
    result = read_snapshot(key, version)
    present_legacy(result["result"])
    return {**result, "history": store.history(main.DB, key)}


def read_snapshot(key, version=None):
    """Project pre-grouping snapshots for display without rewriting the saved decision."""
    record = store.record(main.DB, key, version)
    result, config = record["result"], record["config"]
    if result.get("resource_policy") != RESOURCE_POLICY or result.get("equipment_identity") == IDENTITY_POLICY:
        return record

    excluded = set(config["excluded"]["equipment"])
    blocked = []
    if excluded:
        # Old versions could exclude one PDF row and offer another row of the same
        # model. Recover only the exact excluded keys, never add new candidates.
        data = main.bundle()
        if config["profile_id"] == PRESET_ID:
            catalog = map(machine_row, data["equipment"])
        else:
            profile = all_profiles(data).get(config["profile_id"])
            catalog = profile_data(profile, data, config["excluded"])["profile_equipment"] if profile else []
        blocked = [r for r in catalog if r["key"] in excluded]
    for op in result["operations"]:
        old = op["equipment"]
        op["equipment"] = group_machines([*old, *blocked], excluded)
        if old and not op["equipment"]:
            result["questions"].append({"id": "equipment." + op["id"], "status": NEED, "fields": [],
                                        "message": f"{op['number']} · Кандидатов после исключения модели нет."})
            result["steps"]["equipment"] = NEED
        if op["machine"]:
            choice = find_machine(op["equipment"], op["machine"]["key"])
            if not choice:
                op.update(previous_machine=op["machine"], identity_conflict=True, review_applies=False,
                          invalidated="Ранее исключена та же модель станка. Сверьте назначение заново.",
                          selected_machine=None, machine_status="не назначен", unit_min=None, setup_min=None,
                          time=None, cutting=None)
                result["questions"].append({"id": "recheck." + op["id"], "status": CHECK, "fields": [],
                                            "message": f"{op['number']} · {op['invalidated']}"})
            op["machine"] = choice
    result["alternatives"] = alternatives(result)
    result["comparison"] = comparison(result, config["criterion"])
    result["summary"].update(questions=len(result["questions"]),
                             with_unit_time=sum(o["unit_min"] is not None for o in result["operations"]),
                             with_setup_time=sum(o["setup_min"] is not None for o in result["operations"]))
    with_recommendations(result)
    result["metrics"].update(recommendations=len(result["recommendations"]),
                             gaps=sum(q["status"] == NEED for q in result["questions"]))
    return record


def present_legacy(result):
    if result.get("resource_policy")==RESOURCE_POLICY:
        return
    result["issues"].append("Версия сохранена до обновления правил подбора. Пересчитайте для сверки ресурсов и времени.")
    for op in result["operations"]:
        review=op.get("review") or {}
        if review.get("checked"):
            op["previous_machine"]=review.get("selected_machine")
            op["previous_tool"]=review.get("selected_tool")
        op.update(machine=None,tool=None,equipment=[],tools=[],unit_min=None,setup_min=None,
                  time=None,cutting=None,review_applies=False,invalidated="Ресурсы и время требуют повторной сверки.")
    result["alternatives"]=[]
    result["recommendations"]=[r for r in result["recommendations"] if r["target"] not in ("equipment","tools")]
    result["summary"].update(with_unit_time=0,with_setup_time=0)
    result["comparison"]=comparison(result,result["comparison"]["criterion"])


@router.get("/work/{key}/pdf")
def work_pdf(key: str):
    doc_id, _, pdf = store.drawing_ref(main.DB, key)
    if pdf is None:
        return main.original(doc_id)
    return Response(pdf, media_type="application/pdf", headers={"Content-Disposition": "inline"})


def invalidate(config, keys, message):
    for key in keys:
        config["reviews"].pop(key, None)
        config["answers"].get("operations", {}).pop(key, None)
        config["invalidated"][key] = message


def apply_answers(config, patch):
    updates = patch.model_dump(exclude_unset=True, exclude={"source_revision", "preset_revision", "preset_id"})
    operation_updates = updates.pop("operations", {})
    allowance_updates = updates.pop("allowances", {})
    for key, update in operation_updates.items():
        existing = config["answers"].setdefault("operations", {}).get(key, {})
        config["answers"]["operations"][key] = {
            method: ({**(existing.get(method) or {}), **fields} if fields is not None else None)
            for method, fields in update.items()}
        config["invalidated"].pop(key, None)
    for key, fields in allowance_updates.items():
        old = config["answers"].setdefault("allowances", {}).get(key, {})
        config["answers"]["allowances"][key] = {**old, **fields}
    if "batch" in updates:
        for op in config["answers"].get("operations", {}).values():
            for values in op.values():
                if values is not None:
                    values.pop("batch", None)
        for review in config["reviews"].values():
            for method in ("norm", "public", "calculation"):
                if review.get(method):
                    review[method].pop("batch", None)
    config["answers"].update(updates)


def differences(base, new):
    before = {o["id"]: o for o in base["operations"]}
    after = {o["id"]: o for o in new["operations"]}
    changed = []
    for key in dict.fromkeys([*before, *after]):
        a, b = before.get(key, {}), after.get(key, {})
        fields = {}
        for field in ("machine", "tool"):
            if (a.get(field) or {}).get("key") != (b.get(field) or {}).get("key"):
                fields[field] = [a.get(field), b.get(field)]
        counts = [len(o.get("equipment", ())) for o in (a, b)]
        if counts[0] != counts[1]:
            fields["equipment_count"] = counts
        for field in ("unit_min", "setup_min"):
            if a.get(field) != b.get(field):
                fields[field] = [a.get(field), b.get(field)]
        t1, t2 = [(op.get("time") or {}).get("t_unit_calc_min") for op in (a, b)]
        if t1 != t2:
            fields["t_unit_calc_min"] = [t1, t2]
        if fields or not a or not b or a.get("invalidated") != b.get("invalidated"):
            changed.append({"operation": key, "title": (b or a)["title"], "changes": fields,
                            "warning": b.get("invalidated"), "present": [bool(a), bool(b)]})
    a, b = base["comparison"], new["comparison"]
    same = (a["time"] is not None and b["time"] is not None and a["batch"] == b["batch"]
            and list(before) == list(after)
            and all(before[k]["method"] == after[k]["method"] for k in before))
    return {"operations": changed, "before": a, "after": b, "time_comparable": same,
            "new_questions": [q for q in new["questions"] if q["id"] not in {x["id"] for x in base["questions"]}]}


def simulate(key, request):
    base = read_snapshot(key)
    if request.version != base["version"]:
        raise HTTPException(409, "Проект изменился. Откройте актуальную версию.")
    data = main.bundle()
    doc = get_drawing(store.drawing_ref(main.DB, key), data)
    config = deepcopy(base["config"])
    result = base["result"]
    profile = lookup(request.profile_id or config["profile_id"], all_profiles(data))
    reset = (profile["id"] != config["profile_id"]
             or preset_revision(profile["id"], profile) != result["preset_revision"]
             or current_source(doc, data, profile) != result["source_revision"])
    old_operations = {o["id"]: o for o in result["operations"]}
    for k, op in old_operations.items():
        if op.get("identity_conflict"):
            invalidate(config, [k], op["invalidated"])
            config["assignments"].pop(k, None)
    if reset:
        present_legacy(result)
        config.update(profile_id=profile["id"], excluded={"equipment": [], "tools": []}, assignments={})
        config["answers"].pop("allowances", None)
        config["answers"].pop("blank", None)
        invalidate(config, old_operations, "Изменились профиль или исходники.")
        if request.equipment_out or request.tools_out or request.assignments:
            raise HTTPException(422, "Сначала пересчитайте проект для нового профиля или исходников.")
    if request.criterion:
        config["criterion"] = request.criterion
    elif reset:
        config["criterion"] = profile["criterion"]
    if request.answers and ({"blank", "material", "variant"} & request.answers.model_fields_set):
        config["answers"].pop("allowances", None)
        invalidate(config, old_operations, "Уточнены данные детали или заготовки.")
        config["assignments"].clear()
    # One row key stays canonical for the candidate. A request using any legacy
    # citation means the same exclusion, including on other affected operations.
    canonical = {alias: row["key"] for op in old_operations.values() for row in op["equipment"]
                 for alias in machine_keys(row)}
    for kind, field, keys in (("equipment", "machine", request.equipment_out),
                              ("tools", "tool", request.tools_out)):
        aliases = canonical if kind == "equipment" else {}
        keys = {aliases.get(k, k) for k in keys}
        known = {item["key"] for o in old_operations.values() for item in o[kind]}
        known.update(o[field]["key"] for o in old_operations.values() if o[field])
        if set(keys) - known:
            raise HTTPException(422, "Ресурс отсутствует в текущем проекте.")
        config["excluded"][kind] = sorted(set(config["excluded"][kind]) | set(keys))
        impacted = [k for k, o in old_operations.items() if o[field]
                    and aliases.get(o[field]["key"], o[field]["key"]) in keys]
        invalidate(config, impacted, "Назначенный ресурс недоступен.")
        if kind == "equipment":
            for k in impacted:
                config["assignments"].pop(k, None)
    for k, machine in request.assignments.items():
        op = old_operations.get(k, {})
        choice = find_machine(op.get("equipment", []), machine)
        if not choice or not machine_keys(choice).isdisjoint(config["excluded"]["equipment"]):
            raise HTTPException(422, "Станок не входит в доступные варианты операции.")
        if (op.get("machine") or {}).get("key") not in machine_keys(choice):
            invalidate(config, [k], "Изменено назначение станка.")
            config["assignments"][k] = machine
    if request.answers:
        apply_answers(config, request.answers)
    new = render(doc, data, profile, config)
    token = sha256(write_json([key, base["version"], config, new["source_revision"],
                               new["preset_revision"], IDENTITY_POLICY]).encode()).hexdigest()
    return base, config, new, token


@router.post("/work/{key}/preview")
def preview_work(key: str, request: Changes):
    base, _, new, token = simulate(key, request)
    return {"token": token, "result": new, "diff": differences(base["result"], new)}


@router.post("/work/{key}/apply")
def apply_work(key: str, request: Changes):
    base, config, new, token = simulate(key, request)
    if request.token != token:
        raise HTTPException(409, "Условия изменились. Повторите предварительный расчёт.")
    event = "Смена профиля" if base["config"]["profile_id"] != config["profile_id"] else "Уточнение проекта"
    rec = make_record(key, base["version"] + 1, config, new, event)
    store.append(main.DB, key, rec, base["version"])
    return {**rec, "history": store.history(main.DB, key)}


@router.get("/work/{key}/export.xlsx")
def work_export(key: str, version: int | None = None):
    rec = read_snapshot(key, version)
    p = rec["result"]
    data = main.bundle()
    profile = lookup(rec["config"]["profile_id"], all_profiles(data))
    doc = get_drawing(store.drawing_ref(main.DB, key), data)
    if (p["source_revision"] != current_source(doc, data, profile)
            or p["preset_revision"] != preset_revision(profile["id"], profile)):
        raise HTTPException(409, "Исходники или профиль изменились. Пересчитайте проект перед выгрузкой.")
    return Response(project_workbook(rec), media_type="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
                    headers={"Content-Disposition": 'attachment; filename="TechnoAI-project.xlsx"'})


def project_workbook(record):
    result = record["result"]
    profile = result["preset"]
    header = [["Проект технологического процесса", "Требует проверки инженером"],
              ["Деталь", result["drawing"].get("title")], ["Исполнение", (result["variant"] or {}).get("variant")],
              ["Материал", result["material"]["value"]], ["Профиль", profile["name"]],
              ["Версия профиля", profile["version"]], ["Ревизия профиля", result["preset_revision"]],
              ["Версия проекта", record["version"]], ["Источник чертежа", result["drawing"]["file"]],
              ["Заготовка", (result["blank"] or {}).get("title")],
              ["Требования заказа", result["order_requirements"]]]
    route = [["№", "Операция", "Выбранный станок", "Выбранный инструмент", "Тшт", "Тпз", "Тшт-к",
              "Ограничение или статус", "Источник станка", "Источник инструмента", "Подтверждение инженера"]]
    for o in result["operations"]:
        machine, tool = o["machine"] or {}, o["tool"] or {}
        duration=o["time"] or {}
        status=o.get("invalidated") or "Требует проверки"
        if o.get("turning_scope") and duration.get("t_setup_min") is None:
            status += " · Тпз не подтверждено"
        if o.get("turning_scope") and o["unit_min"] is None:
            status += " · Тшт не подтверждено"
        route.append([o["number"], o["title"], machine.get("name", machine.get("excerpt","Не назначен")), tool.get("name","Не назначен"),
                      o["unit_min"], o["setup_min"], duration.get("t_unit_calc_min"),
                      status+" · Станок: "+o.get("machine_status","не назначен"), cursor(machine.get("source") or machine) if machine else "",
                      cursor(tool.get("source")) if tool else "",
                      "Сверено в исходном экспертном решении" if o.get("review_applies") else "Не подтверждено"])
    notes = [["ID", "Статус", "Замечание"]] + [[q["id"], q["status"], q["message"]] for q in result["questions"]]
    basis = [["Назначение", "Решение", "Основание", "Источники", "Ограничения", "Статус"]] + [
        [r["target"], r["decision"], r["basis"], " / ".join(cursor(s) if isinstance(s, dict) else s for s in r["sources"]),
         " / ".join(r["limits"]), r["status"]] for r in result["recommendations"]]
    sheets=[("Проект",header),("Маршрут",route),("Вопросы",notes),("Обоснования",basis)]
    for o in result["operations"]:
        if o.get("turning_scope"):
            rows=turning_evidence_rows(o,o["review"] or {},o["time"] or {})
            sheets.append(("Входы 010",[["Операция","Сведение","Значение","Основание"]]+rows))
    return xlsx(sheets)


# The application also imports this router. Resolve its shared database and source
# configuration after route registration so either import order is valid.
from . import main
