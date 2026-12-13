"""Evidence requirements for the single, scoped Valve 1 turning operation."""
from pydantic import BaseModel, ConfigDict, Field

from .calc import AllowanceInput, allowance

REQUIRED_STEPS = {
    "surface": "Идентификатор поверхности по исполнению 00, рис. 1",
    "transition": "Установ, базы и обрабатываемая длина для перехода",
    "geometry_source": "Источник привязки поверхности и перехода к чертежу",
    "resource_source": "Паспорт станка и основание применимости инструмента",
}
REQUIRED_NUMBERS = {
    "diameter_mm": "Диаметр резания по переходу",
    "length_mm": "Ход с врезанием и перебегом",
    "cutting_speed_m_min": "Скорость резания",
    "feed_mm_rev": "Подача",
    "passes": "Число проходов",
    "machine_min_rpm": "Минимум оборотов по паспорту",
    "machine_max_rpm": "Максимум оборотов по паспорту",
    "actual_rpm": "Выбранные обороты",
    "auxiliary_min": "Вспомогательное время",
    "service_rest_pct": "Обслуживание и отдых по применимой методике",
    "input_source": "Источник режимов и составляющих Тшт",
}


class TurnEvidence(BaseModel):
    model_config = ConfigDict(extra="forbid", str_strip_whitespace=True)
    surface: str = Field("", max_length=400)
    transition: str = Field("", max_length=800)
    geometry_source: str = Field("", max_length=400)
    resource_source: str = Field("", max_length=400)
    setup_source: str = Field("", max_length=400)
    allowance: AllowanceInput | None = None


def scope_times(result, inputs, review, method, *, setup_review=None):
    """Keep mathematical estimates out of applicable route times until evidence is bound."""
    inputs = inputs or {}
    review = review or {}
    evidence = review.get("turn_evidence") or {}
    missing = [label for field, label in REQUIRED_STEPS.items() if not evidence.get(field)]
    for field, label in REQUIRED_NUMBERS.items():
        if inputs.get(field) is None or isinstance(inputs.get(field), str) and not inputs[field].strip():
            missing.append(label)
    if not review.get("checked") or not review.get("selected_machine") or not review.get("selected_tool"):
        missing.append("Сверенный выбор станка и инструмента")
    if method != "calculation":
        missing.append("Аналитическое время перехода. Справочный пример не является нормой Вала 1.")
    result = dict(result or {})
    if missing:
        for key in ("t0_min", "t_oper_min", "t_service_rest_min", "t_handling_min", "t_unit_base_min",
                    "t_unit_min", "t_unit_calc_min"):
            result[key] = None
    setup_review = review if setup_review is None else setup_review
    setup_source = (setup_review.get("turn_evidence") or {}).get("setup_source")
    if not setup_review.get("checked") or not setup_source or method != "calculation":
        result["t_setup_min"] = None
        result["t_unit_calc_min"] = None
    result["scope_missing"] = missing
    result["setup_source"] = setup_source if result.get("t_setup_min") is not None else None
    result["label"] = "Черновой расчёт по сверенным входам" if result.get("t_unit_min") is not None else "Данные для нормы 010 не подтверждены"
    return result


def reviewed_allowance(review):
    raw = (review.get("turn_evidence") or {}).get("allowance")
    if raw and raw.get("input_source","").strip():
        return allowance(AllowanceInput.model_validate(raw))
    return None
