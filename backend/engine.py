import json,re
from hashlib import sha256
from pathlib import Path
from .sources import compact
from .part_geometry import printed_facts

RULES=json.loads(Path(__file__).with_name("rules.json").read_text(encoding="utf-8"))
STAGES={r["key"]:r for r in RULES["stages"]}

def reference(file, page=None, excerpt="", file_id=None, section=None):
    return {"file":file,"page":page,"excerpt":excerpt,"file_id":file_id,"section":section}

def find(pages, pattern):
    for i,raw in enumerate(pages,1):
        m=re.search(pattern,compact(raw),re.I)
        if m: return i,m
    return None

def drawing_facts(d, data, *, material_answer=None, variant_answer=None):
    pages=d["pages"]
    def ev(pattern, label, value=None, caution=None):
        hit=find(pages,pattern)
        if not hit: return None
        page,m=hit
        return {"label":label,"value":value or m.group(0),"review":caution,
                "source":reference(d["name"],page,m.group(0),d["id"])}
    text_layer=bool(" ".join(pages).strip())
    name=ev(r"(?:Вал|Корпус)\s+[0-9]+(?![0-9-])","Обозначение")
    material=ev(r"(?:Сталь\s+[A-Za-zА-Яа-яЁё0-9]+|ВЧ[\s-]*\d{2})\s+ГОСТ\s+\d+\s*-\s*\d{2,4}(?=[,.\sА-Яа-я]|$)","Материал")
    # pypdf may glue mass to the standard (e.g. …-713,59). Keep a match only when the title block format is recoverable.
    if not material:
        material=ev(r"(?:Сталь\s+[A-Za-zА-Яа-яЁё0-9]+|ВЧ[\s-]*\d{2})\s+ГОСТ\s+(?:4543-2016|4543-71|7293-85)","Материал")
    if material:
        repair=re.match(r"(.*(?:4543-2016|4543-71|7293-85))",material["value"])
        if repair: material["value"]=repair[1]
    printed = printed_facts(d)
    if printed["title_material"]:
        # Both entry points use the same complete title-block literal and page.
        material = ({"label": "Материал", "value": printed["material"], "review": "Сверьте основную надпись.",
                     "source": reference(d["name"], printed["material_page"], printed["material_evidence"],
                                         d["id"], "Основная надпись")}
                    if printed["material"] else None)
    conflicts=[]
    identity_changed=False
    if material_answer:
        if material and material["value"].casefold()!=material_answer.value.casefold():
            conflicts.append(("material","Указанный материал расходится с извлечённой надписью. Сверьте чертёж."))
        elif not material:
            identity_changed=True
            material={"label":"Материал","value":material_answer.value,"origin":"answer",
                      "source":reference(material_answer.source),"review":"Введено пользователем."}
    purpose=None
    options=[]
    if name:
        nv=name["value"]
        txt=" ".join(data["task"]["paragraphs"])
        mentioned=re.search(r"Черт[её]ж\s+"+re.escape(nv)+r"\s*[–—-]\s*для расчета использовать исполнение\s+(\d+)\s+рис\.?\s*(\d+)",txt,re.I)
        if mentioned and not d.get("uploaded"):
            purpose={"variant":mentioned[1],"figure":mentioned[2],
                     "source":reference(data["task"]["file"],excerpt=mentioned[0])}
        options=sorted({m.group(0) for pg in pages for m in re.finditer(re.escape(nv)+r"-\d{2}(?!\d)",pg)})
    if variant_answer:
        if purpose and (purpose["variant"],purpose["figure"])!=(variant_answer.variant,variant_answer.figure):
            conflicts.append(("variant","Введённые исполнение или рис. расходятся с ТЗ."))
        elif options and not purpose and variant_answer.variant not in {x.rsplit("-",1)[1] for x in options}:
            conflicts.append(("variant","Введённое исполнение отсутствует среди распознанных обозначений."))
        elif not purpose:
            identity_changed=True
            purpose={"variant":variant_answer.variant,"figure":variant_answer.figure,"origin":"answer",
                     "source":reference(variant_answer.source)}
    facts=[v for v in (name,material) if v]
    if purpose:
        facts.append({"label":"Исполнение по ТЗ" if purpose.get("origin")!="answer" else "Указанное исполнение",
                      **({"origin":"answer"} if purpose.get("origin")=="answer" else {}),
                      "value":f'{purpose["variant"]}, рис. {purpose["figure"]}',
                      "source":purpose["source"],"review":"Остальные исполнения не включены автоматически."})
    material_text=material["value"] if material else ""
    casting=ev(r"Отливка.{0,30}?класса.{0,30}?группы\s*[а-яё]","Тип заготовки по чертежу")
    heat=ev(r"Азотировать.{0,95}?(?=Хрупкость)","Азотирование",
            caution="Проверьте символы и границы требования на самом чертеже.")
    drawing_type="casting" if casting else ("shaft" if material_text.lower().startswith("сталь") and name and name["value"].startswith("Вал") else None)
    if not drawing_type: notes=["Не определён тип детали. Нет права строить маршрут по одному названию файла."]
    else: notes=[]
    if not text_layer: notes.append("В PDF не удалось получить текст для распознавания.")
    if not material: notes.append("Материал не распознан надёжно. Проверьте основную надпись.")
    if printed.get("mass_review") and not printed.get("mass_kg") and printed["title_material"]:
        notes.append(printed["mass_review"])
    if options and not purpose:
        notes.append("На чертеже несколько исполнений: "+", ".join(options)+". До выбора исполнения варианты маршрута не утверждаются.")
    for feat in (casting,heat):
        if feat: facts.append(feat)
    # Feature values are extracted from evidence. Limit variant-specific features to the task-selected drawing view.
    spline=None
    if purpose and purpose["figure"]=="1" and purpose.get("origin")!="answer":
        found={}
        for page,tokens in enumerate(d.get("fragments",[]),1):
            for ix,t in enumerate(tokens):
                if not re.fullmatch(r"[0-9]+[xх×][a-zA-Z][0-9]+[xх×][0-9]+(?:[.,][0-9]+)?[xх×][0-9]+[a-zA-Z]",t,re.I): continue
                standard=next((x for x in tokens[ix+1:ix+4] if re.fullmatch(r"ГОСТ\s*6033[-–]80",x,re.I)),None)
                if standard: found[(t,standard)]=page
        if len(found)==1:
            (code,standard),pg=next(iter(found.items()))
            spline={"label":"Наружные шлицы","value":code+" · "+standard,
                    "review":"Связку выноски с исполнением проверьте на рис. 1.",
                    "source":reference(d["name"],pg,code+" "+standard,d["id"],"Рис. 1")}
            facts.append(spline)
        elif re.search("шлицев",txt,re.I):
            notes.append("ТЗ указывает шлицы, но не выделена ровно одна однозначная выноска. Подбор приостановлен.")
    thread=ev(r"M\s*\d{1,3}(?:[xх×]\d{1,2}(?:[.,]\d+)?)?\s*[-–]\s*[4-8][HhНнgG]",
              "Резьба (пример обнаруженной выноски)",caution="Не является полным перечнем резьб.")
    unresolved_view=options and (not purpose or purpose.get("origin")=="answer")
    if thread and not unresolved_view: facts.append(thread)
    pocket=ev(r"Ø\s*\d{1,3}(?:[.,]\d+)?\s*[HНhk]\s*[5-9]\b","Посадочная поверхность (пример выноски)",
              caution="Границы поверхности и единицы сверить на PDF.")
    if pocket and not unresolved_view: facts.append(pocket)
    outer=ev(r"Ø\s*\d{1,3}(?:[.,]\d+)?\s*k\s*[5-9]\b","Наружная цилиндрическая посадка (пример)",
             caution="Это размер готовой поверхности, не режущий диаметр заготовки.")
    if outer and drawing_type=="shaft" and not unresolved_view: facts.append(outer)
    if drawing_type=="casting":
        s=ev(r"7293-85(?P<m>\d{1,3},\d{1,3})","Масса готовой детали")
        if s:
            s["value"]=re.search(r"7293-85(\d{1,3},\d{1,3})",s["value"])[1]+" кг"
            s["review"]="Не использовать вместо массы необработанной отливки."
            facts.append(s)
    return {"facts":facts,"issues":notes,"variant":purpose,"options":options,"type":drawing_type,
            "elements":[x for x in (spline,thread,pocket,outer) if x and x in facts],
            "requirements":[x for x in (casting,heat) if x],
            "material":material,"name":name,"casting":casting,"heat":heat,
            "thread":None if unresolved_view and variant_answer and purpose else thread,
            "spline":spline,"pocket":None if unresolved_view and variant_answer and purpose else pocket,
            "outer":outer if outer in facts else None,
            "conflicts":conflicts,"identity_changed":identity_changed,"has_text":text_layer}

