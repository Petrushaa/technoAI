"""Enterprise profiles extend presets and project isolated resources into the engine."""
import json
from typing import Annotated, Literal

from pydantic import Field, JsonValue, model_validator

from .engine import STAGES, reference, stable_key
from .equipment_identity import machine_sources
from .production import Answers, PRESETS, PRESET_ID

Name = Annotated[str, Field(min_length=1, max_length=240)]
Method = Literal["allowance", "calculation", "norm", "public"]
Criteria = Literal["balanced", "resources", "constraints", "time", "cost", "setups"]


class Resource(Answers):
    name: Name
    stages: list[Name] = Field(min_length=1, max_length=20)
    source: Name
    availability: Literal["unknown", "available", "unavailable"] = "unknown"
    quantity: float | None = Field(default=None, ge=0)

    @model_validator(mode="after")
    def check_stages(self):
        if set(self.stages) - STAGES.keys():
            raise ValueError("В ресурсе указана неизвестная операция.")
        return self


class ProfileInput(Answers):
    name: Name
    description: str = Field(default="", max_length=600)
    production: Name
    synthetic: bool = False
    sections: list[Name] = Field(default_factory=list, max_length=100)
    technologies: list[Name] = Field(default_factory=list, max_length=100)
    fixtures: list[Name] = Field(default_factory=list, max_length=100)
    norms: list[Name] = Field(default_factory=list, max_length=100)
    limits: list[Name] = Field(default_factory=list, max_length=100)
    equipment: list[Resource] = Field(default_factory=list, max_length=1000)
    tools: list[Resource] = Field(default_factory=list, max_length=1000)
    planning_load_factor: float | None = Field(default=None, gt=0, le=1)
    batch: int | None = Field(default=None, gt=0, le=10000000)
    batch_source: str = Field(default="", max_length=400)
    source_date: str | None = Field(default=None, pattern=r"^\d{4}-\d{2}-\d{2}$")
    methods: list[Method] = Field(default_factory=lambda: ["allowance", "calculation", "norm", "public"], max_length=4)
    criterion: Criteria = "balanced"
    extensions: dict[str, JsonValue] = Field(default_factory=dict, max_length=25)

    @model_validator(mode="after")
    def check_profile(self):
        if self.batch is not None and not self.batch_source:
            raise ValueError("Для партии укажите основание.")
        for rows in (self.equipment, self.tools):
            if len({item.name.casefold() for item in rows}) != len(rows):
                raise ValueError("Названия ресурсов в одном списке должны быть уникальными.")
        return self


def sample(name, stages, quantity=None):
    return {"name": name, "stages": stages.split(), "source": "Синтетический профиль",
            "availability": "unknown", "quantity": quantity}


def builtin_profiles(bundle):
    hydro = {**PRESETS[PRESET_ID], "version": 1, "synthetic": False, "builtin": True,
             "description": "Исходный комплект кейса. Остатки инструмента исторические.",
             "sections": ["Механическая обработка", "Литейный участок №9", "Термозаготовительный участок №1"],
             "technologies": ["Точение", "Шлицефрезерование", "Литьё", "Термообработка"],
             "fixtures": [], "norms": ["Методика Горбацевича", "Справочные карты Минтруда"],
             "limits": ["Каталог и склад не подтверждают фактическую доступность."],
             "source_date": bundle["stock"]["date"], "criterion": "balanced",
             "counts": {"equipment": len(bundle["equipment"]), "tools": len(bundle["stock"]["rows"])}}
    modern = ProfileInput.model_validate({
        "name": "Современное предприятие (синтетическое)", "production": "Мелкосерийное",
        "synthetic": True, "sections": ["Механообработка", "Контроль"],
        "technologies": ["Точение", "Шлицефрезерование", "Растачивание"], "equipment": [
            sample("Учебный токарный центр М-1", "turn thread"),
            sample("Учебный токарный центр М-2", "turn"),
            sample("Учебный комплекс М-3", "bore mill spline"),
            sample("Учебная КИМ М-4", "control"),
        ], "tools": [sample("Учебная пластина М", "turn", 8), sample("Учебная фреза М", "mill spline", 4)],
        "limits": ["Термообработка в синтетическом профиле отсутствует."],
    })
    limited = ProfileInput.model_validate({
        "name": "Ограниченный парк (синтетическое)", "production": "Единичное",
        "synthetic": True, "sections": ["Механический участок"], "technologies": ["Точение"],
        "equipment": [sample("Учебный универсальный станок О-1", "turn thread")],
        "tools": [sample("Учебный резец О", "turn", 1)],
        "limits": ["Нет шлицефрезерного станка и средств координатных измерений."],
    })
    return {PRESET_ID: hydro,
            "demo-modern": configured("demo-modern", modern, 1, True),
            "demo-limited": configured("demo-limited", limited, 1, True)}


def configured(key, model, version, builtin=False):
    return {**model.model_dump(), "id": key, "version": version, "builtin": builtin,
            "references": {}, "settings": {"draft_only": True, "stock_is_snapshot": True}}


def export_profile(profile, bundle):
    result = {k: v for k, v in profile.items() if k in ProfileInput.model_fields}
    if profile["id"] == PRESET_ID:
        from .engine import equipment_for, tools_for
        for field in ("equipment", "tools"):
            resources = {}
            for stage in STAGES:
                if field == "equipment":
                    candidates = equipment_for(stage, {"casting": False}, bundle)
                    if stage == "blank":
                        candidates += equipment_for(stage, {"casting": True}, bundle)
                else:
                    candidates = tools_for(stage, bundle)
                for row in candidates:
                    name = row.get("name", row.get("excerpt"))[:240]
                    source = row.get("source", row)
                    location = " · ".join(str(x) for x in
                                          (source.get("file"), source.get("page"), source.get("section")) if x)
                    if row.get("source_rows"):
                        location = "; ".join(f"{r['file']} · стр. {r['page']}: {r['excerpt']}"
                                             for r in machine_sources(row))
                    item = resources.setdefault(name.casefold(), {
                        "name": name, "source": location[:240],
                        "quantity": max(0, row["quantity"]) if row.get("quantity") is not None else None, "stages": []})
                    if stage not in item["stages"]:
                        item["stages"].append(stage)
            result[field] = list(resources.values())
        result["source_date"] = None
    return ProfileInput.model_validate(result).model_dump()


def profile_data(profile, bundle, excluded):
    data = {**bundle, "excluded_equipment": set(excluded["equipment"]), "excluded_tools": set(excluded["tools"])}
    if profile["id"] == PRESET_ID:
        return data
    # Keep drawing and task evidence while disconnecting case production catalogs and conditions.
    data.update(task={**bundle["task"], "production": None, "load_factor": None}, curated={},
                equipment=[], stock={"file": None, "rows": [], "date": profile["source_date"]},
                files=[f for f in bundle["files"] if f["role"] in ("Чертёж", "Техническое задание")],
                warnings=[])
    for kind in ("equipment", "tools"):
        rows = []
        for res in profile[kind]:
            if res["availability"] == "unavailable" or (kind == "tools" and res["quantity"] == 0):
                continue
            key = stable_key(profile["id"], kind, res["name"])
            source = reference(res["source"], excerpt=res["name"])
            rows.append({**res, **source, "key": key, "source": source})
        data["profile_" + kind] = rows
    return data


def write_json(value):
    return json.dumps(value, sort_keys=True, ensure_ascii=False, allow_nan=False)
