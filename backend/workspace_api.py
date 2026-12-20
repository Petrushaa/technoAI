import json
import os
from secrets import compare_digest
from hashlib import sha256

from fastapi import APIRouter, File, Form, Header, HTTPException, UploadFile
from fastapi.responses import FileResponse, Response
from pydantic import BaseModel, ConfigDict, Field, StrictBool, field_validator

from .workspace import Workspace, STEPS, UPLOAD_LIMIT

router = APIRouter()
WS: Workspace | None = None


def ws():
    if WS is None:
        raise HTTPException(503, "Проекты не инициализированы")
    return WS


def guard(fn):
    try:
        return fn()
    except KeyError as exc:
        raise HTTPException(404, f"Не найдено: {exc}")
    except ValueError as exc:
        raise HTTPException(422, str(exc))


def step_no(n):
    if n not in range(1, len(STEPS) + 1):
        raise HTTPException(404, "Нет такого шага")
    return n


class ModelConsent(BaseModel):
    allow_external: bool = False


class StageQuestion(BaseModel):
    model_config = ConfigDict(extra="forbid")

    question: str = Field(min_length=1, max_length=1200)
    allow_external: StrictBool = False
    include_fields: StrictBool = False
    attachment_snapshot: str | None = Field(default=None, pattern=r"^[0-9a-f]{64}$")


class TrashAction(BaseModel):
    confirmed: StrictBool = False


class NewProject(BaseModel):
    name: str = Field(default="Заказ", max_length=120)
    source: str = Field(default="kit", pattern="^(kit|upload)$")


class Params(BaseModel):
    batch: int | None = Field(default=None, ge=1, le=100000)
    variants: dict[str, str] | None = None
    name: str | None = Field(default=None, max_length=120)


class FieldValue(BaseModel):
    field: str = Field(max_length=80)
    value: str | float | int | None = None

    @field_validator("value", mode="before")
    @classmethod
    def reject_boolean(cls, value):
        if isinstance(value, bool):
            raise ValueError("Укажите значение поля, логический флаг недопустим.")
        return value
    note: str | None = Field(default=None, max_length=400)


class Confirm(BaseModel):
    fields: list[str] | None = None


class Skip(BaseModel):
    field: str = Field(max_length=80)
    reason: str = Field(default="", max_length=400)


class Proposal(BaseModel):
    field: str = Field(max_length=80)


class Op(BaseModel):
    id: str | None = Field(default=None, max_length=24)
    number: str | None = Field(default=None, max_length=6)
    title: str = Field(max_length=160)
    origin: str | None = Field(default=None, max_length=10)
    kind: str | None = Field(default=None, max_length=24)


class Ops(BaseModel):
    operations: list[Op] = Field(max_length=60)


class AgentReply(BaseModel):
    reply: str = Field(max_length=65536)


@router.get("/api/ws/projects")
def projects():
    return ws().projects()


@router.get("/api/ws/project-trash")
def project_trash():
    return ws().project_trash()


@router.post("/api/ws/projects/{pid}/archive")
def archive_project(pid: str, body: TrashAction):
    if not body.confirmed:
        raise HTTPException(422, "Подтвердите перенос проекта в корзину.")
    guard(lambda: ws().set_project_archived(pid, True))
    return {"ok": True}


@router.post("/api/ws/projects/{pid}/restore")
def restore_project(pid: str, body: TrashAction):
    if not body.confirmed:
        raise HTTPException(422, "Подтвердите восстановление проекта.")
    guard(lambda: ws().set_project_archived(pid, False))
    return {"ok": True}


@router.post("/api/ws/projects")
def create(body: NewProject):
    pid = ws().create(body.name, body.source)
    return {**ws().overview(pid), "delete_key": ws().issue_delete_key(pid)}


MAX_FILES = 40


def read_uploads(files):
    if len(files) > MAX_FILES:
        raise HTTPException(413, f"За раз можно загрузить до {MAX_FILES} файлов.")
    items = []
    for f in files:
        body = f.file.read(UPLOAD_LIMIT + 1)
        items.append((f.filename, body))
    return items


