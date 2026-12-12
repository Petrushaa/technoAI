"""Deterministic calculations. None is used for unknowns, never as zero."""
from math import pi, isfinite
from pydantic import BaseModel, Field, model_validator
from typing import Literal

LIMIT = 1e9

class TurningInput(BaseModel):
    diameter_mm: float = Field(gt=0, le=LIMIT)
    length_mm: float = Field(gt=0, le=LIMIT, description="Effective tool travel including approach/overrun")
    cutting_speed_m_min: float = Field(gt=0, le=LIMIT)
    feed_mm_rev: float = Field(gt=0, le=LIMIT)
    passes: int = Field(default=1, ge=1, le=10000)
    machine_min_rpm: float | None = Field(default=None, gt=0, le=1000000)
    machine_max_rpm: float | None = Field(default=None, gt=0, le=1000000)
    actual_rpm: float | None = Field(default=None, gt=0, le=1000000)
    auxiliary_min: float | None = Field(default=None, ge=0, le=LIMIT)
    service_rest_pct: float | None = Field(default=None, ge=0, le=100)
    setup_min: float | None = Field(default=None, ge=0, le=LIMIT)
    batch: int | None = Field(default=None, ge=1, le=10000000)
    input_source: str = Field(default="", max_length=400)
    demo: bool = False

    @model_validator(mode="after")
    def check_range(self):
        if self.machine_min_rpm and self.machine_max_rpm and self.machine_min_rpm > self.machine_max_rpm:
            raise ValueError("Минимальные обороты выше максимальных.")
        if self.actual_rpm and self.machine_min_rpm and self.actual_rpm < self.machine_min_rpm:
            raise ValueError("Выбранные обороты ниже минимума станка.")
        if self.actual_rpm and self.machine_max_rpm and self.actual_rpm > self.machine_max_rpm:
            raise ValueError("Выбранные обороты выше максимума станка.")
        return self

def spindle_speeds(diameter_mm, cutting_speed_m_min, machine_max_rpm=None):
    theoretical = 1000 * cutting_speed_m_min / (pi * diameter_mm)
    # Do not silently round to a speed a particular machine might not support.
    return theoretical, min(theoretical, machine_max_rpm or theoretical)

def turning(v: TurningInput) -> dict:
    theoretical, upper = spindle_speeds(v.diameter_mm, v.cutting_speed_m_min, v.machine_max_rpm)
    notes = []
    actual = v.actual_rpm
    if not actual:
        notes.append("Не выбраны фактические обороты. Время резания не рассчитано.")
    if not v.machine_min_rpm or not v.machine_max_rpm:
        notes.append("Не задан полный диапазон оборотов станка. Применимость режима не подтверждена.")
    if upper == 0 or (v.machine_min_rpm and upper < v.machine_min_rpm):
        notes.append("Расчётные обороты ниже допустимой границы; пересмотрите исходные данные.")
    if actual and actual > theoretical:
        notes.append("Выбранные обороты превышают заданную скорость резания. Пересмотрите режим.")
        actual = None
    t0 = v.length_mm * v.passes / (v.feed_mm_rev * actual) if actual else None
    if not (t0 is None or isfinite(t0)):
        raise ValueError("Проверьте порядок величин исходных данных.")
    if v.auxiliary_min is None or v.service_rest_pct is None:
        notes.append("Для Тшт требуются вспомогательное время и процент обслуживания/отдыха.")
    if v.setup_min is None:
        notes.append("Тпз не задано: нужна заводская норма наладки или подтверждённый замер.")
    if v.batch is None:
        notes.append("Без размера партии Тшт-к не рассчитывается.")
    if not v.input_source and not v.demo:
        notes.append("Укажите основание для исходных данных. Расчёт остаётся черновиком.")
    op = (t0 + v.auxiliary_min) if t0 is not None and v.auxiliary_min is not None else None
    t_svc = op * v.service_rest_pct / 100 if op is not None and v.service_rest_pct is not None else None
    t_unit = op + t_svc if t_svc is not None else None
    t_calc = t_unit + v.setup_min / v.batch if t_unit is not None and v.setup_min is not None and v.batch else None
    return {"label":"Учебные числа, не заводская норма" if v.demo else "Расчётный черновик, не заводская норма",
            "method":"Горбацевич, §4.2 и §4.3; формулы резания сверены с Sandvik Coromant. Один однотипный переход с постоянной подачей. Для многооперационного маршрута суммируйте подтверждённые переходы отдельно.",
            "inputs":v.model_dump(),"rpm_theoretical":theoretical,"rpm_upper_bound":upper,
            "actual_speed_m_min":pi*v.diameter_mm*actual/1000 if actual else None,
            "t0_min":t0,"t_oper_min":op,"t_service_rest_min":t_svc,"t_unit_min":t_unit,"t_setup_min":v.setup_min,"t_unit_calc_min":t_calc,"notes":notes}