def propose_blank(features, data):
    drawing_type=features["type"]
    casting,material=features["casting"],features["material"]
    blank=None
    if drawing_type:
        typed="Отливка по чертежу" if casting else "Стальной прокат или поковка: сравнить варианты"
        key="cast" if casting else "blank"
        blank={"title":typed,"method":RULES["method"]["blank"] if ".djvu" in data["curated"] else None,
               "source":reference(data["curated"][".doc"],section="Литейный участок №9" if casting else "Термозаготовительный участок №1",
                                  excerpt=RULES["plant_notes"][key]) if ".doc" in data["curated"] else None,
               "drawing_evidence":(casting or material)["source"] if (casting or material) else None}
    return blank

def preliminary_route(features):
    drawing_type=features["type"]
    casting,material=features["casting"],features["material"]
    heat,thread,spline,pocket=(features[k] for k in ("heat","thread","spline","pocket"))
    purpose,options=features["variant"],features["options"]
    order=[]
    if drawing_type=="casting": order=["blank","mill","bore","thread" if thread else None,"control"]
    if drawing_type=="shaft":
        order=["blank","turn","bore" if pocket else None,"thread" if thread and (purpose or not options) else None,
               "spline" if spline else None,"heat" if heat else None,"finish","control"]
    stages=[]
    for stage in dict.fromkeys(k for k in order if k):
        rule=STAGES[stage]
        evidence={"heat":heat,"thread":thread,"spline":spline}.get(stage)
        if stage=="blank": evidence=casting or material
        stages.append({"id":stage,"number":f"{(len(stages)+1)*5:03d}","title":rule["title"],
          "source":evidence["source"] if evidence else None,
          "status":"недостаточно данных",
          "equipment":[],"tools":[],"needs":rule["needs"],"unit_min":None,"setup_min":None})
    return stages

