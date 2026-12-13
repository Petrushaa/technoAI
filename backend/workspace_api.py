import json

from fastapi import APIRouter, HTTPException
from fastapi.responses import Response
from pydantic import BaseModel, Field

from .workspace import Workspace, STEPS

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


class NewProject(BaseModel):
    name: str = Field(default="Заказ", max_length=120)


class Params(BaseModel):
    batch: int | None = Field(default=None, ge=1, le=100000)
    variants: dict[str, str] | None = None
    name: str | None = Field(default=None, max_length=120)


class FieldValue(BaseModel):
    field: str = Field(max_length=80)
    value: str | float | int | None = None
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


class Ops(BaseModel):
    operations: list[Op] = Field(max_length=60)


class AgentReply(BaseModel):
    reply: str = Field(max_length=65536)


@router.get("/api/ws/projects")
def projects():
    return ws().projects()


@router.post("/api/ws/projects")
def create(body: NewProject):
    pid = ws().create(body.name)
    return ws().overview(pid)


@router.get("/api/ws/projects/{pid}")
def overview(pid: str):
    return guard(lambda: ws().overview(pid))


@router.delete("/api/ws/projects/{pid}")
def delete(pid: str):
    ws().delete_project(pid)
    return {"ok": True}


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
            st = ws().compute(pid, part, n, st)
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
                st = ws().compute(pid, part, k, st)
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