class NormInput(BaseModel):
    t0_min: float | None = Field(default=None, ge=0, le=LIMIT)
    auxiliary_min: float | None = Field(default=None, ge=0, le=LIMIT)
    service_rest_pct: float | None = Field(default=None, ge=0, le=100)
    setup_min: float | None = Field(default=None, ge=0, le=LIMIT)
    batch: int | None = Field(default=None, ge=1, le=10000000)
    input_source: str = Field(default="", max_length=400)

def norm(v: NormInput) -> dict:
    incomplete=v.t0_min is None or v.auxiliary_min is None or v.service_rest_pct is None
    so=v.t0_min+v.auxiliary_min if not incomplete else None
    t=so*(1+v.service_rest_pct/100) if so is not None else None
    notes=[]
    if incomplete: notes.append("Для Тшт нужны основное, вспомогательное время и процент обслуживания/отдыха.")
    if v.setup_min is None: notes.append("Тпз неизвестно.")
    if not v.batch: notes.append("Без размера настроечной партии Тшт-к не рассчитывается.")
    if not v.input_source.strip(): notes.append("Не указан источник норматива.")
    return {"label":"Суммирование подтверждённых входов; не заводской норматив",
            "method":"Горбацевич, §4.3: Тшт = (То + Тв) × (1 + p / 100), если норматив задаёт обслуживание и отдых в процентах. Тшт-к = Тшт + Тпз / N.",
            "inputs":v.model_dump(),"t0_min":v.t0_min,"t_unit_min":t,"t_setup_min":v.setup_min,
            "t_unit_calc_min":t+v.setup_min/v.batch if t is not None and v.setup_min is not None and v.batch else None,
            "notes":notes}

class AllowanceInput(BaseModel):
    kind: Literal["external","internal","plane"]
    pre_min_mm: float = Field(gt=0, le=LIMIT)
    pre_max_mm: float = Field(gt=0, le=LIMIT)
    post_min_mm: float = Field(gt=0, le=LIMIT)
    post_max_mm: float = Field(gt=0, le=LIMIT)
    input_source: str = Field(default="", max_length=400)

    @model_validator(mode="after")
    def check_order(self):
        if self.pre_min_mm > self.pre_max_mm or self.post_min_mm > self.post_max_mm:
            raise ValueError("Минимальный размер выше максимального.")
        return self

def allowance(v: AllowanceInput) -> dict:
    # Validate a proposed dimension chain; not a substitute for finding Zmin using process data.
    lo, hi = ((v.post_min_mm-v.pre_max_mm, v.post_max_mm-v.pre_min_mm)
              if v.kind == "internal" else
              (v.pre_min_mm-v.post_max_mm, v.pre_max_mm-v.post_min_mm))
    factor = 1 if v.kind == "plane" else 2
    return {"label":"Проверка цепочки размеров. Не расчёт нормативного Zmin.",
            "method":"Горбацевич, §4.1. Разность предельных размеров для заданного перехода.",
            "inputs":v.model_dump(),"min_mm_on_surface":lo/factor,"max_mm_on_surface":hi/factor,
            "positive":lo>1e-9,"note":("Положительный снимаемый слой во всём диапазоне. Сверьте его с нормативным минимумом."
                     if lo>1e-9 else "Минимальный снимаемый слой не положителен; размеры перехода необходимо пересмотреть.")}

DEMO = {"diameter_mm":65,"length_mm":100,"cutting_speed_m_min":95,"feed_mm_rev":.20,"passes":2,
        "machine_min_rpm":100,"machine_max_rpm":1000,"actual_rpm":400,"auxiliary_min":.8,
        "service_rest_pct":8,"setup_min":12,"batch":20,"input_source":"Синтетический контрольный пример, не данные завода.","demo":True}
