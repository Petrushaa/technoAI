from contextvars import ContextVar

from fastapi import APIRouter, HTTPException, Request
from pydantic import BaseModel, Field

from .plant_store import (PlantStore, filter_machines, filter_stock, KIND_LABEL, TOOL_KIND_LABEL)

STORE: PlantStore | None = None
PROJECT = ContextVar("plant_project", default=None)


async def project_param(request: Request):
    """Справочники завода свои у каждого проекта: ?project=<id>. Без него — общий комплект."""
    PROJECT.set(request.query_params.get("project") or None)


from fastapi import Depends  # noqa: E402
router = APIRouter(dependencies=[Depends(project_param)])


def store():
    pid = PROJECT.get()
    if pid:
        from . import workspace_api
        ws = workspace_api.ws()
        try:
            ws.project_row(pid)
        except KeyError:
            raise HTTPException(404, "Проект не найден")
        return ws.plant_for(pid)
    if STORE is None:
        raise HTTPException(503, "Справочники не инициализированы")
    return STORE


class MachineIn(BaseModel):
    section: str | None = Field(default=None, max_length=80)
    table: str | None = Field(default=None, max_length=10)
    group: str | None = Field(default=None, max_length=200)
    name: str | None = Field(default=None, max_length=200)
    model: str | None = Field(default=None, max_length=60)
    quantity: int | None = Field(default=None, ge=0, le=999)
    cnc: str | None = Field(default=None, max_length=80)
    kind: str | None = Field(default=None, max_length=20)
    available: bool | None = None
    note: str | None = Field(default=None, max_length=500)
    max_diameter_mm: float | None = Field(default=None, ge=0, le=20000)
    max_length_mm: float | None = Field(default=None, ge=0, le=50000)
    table_mm: str | None = Field(default=None, max_length=60)
    max_part_mm: str | None = Field(default=None, max_length=60)
    max_mass_kg: float | None = Field(default=None, ge=0, le=1000000)
    range: str | None = Field(default=None, max_length=60)


class StockIn(BaseModel):
    name: str | None = Field(default=None, max_length=300)
    unit: str | None = Field(default=None, max_length=10)
    quantity: float | None = Field(default=None, ge=0, le=10_000_000)
    kind: str | None = Field(default=None, max_length=20)
    note: str | None = Field(default=None, max_length=500)


class Adjust(BaseModel):
    delta: float = Field(ge=-1_000_000, le=1_000_000)


def _page(items, offset, limit):
    return items[offset:offset + limit]


@router.get("/api/plant/machines")
def machines(q: str = "", section: str = "", kind: str = "", cnc: bool | None = None, working: bool | None = None,
             diameter: float | None = None, length: float | None = None, offset: int = 0, limit: int = 400):
    s = store()
    items = s.all("machine")
    found = filter_machines(items, q=q[:120], section=section, kind=kind, cnc=cnc, working=working,
                            diameter=diameter, length=length)
    return {"total": len(items), "found": len(found), "items": _page(found, max(0, offset), min(limit, 1000)),
            "sections": sorted({m["section"] for m in items if m.get("section")}),
            "kinds": KIND_LABEL, "meta": s.meta("machine")}


@router.get("/api/plant/stock")
def stock_list(q: str = "", kind: str = "", in_stock: bool | None = None, edited: bool | None = None,
               offset: int = 0, limit: int = 200):
    s = store()
    items = s.all("stock")
    found = filter_stock(items, q=q[:120], kind=kind, in_stock=in_stock, edited=edited)
    return {"total": len(items), "found": len(found), "items": _page(found, max(0, offset), min(limit, 1000)),
            "kinds": TOOL_KIND_LABEL, "meta": s.meta("stock")}


def _kind(path_kind):
    if path_kind not in ("machines", "stock"):
        raise HTTPException(404, "Нет такого справочника")
    return "machine" if path_kind == "machines" else "stock"


def _guard(fn):
    try:
        return fn()
    except KeyError:
        raise HTTPException(404, "Позиция не найдена")
    except ValueError as exc:
        raise HTTPException(409, str(exc))


@router.patch("/api/plant/machines/{key}")
def machine_patch(key: str, body: MachineIn):
    return _guard(lambda: store().update("machine", key, body.model_dump(exclude_unset=True)))


@router.patch("/api/plant/stock/{key}")
def stock_patch(key: str, body: StockIn):
    return _guard(lambda: store().update("stock", key, body.model_dump(exclude_unset=True)))


@router.post("/api/plant/machines")
def machine_add(body: MachineIn):
    if not (body.name or body.model):
        raise HTTPException(422, "Укажите наименование или модель")
    return store().add("machine", body.model_dump())


@router.post("/api/plant/stock")
def stock_add(body: StockIn):
    if not body.name:
        raise HTTPException(422, "Укажите наименование")
    return store().add("stock", body.model_dump())


@router.post("/api/plant/{path_kind}/{key}/adjust")
def adjust(path_kind: str, key: str, body: Adjust):
    return _guard(lambda: store().adjust(_kind(path_kind), key, body.delta))


@router.delete("/api/plant/{path_kind}/{key}")
def delete(path_kind: str, key: str):
    _guard(lambda: store().delete(_kind(path_kind), key))
    return {"ok": True}


@router.post("/api/plant/{path_kind}/{key}/reset")
def reset_one(path_kind: str, key: str):
    return _guard(lambda: store().reset(_kind(path_kind), key))


@router.post("/api/plant/{path_kind}/reset")
def reset_all(path_kind: str):
    store().reset(_kind(path_kind))
    return {"ok": True}


@router.post("/api/plant/{path_kind}/undo")
def undo(path_kind: str):
    result = store().undo(_kind(path_kind))
    if not result:
        raise HTTPException(409, "Отменять нечего")
    return result


@router.get("/api/plant/{path_kind}/history")
def history(path_kind: str, key: str | None = None):
    return store().history(_kind(path_kind), key)