def equipment_for(stage, features, data):
    if "profile_equipment" in data:
        return [r for r in data["profile_equipment"] if stage in r["stages"]
                and r["key"] not in data.get("excluded_equipment", ())][:5]
    pattern=STAGES[stage]["machine"]
    if stage=="blank":
        pattern={"rolled":"отрезн|ленточнопильн","forging":"ковочн"}.get(features.get("blank_method"))
        if not pattern:
            pattern="литейн|формов|смеситель|плавильн" if features["casting"] else "отрезн|ленточнопильн|ковочн"
    return machine_candidates(data,pattern)

def tools_for(stage, data):
    if "profile_tools" in data:
        return [r for r in data["profile_tools"] if stage in r["stages"]
                and r["key"] not in data.get("excluded_tools", ())][:5]
    return stock_candidates(data,STAGES[stage]["tool"],n=5,cut=(stage!="control"),stage=stage)


RESOURCE_POLICY = "classification-v1"
# Match the tool itself at the start of the stock description. A mention in a
# fastener, holder or measuring accessory description does not identify a cutter.
TOOL_TYPES = {
    "blank": ("ленточная пила или пила с указанием металла", r"^пила\s+(?:ленточная\b|(?:дисковая\s+)?по\s+металл)"),
    "turn": ("токарный резец или пластина", r"^(?:(?:алмазный\s+)?резец\b|пластина\b.*токар)"),
    "mill": ("фреза", r"^фреза\b"),
    "bore": ("сверло или расточной инструмент", r"^(?:сверло\b|резец\b.*расточн)"),
    "thread": ("резьбонарезной инструмент", r"^(?:метчик\b|плашка\b|резец\b.*резьбов)"),
    "spline": ("шлицевая фреза", r"^фреза\b.*шлиц"),
    "finish": ("шлифовальный круг", r"^круг\s+шлиф"),
    "control": ("измерительный инструмент", r"^(?:калибр\b|микрометр\b)"),
}


