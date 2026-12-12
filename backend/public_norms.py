"""Traceable reference estimates, distinct from plant norms and analytic timing."""
from math import fsum
from typing import Literal
from pydantic import BaseModel, Field

VERSION="mintrud-6-2000-v1"
INDEX="https://mintrud.gov.ru/ministry/programms/norma_truda/docs/docs_books"
ACT="https://www.consultant.ru/document/cons_doc_LAW_99971/92d969e26a4326c5d02fa79b8f9cf4994ee5633b/"
TABLES="https://meganorm.ru/Data2/1/4293849/4293849244.htm"
FORMULA="https://cdn.sandvik.coromant.com/files/sitecollectiondocuments/services/metal-cutting-e-learning/formulas-and-definitions/formulas-and-definitions-for-turning-metric-enu.pdf#page=1"
STANDARD="https://protect.gost.ru/gost/details/601981b1-a1f6-4e9d-af91-1db6b893dc31"

# Card 2, sheet 1, set-up complexes; position 14 omitted (blank tool-count in publication).
# position, fixture, complexity, inclusive tool range, values by machine capacity.
SETUPS=[
 (1,"general","simple",1,2,[7,8.5,10,12,5,6,7,9]),
 (2,"general","simple",3,4,[8.5,11,12,14,7,8,9,11]),
 (3,"general","medium",3,4,[11,12.5,15,17,8,9,10,12]),
 (4,"general","medium",5,6,[14,15.5,17,20,10,11,12,15]),
 (5,"general","medium",7,9,[None,None,20,22,None,None,15,17]),
 (6,"general","complex",4,5,[None,None,22,26,None,None,18,20]),
 (7,"general","complex",6,8,[None,None,25,30,None,None,20,23]),
 (8,"general","complex",9,12,[None,None,30,35,None,None,23,27]),
 (9,"special","simple",1,2,[None,None,14,17,None,None,9,11]),
 (10,"special","simple",3,4,[None,None,16,19,None,None,11,13]),
 (11,"special","medium",3,4,[None,None,19,22,None,None,12,14]),
 (12,"special","medium",5,6,[None,None,22,25,None,None,14,17]),
 (13,"special","medium",7,9,[None,None,25,27,None,None,17,19]),
 (15,"special","complex",6,8,[None,None,30,35,None,None,22,26]),
 (16,"special","complex",9,12,[None,None,35,40,None,None,25,30]),
]
# Card 3, sheet 1; supported hand-loading rows only. Do not extrapolate cells.
HANDLING={
 "keyed_none":(1,None,[.25,.39,.59,.71,.92,1.20]),
 "keyed_05":(2,None,[.58,.81,1.05,1.25,1.50,1.80]),
 "keyed_01":(3,None,[1.25,1.65,2.2,2.5,2.9,3.4]),
 "tail_none":(4,500,[.33,.45,.61,.70,.84,1.05]),
 "tail_01":(8,500,[.53,.74,.99,1.15,1.35,1.65]),
}
# Card 1: non-filled cells are outside the covered reference combinations.
FACTORS=[
 [1.4,1.2,1.1,1.05,1,.95,.9,.85],
 [1.2,1.1,1.05,1,.95,.9,.85,None],
 [1.1,1.05,1,.95,.9,.85,None,None],
 [1.05,1,.95,.9,.85,None,None,None],
 [1,.95,.9,.85,None,None,None,None],
]

class PublicInput(BaseModel):
    # Explicit human confirmation; the catalog alone cannot establish this.
    standard_lathe: bool=False
    single_station: bool=False
    power_kw: float|None=Field(default=None,gt=0,le=500)
    swing_mm: float|None=Field(default=None,gt=0,le=5000)
    fixture: Literal["general","special"]|None=None
    complexity: Literal["simple","medium","complex"]|None=None
    tool_count: int|None=Field(default=None,gt=0,le=500)
    replace_fixture: bool|None=None
    handling: Literal["keyed_none","keyed_05","keyed_01","tail_none","tail_01"]|None=None
    blank_mass_kg: float|None=Field(default=None,gt=0,le=20000)
    blank_length_mm: float|None=Field(default=None,gt=0,le=20000)
    batch: int|None=Field(default=None,ge=1,le=10000000)
    # Already includes rest and service. Whole sum over all passes, not bare cutting time.
    incomplete_unit_min: float|None=Field(default=None,gt=0,le=1000000)
    transition_source: str=Field(default="",max_length=500)
    applicability_note: str=Field(default="",max_length=500)

def band(x,limits):
    if x is None:return None
    return next((i for i,edge in enumerate(limits) if x<=edge),None)

def factor_for(base,batch):
    row=band(base,[3,15,60,300,float("inf")])
    col=band(batch,[3,6,10,15,20,30,40,float("inf")])
    if row is None or col is None: return None,None
    return FACTORS[row][col],row+1

