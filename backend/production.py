"""Production settings and optional answers for one deterministic development run."""
from typing import Annotated, Literal

from pydantic import BaseModel, ConfigDict, Field, create_model, model_validator

from .calc import AllowanceInput, NormInput, TurningInput
from .public_norms import CATALOG, PublicInput

PRESET_ID = "gidroprivod-small-series"
PRESETS = {
    PRESET_ID: {
        "id": PRESET_ID,
        "name": "Гидропривод — мелкосерийное производство",
        "production": "Мелкосерийное",
        "planning_load_factor": 0.75,
        "methods": ["allowance", "calculation", "norm", "public"],
        "references": {
            "equipment": "Каталог оборудования",
            "tools": "Склад инструмента",
            "capabilities": "Возможности производства",
            "handbook": "Методика",
            "public": CATALOG,
        },
        "settings": {"draft_only": True, "stock_is_snapshot": True},
    }
}


class Answers(BaseModel):
    model_config = ConfigDict(extra="forbid", strict=True, allow_inf_nan=False, str_strip_whitespace=True)


def partial_inputs(model):
    """Reuse the expert fields and bounds, defer cross-field checks until after merging."""
    fields = {}
    for key, field in model.model_fields.items():
        if key == "demo":
            continue
        kind = field.annotation
        if field.metadata:
            kind = Annotated[kind, *field.metadata]
        fields[key] = (kind | None, None)
    return create_model(model.__name__ + "Answers", __base__=Answers, **fields)


TurningAnswers = partial_inputs(TurningInput)
NormAnswers = partial_inputs(NormInput)
PublicAnswers = partial_inputs(PublicInput)
AllowanceAnswers = partial_inputs(AllowanceInput)


class OperationAnswers(Answers):
    calculation: TurningAnswers | None = None
    norm: NormAnswers | None = None
    public: PublicAnswers | None = None

    @model_validator(mode="after")
    def single_method(self):
        if sum(x is not None for x in (self.calculation, self.norm, self.public)) > 1:
            raise ValueError("Для операции допустим один метод расчёта времени.")
        return self


class MaterialAnswer(Answers):
    value: str = Field(min_length=1, max_length=160)
    source: str = Field(min_length=1, max_length=400)


class VariantAnswer(Answers):
    variant: str = Field(pattern=r"^[0-9]{2}$")
    figure: str = Field(pattern=r"^[1-9][0-9]?$")
    source: str = Field(min_length=1, max_length=400)


class BlankAnswer(Answers):
    method: Literal["casting", "rolled", "forging"]
    dimensions: str = Field(min_length=1, max_length=400)
    source: str = Field(min_length=1, max_length=400)


class DevelopmentInput(Answers):
    preset_id: Literal[PRESET_ID] = PRESET_ID
    source_revision: str | None = Field(default=None, max_length=64)
    preset_revision: str | None = Field(default=None, max_length=64)
    assist: bool = False
    material: MaterialAnswer | None = None
    variant: VariantAnswer | None = None
    blank: BlankAnswer | None = None
    batch: int | None = Field(default=None, ge=1, le=10000000)
    batch_source: str = Field(default="", max_length=400)
    operations: dict[str, OperationAnswers] = Field(default_factory=dict, max_length=100)
    allowances: dict[str, AllowanceAnswers] = Field(default_factory=dict, max_length=200)