@router.post("/api/ws/projects/upload")
def create_from_files(name: str = Form(default="Заказ", max_length=120), files: list[UploadFile] = File(...)):
    """Новый проект сразу из загруженных файлов: чертежи, каталог оборудования, склад, ТЗ."""
    items = read_uploads(files)
    pid = ws().create(name, "upload")
    result = ws().add_files(pid, items)
    return {"upload": {k: result[k] for k in ("saved", "refused")},
            **ws().overview(pid), "delete_key": ws().issue_delete_key(pid)}


@router.get("/api/ws/projects/{pid}/files")
def project_files(pid: str):
    return guard(lambda: ws().files(pid))


@router.post("/api/ws/projects/{pid}/files")
def add_files(pid: str, files: list[UploadFile] = File(...)):
    items = read_uploads(files)
    return guard(lambda: ws().add_files(pid, items))


@router.delete("/api/ws/projects/{pid}/files/{file_id}")
def remove_file(pid: str, file_id: str):
    return guard(lambda: ws().remove_file(pid, file_id))


@router.api_route("/api/ws/projects/{pid}/files/{file_id}", methods=["GET", "HEAD"])
def open_file(pid: str, file_id: str):
    path = guard(lambda: ws().file_path(pid, file_id))
    if not path.is_file():
        raise HTTPException(404, "Файл не найден")
    kind = {".pdf": "application/pdf",
            ".xlsx": "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
            ".docx": "application/vnd.openxmlformats-officedocument.wordprocessingml.document"}.get(path.suffix.lower(),
                                                                                                    "application/octet-stream")
    return FileResponse(path, media_type=kind, filename=path.name,
                        content_disposition_type="inline" if kind == "application/pdf" else "attachment")


@router.post("/api/ws/projects/{pid}/files/{file_id}/share-equipment")
def publish_approved_equipment(pid: str, file_id: str):
    """Only the fixed catalog approved for all projects may be published."""
    from . import plant_api
    def go():
        details = next((f for f in ws().files(pid)["files"] if f["id"] == file_id), None)
        if not details or details["role"] != "Каталог оборудования":
            raise ValueError("Нужен файл из категории «Каталог оборудования».")
        path = ws().file_path(pid, file_id)
        if not path.is_file():
            raise KeyError(file_id)
        if plant_api.STORE is None:
            raise HTTPException(503, "Справочник оборудования не запущен.")
        return plant_api.STORE.publish_shared_equipment(path.read_bytes())
    return guard(go)


@router.get("/api/ws/projects/{pid}")
def overview(pid: str):
    return guard(lambda: ws().overview(pid))


@router.delete("/api/ws/projects/{pid}")
def delete(pid: str, x_project_delete_key: str = Header(default="", max_length=200)):
    admin = os.getenv("TECHNOAI_PROJECT_DELETE_KEY", "")
    supplied = x_project_delete_key
    is_admin = len(admin) >= 24 and compare_digest(admin.encode(), supplied.encode())
    if not is_admin and not ws().can_delete(pid, supplied):
        raise HTTPException(403, "Этот проект можно удалить из браузера, где он создан, или с ключом администратора.")
    def go():
        ws().project_row(pid)
        ws().delete_project(pid)
        return {"ok": True}
    return guard(go)


@router.patch("/api/ws/projects/{pid}")
def params(pid: str, body: Params):
    def go():
        changes = body.model_dump(exclude_unset=True)
        if "name" in changes:
            ws().rename(pid, changes.pop("name") or "Заказ")
        if changes:
            ws().set_params(pid, changes)
        return ws().overview(pid)
    return guard(go)


@router.post("/api/ws/projects/{pid}/run")
def run(pid: str):
    return guard(lambda: (ws().run_all(pid), ws().overview(pid))[1])