def tool_type(stage, name):
    kind, pattern = TOOL_TYPES.get(stage, ("не классифицировано", None))
    name = compact(name).casefold().replace("ё", "е")
    if not pattern or not re.search(pattern,name):
        return "не классифицировано"
    if stage == "blank" and re.search(r"\b(?:дер\.?\s*обр|дерево\w*|древесин\w*|по\s+дереву)\b",name):
        return "не классифицировано"
    return kind


def turning_scope(features, data):
    variant = features["variant"] or {}
    if variant.get("origin")=="answer" or ((features["name"] or {}).get("value"),
            variant.get("variant"),variant.get("figure")) != ("Вал 1","00","1"):
        return None
    handbook = data["curated"].get(".djvu")
    return {
        "surface_candidate": features["outer"],
        "variant_source": variant["source"],
        "methods": [reference(handbook, section=RULES["method"][k]) for k in ("allowance","cutting","time")] if handbook else [],
    }


def populate_resources(op, features, data):
    key=op["id"]
    op["equipment"]=equipment_for(key,features,data)
    if not (key=="blank" and (features["casting"] or features.get("blank_method")=="forging")):
        op["tools"]=tools_for(key,data)
    if key=="turn" and (scope:=turning_scope(features,data)):
        op["turning_scope"]=scope

def analyze_drawing(d, data):
    features=drawing_facts(d,data)
    name,facts,notes,purpose=(features[k] for k in ("name","facts","issues","variant"))
    blank=propose_blank(features,data)
    stages=preliminary_route(features)
    for op in stages:
        populate_resources(op,features,data)
        if op["equipment"]: op["status"]="черновик"
    notes.append("Маршрут предварительный. Для выпуска нужны полная разметка чертежа, паспортные ограничения, оснастка и подтверждённые заводские нормативы.")
    return {"id":d["id"],"file":d["name"],"title":name["value"] if name else d["name"],
            "has_text":features["has_text"],
            "drawing_fields":{"name":name,"designation":None,"material":features["material"]},
            "facts":facts,"issues":notes,"blank":blank,"operations":stages,"variant":purpose,
            "stock_date":data["stock"]["date"],"draft_only":True}

def machine_candidates(data, pattern):
    rows=[]
    for line in data["equipment"]:
        s=line["line"]
        if not re.search(pattern,s,re.I): continue
        if not re.search(r"[0-9]",s): continue
        if "ким global" not in s.lower() and not re.search(r"(?:[a-zа-я][0-9]{2,}|[0-9][a-zа-я][0-9]|[0-9]{3,}[a-zа-я]|[0-9]{4,}(?:\s|$))",s,re.I): continue
        if any(s==r["excerpt"] for r in rows): continue
        key=stable_key(line["id"],line["page"],s)
        if key not in data.get("excluded_equipment", ()):
            rows.append({**reference(line["file"],line["page"],s,line["id"]), "key":key})
    return rows[:5]

def stock_candidates(data, pattern,n=20,cut=False,stage=None):
    if not pattern: return []
    out=[]
    for row in data["stock"]["rows"]:
        title=row["name"]
        family=tool_type(stage,title) if stage else None
        if stage and family=="не классифицировано": continue
        if not stage and not re.search(pattern,title,re.I): continue
        if cut and (row["quantity"]<=0 or re.search(r"калибр|контрол|кольцо|пробк",title,re.I)): continue
        key=stable_key(data["stock"]["file"],row["sheet"],row["row"],title,row["quantity"])
        if key in data.get("excluded_tools", ()): continue
        out.append({**row,"key":key,"source":reference(data["stock"]["file"],section=f'{row["sheet"]}!A{row["row"]}:B{row["row"]}',excerpt=title)})
        if family:
            out[-1].update(tool_type=family, compatibility="Тип подходит для предварительного подбора. Применимость к переходу не проверена.",
                           availability="unknown")
        if len(out)==n: break
    return out


def stable_key(*pieces):
    return sha256(json.dumps(pieces,ensure_ascii=False).encode()).hexdigest()[:24]