def public_estimate(v:PublicInput):
    status={"label":"Справочная оценка Минтруда, не норма завода","method":"№ 6 от 21.01.2000, §1.4. Тшт = (Тнш + Туст) × Кпарт; Тшт-к = Тшт + Тпз/N.",
      "source_url":TABLES,"inputs":v.model_dump(),"notes":[],"basis":[],"t_setup_min":None,"t_handling_min":None,
      "t_unit_base_min":None,"batch_factor":None,"t_unit_min":None,"t_unit_calc_min":None}
    notes=status["notes"]; refs=status["basis"]
    if not v.standard_lathe or v.power_kw is None or not 4.5<=v.power_kw<=14:
        notes.append("Нужно подтвердить универсальный токарно-винторезный станок и мощность 4,5–14 кВт. Для ЧПУ и других условий эта карта автоматически не применяется.")
        return status
    if not v.applicability_note.strip():
        notes.append("Запишите, чем подтверждены модель, мощность и фактическая наладка.")
        return status
    swing=band(v.swing_mm,[160,250,400,630])
    if swing is not None and v.replace_fixture is not None:
        row=next((x for x in SETUPS if x[1:3]==(v.fixture,v.complexity) and v.tool_count is not None and x[3]<=v.tool_count<=x[4]),None)
        if row:
            status["t_setup_min"]=row[5][swing+(0 if v.replace_fixture else 4)]
            if status["t_setup_min"] is not None:
                refs.append({"card":"2, лист 1","position":row[0],"detail":f"Группа станка до {[160,250,400,630][swing]} мм; {'со сменой' if v.replace_fixture else 'без смены'} приспособления. Только базовая наладка."})
    if status["t_setup_min"] is None: notes.append("Нет применимой ячейки карты 2 по группе станка, оснастке, сложности и числу инструментов.")
    if v.handling is not None:
        pos,max_length,values=HANDLING[v.handling]
        mass=band(v.blank_mass_kg,[.3,1,3,5,10,20])
        if mass is not None and (max_length is None or (v.blank_length_mm is not None and v.blank_length_mm<=max_length)):
            status["t_handling_min"]=values[mass]
            refs.append({"card":"3, лист 1","position":pos,"detail":f"Одна ручная установка и снятие, масса заготовки до {[.3,1,3,5,10,20][mass]} кг."})
    if status["t_handling_min"] is None: notes.append("Для карты 3 нужны поддерживаемый способ установки, масса именно заготовки и, где требуется, длина.")
    notes.append("Карта 2 здесь не включает дополнительные действия листа 2. Карта 3 рассчитана для одной ручной установки без дополнительных поправок. Сложные случаи нормируются отдельно.")
    if v.incomplete_unit_min is None or not v.transition_source.strip():
        notes.append("Тшт не рассчитано: введите сумму неполного штучного времени всех переходов и укажите карты/позиции. Основное время резания нельзя подставить вместо этой суммы.")
        return status
    if status["t_handling_min"] is None: return status
    base=fsum((v.incomplete_unit_min,status["t_handling_min"]))
    status["t_unit_base_min"]=base
    if not v.single_station or v.batch is None:
        notes.append("Для полного Тшт подтвердите одностаночное обслуживание и укажите фактический размер партии.")
        return status
    k,pos=factor_for(base,v.batch)
    if k is None:
        notes.append("Сочетание длительности и размера партии вне заполненных ячеек карты 1. Не заменяем коэффициент единицей.")
        return status
    refs.append({"card":"1","position":pos,"detail":f"Кпарт для {v.batch} шт. и базового Тшт {base:.4g} мин."})
    status.update(tabular_time(((v.incomplete_unit_min,1),),[status["t_handling_min"]],k,v.batch,status["t_setup_min"]))
    return status

def tabular_time(transition_terms,handling_terms,batch_factor,batch,setup):
    """Treat all terms as time already including rest/service. No second percentage."""
    transitions=fsum(t*n for t,n in transition_terms)
    handling=fsum(handling_terms)
    base=fsum((transitions,handling))
    unit=base*batch_factor
    return {"t_unit_base_min":base,"batch_factor":batch_factor,"t_unit_min":unit,
            "t_setup_min":setup,"t_unit_calc_min":fsum((unit,setup/batch)) if setup is not None else None}

def example():
    return {"label":"Контрольный пример из §1.6: шпиндель из стали 45. Не Вал 1.",
            "source_url":TABLES,"batch":5,"t_incomplete_min":70.61,"t_handling_min":23.25,
            **tabular_time(((5.39,1),(14.17,1),(26.2,1),(24.85,1)),[7.5,5.25,5.25,5.25],1,5,17)}

CATALOG={"version":VERSION,"act":ACT,"index":INDEX,"tables":TABLES,"formula":FORMULA,"standard":STANDARD,
         "scope":"Единичное и мелкосерийное производство. Встроенная часть: карты 1, 2 (лист 1, размеченные позиции), 3 (лист 1, выбранные ручные установки)."}