@router.post("/api/ws/projects/{pid}/parts/{part}/run")
def run_part(pid: str, part: str):
    def go():
        st = ws().state(pid, part)
        for n, _, _ in STEPS:
            st = ws().compute(pid, part, n, st, reopen_review=True)
        return ws().step_view(pid, part, 1)
    return guard(go)


@router.get("/api/ws/projects/{pid}/parts/{part}/steps/{n}")
def step(pid: str, part: str, n: int):
    return guard(lambda: ws().step_view(pid, part, step_no(n)))


@router.post("/api/ws/projects/{pid}/parts/{part}/steps/{n}/compute")
def compute(pid: str, part: str, n: int):
    def go():
        st = ws().state(pid, part)
        for k in range(1, step_no(n) + 1):
            if k == n or not st["steps"].get(str(k), {}).get("computed_at"):
                st = ws().compute(pid, part, k, st, reopen_review=(k == n))
        return ws().step_view(pid, part, n)
    return guard(go)


@router.post("/api/ws/projects/{pid}/parts/{part}/steps/{n}/value")
def set_value(pid: str, part: str, n: int, body: FieldValue):
    return guard(lambda: (ws().set_value(pid, part, step_no(n), body.field, body.value, body.note),
                          ws().step_view(pid, part, n))[1])


@router.post("/api/ws/projects/{pid}/parts/{part}/steps/{n}/skip")
def skip(pid: str, part: str, n: int, body: Skip):
    return guard(lambda: (ws().skip(pid, part, step_no(n), body.field, body.reason), ws().step_view(pid, part, n))[1])


@router.post("/api/ws/projects/{pid}/parts/{part}/steps/{n}/confirm")
def confirm(pid: str, part: str, n: int, body: Confirm):
    return guard(lambda: (ws().confirm(pid, part, step_no(n), body.fields), ws().step_view(pid, part, n))[1])


@router.post("/api/ws/projects/{pid}/parts/{part}/steps/{n}/accept")
def accept(pid: str, part: str, n: int, body: Proposal):
    return guard(lambda: (ws().accept_proposal(pid, part, step_no(n), body.field), ws().step_view(pid, part, n))[1])


@router.put("/api/ws/projects/{pid}/parts/{part}/operations")
def operations(pid: str, part: str, body: Ops):
    return guard(lambda: (ws().set_ops(pid, part, [o.model_dump() for o in body.operations]),
                          ws().step_view(pid, part, 2))[1])


@router.get("/api/ws/projects/{pid}/parts/{part}/steps/{n}/agent-packet")
def agent_packet(pid: str, part: str, n: int):
    return guard(lambda: ws().agent_packet(pid, part, step_no(n)))


@router.post("/api/ws/projects/{pid}/parts/{part}/steps/{n}/agent-reply")
def agent_reply(pid: str, part: str, n: int, body: AgentReply):
    def go():
        text = body.reply.strip()
        if text.startswith("```"):
            text = text.strip("`")
            text = text[text.find("{"):]
        try:
            reply = json.loads(text)
        except json.JSONDecodeError:
            raise ValueError("Ответ агента не читается как JSON. Скопируйте ответ целиком.")
        result = ws().agent_reply(pid, part, step_no(n), reply)
        return {"result": result, "view": ws().step_view(pid, part, n)}
    return guard(go)


@router.get("/api/ws/agent")
def agent_status():
    from . import openai_agent
    return openai_agent.status()


@router.post("/api/ws/projects/{pid}/parts/{part}/steps/{n}/agent-ask")
def agent_ask(pid: str, part: str, n: int):
    """Один щелчок: пакет шага уходит в ChatGPT, ответ проверяется и раскладывается по полям."""
    from . import openai_agent
    n = step_no(n)
    packet = guard(lambda: ws().agent_packet(pid, part, n))
    try:
        reply, model = openai_agent.ask(packet)
    except openai_agent.AgentUnavailable as exc:
        raise HTTPException(503, str(exc))
    except openai_agent.AgentError as exc:
        raise HTTPException(502, str(exc))
    result = guard(lambda: ws().agent_reply(pid, part, n, reply))
    return {"result": result, "model": model, "view": ws().step_view(pid, part, n)}


# This is a fixed list of typed, engineering fields, not a filter on names
# imported from documents, user notes, or catalog records.
_QUESTION_STAGE1_FIELDS = {
    "mass": ("Масса детали", "кг"),
    "part_d": ("Наружный диаметр детали", "мм"),
    "part_l": ("Длина готовой детали", "мм"),
    "blank_d": ("Диаметр заготовки", "мм"),
    "blank_l": ("Длина заготовки", "мм"),
}
_QUESTION_OP_FIELDS = {
    6: {"d": ("Диаметр", "мм"), "l": ("Длина", "мм"), "i": ("Число проходов", ""),
        "v": ("Скорость резания", "м/мин"), "n": ("Частота вращения", "об/мин")},
    8: {"to": ("Основное время То", "мин"), "tv": ("Вспомогательное время Тв", "мин"),
        "a": ("Обслуживание и отдых", "%"), "tsht": ("Штучное время Тшт", "мин"),
        "tpz": ("Подготовительно-заключительное время Тпз", "мин"),
        "tshtk": ("Штучно-калькуляционное время Тшт-к", "мин")},
}
_QUESTION_FIELD_LIMIT = 12


def question_attachment(view, n):
    allowed = _QUESTION_STAGE1_FIELDS if n == 1 else _QUESTION_OP_FIELDS.get(n, {})
    if not allowed:
        return []
    ops = {op["id"]: i for i, op in enumerate(view.get("operations", []), 1)}
    fields = []
    for field in view.get("fields", []):
        value = field.get("value")
        if (type(value) not in (int, float) or not -1e12 <= value <= 1e12
                or field.get("kind") != "number" or field.get("context_only")
                or field.get("status") in ("skipped", "empty")):
            continue
        key = field["id"]
        prefix = ""
        if n != 1:
            op = field.get("op")
            if op not in ops or not key.startswith(op + ":"):
                continue
            key = key[len(op) + 1:]
            prefix = f"Операция {ops[op]} по порядку · "
        if key in allowed:
            label, unit = allowed[key]
            fields.append({"label": prefix + label, "value": value, "unit": unit})
        if len(fields) >= _QUESTION_FIELD_LIMIT:
            break
    return fields


def attachment_snapshot(pid, part, n, fields):
    # Consistency check, not an authorization credential: recompute from the
    # actual server-side part and never take field values from the caller.
    content = json.dumps([pid, part, n, fields], ensure_ascii=False, sort_keys=True)
    return sha256(content.encode("utf-8")).hexdigest()


@router.get("/api/ws/projects/{pid}/parts/{part}/steps/{n}/question-attachment")
def preview_question_attachment(pid: str, part: str, n: int, response: Response):
    n = step_no(n)
    view = guard(lambda: ws().step_view(pid, part, n))
    fields = question_attachment(view, n)
    response.headers["Cache-Control"] = "no-store"
    return {"fields": fields, "snapshot": attachment_snapshot(pid, part, n, fields)}


@router.post("/api/ws/projects/{pid}/parts/{part}/steps/{n}/ask-question")
def ask_question(pid: str, part: str, n: int, body: StageQuestion):
    from . import openai_agent, question_budget
    question = body.question.strip()
    if not body.allow_external or not question:
        raise HTTPException(422, "Введите вопрос и подтвердите отправку в настроенный ИИ-сервис.")
    n = step_no(n)
    view = guard(lambda: ws().step_view(pid, part, n))
    context = {"stage": n, "title": view["step"]["title"]}
    if body.include_fields:
        fields = question_attachment(view, n)
        snapshot = attachment_snapshot(pid, part, n, fields)
        if not fields or not body.attachment_snapshot or not compare_digest(snapshot, body.attachment_snapshot):
            raise HTTPException(409, "Вложение изменилось или недоступно. Откройте скрепку заново или отправьте только вопрос.")
        context["fields"] = fields
    glossary = openai_agent.stage_glossary(question, n)
    if glossary is not None:
        return {"answer": glossary, "model": "Справка TechnoAI"}
    try:
        with question_budget.budget.slot():
            answer, model = openai_agent.explain(question, context)
    except question_budget.QuestionBudgetExceeded as exc:
        raise HTTPException(429, "Лимит вопросов для демо исчерпан. Попробуйте позже.") from exc
    except openai_agent.AgentUnavailable as exc:
        raise HTTPException(503, str(exc)) from exc
    except openai_agent.AgentError as exc:
        raise HTTPException(502, str(exc)) from exc
    return {"answer": answer, "model": model}


@router.post("/api/ws/projects/{pid}/parts/{part}/steps/{n}/ai-draft")
def ai_draft(pid: str, part: str, n: int, body: ModelConsent):
    from . import ai_draft as draft_rules, openai_agent
    n = step_no(n)
    if n != 8 and not body.allow_external:
        raise HTTPException(422, "Подтвердите отправку данных детали в настроенный ИИ-сервис.")
    packet = guard(lambda: ws().draft_packet(pid, part, n))
    if n == 8:
        sources = packet["data"]["norm_sources"]
        estimates = [x for fid in packet["data"]["eligible"]
                     if (x := draft_rules.norm_candidate(fid, sources[fid.rsplit(":", 1)[0]]))]
        result = guard(lambda: ws().apply_draft(pid, part, n, {"estimates": estimates, "remarks": []},
                                               None, packet["fingerprint"]))
        return {"result": {**result, "from_sources": True}, "model": None, "view": ws().step_view(pid, part, n)}
    try:
        reply, model = openai_agent.ask(packet)
    except openai_agent.AgentUnavailable as exc:
        raise HTTPException(503, str(exc))
    except openai_agent.AgentError as exc:
        raise HTTPException(502, str(exc))
    result = guard(lambda: ws().apply_draft(pid, part, n, reply, model, packet["fingerprint"]))
    return {"result": result, "model": model, "view": ws().step_view(pid, part, n)}


@router.post("/api/ws/projects/{pid}/parts/{part}/drawing-vision")
def drawing_vision(pid: str, part: str, body: ModelConsent):
    from . import drawing_vision, openai_agent
    if not body.allow_external:
        raise HTTPException(422, "Подтвердите отправку страниц чертежа в настроенный ИИ-сервис.")
    guard(lambda: ws().step_view(pid, part, 1))  # This id must be a drawing, not just any uploaded file.
    path = guard(lambda: ws().file_path(pid, part))
    if not path.is_file():
        raise HTTPException(404, "Чертёж не найден.")
    digest = sha256(path.read_bytes()).hexdigest()
    try:
        result, model = drawing_vision.extract(path)
    except openai_agent.AgentUnavailable as exc:
        raise HTTPException(503, str(exc))
    except openai_agent.AgentError as exc:
        raise HTTPException(502, str(exc))
    except ValueError as exc:
        raise HTTPException(422, str(exc))
    found = guard(lambda: ws().save_drawing_vision(pid, part, result, model, digest))
    return {"model": model, "drawing_vision": {**result, "blank_dimensions": found}}


@router.get("/api/ws/projects/{pid}/export/summary.xlsx")
def export_summary(pid: str):
    from .ws_export import summary_workbook
    body = guard(lambda: summary_workbook(ws(), pid))
    return Response(body, media_type="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
                    headers={"Content-Disposition": "attachment; filename=TechnoAI-Tsht-Tpz.xlsx"})


@router.get("/api/ws/projects/{pid}/parts/{part}/export.xlsx")
def export_part(pid: str, part: str):
    from .ws_export import part_workbook
    body = guard(lambda: part_workbook(ws(), pid, part))
    return Response(body, media_type="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
                    headers={"Content-Disposition": "attachment; filename=TechnoAI-part.xlsx"})
