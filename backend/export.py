from io import BytesIO
from math import isfinite
from xml.sax.saxutils import escape
from zipfile import ZipFile, ZIP_DEFLATED
from .equipment_identity import machine_sources

S="http://schemas.openxmlformats.org/spreadsheetml/2006/main"
R="http://schemas.openxmlformats.org/officeDocument/2006/relationships"
PR="http://schemas.openxmlformats.org/package/2006/relationships"
C="http://schemas.openxmlformats.org/package/2006/content-types"

def usable(text):
    return "".join(c for c in str(text) if c in "\t\r\n" or (32<=ord(c)<=0xd7ff) or (0xe000<=ord(c)<=0xfffd) or (0x10000<=ord(c)<=0x10ffff))

def xlsx(sheets):
    out=BytesIO()
    with ZipFile(out,"w",ZIP_DEFLATED) as z:
        def save(path,xml): z.writestr(path,'<?xml version="1.0" encoding="UTF-8" standalone="yes"?>'+xml)
        save("[Content_Types].xml",f'<Types xmlns="{C}"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/>'+
             "".join(f'<Override PartName="/xl/worksheets/sheet{i}.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>' for i in range(1,len(sheets)+1))+"</Types>")
        save("_rels/.rels",f'<Relationships xmlns="{PR}"><Relationship Id="rId1" Type="{R}/officeDocument" Target="xl/workbook.xml"/></Relationships>')
        save("xl/_rels/workbook.xml.rels",f'<Relationships xmlns="{PR}">'+
             "".join(f'<Relationship Id="rId{i}" Type="{R}/worksheet" Target="worksheets/sheet{i}.xml"/>' for i in range(1,len(sheets)+1))+"</Relationships>")
        save("xl/workbook.xml",f'<workbook xmlns="{S}" xmlns:r="{R}"><sheets>'+
             "".join(f'<sheet name="{escape(name)}" sheetId="{i}" r:id="rId{i}"/>' for i,(name,_) in enumerate(sheets,1))+"</sheets></workbook>")
        for i,(_,rows) in enumerate(sheets,1):
            xml=[]
            for row_i,row in enumerate(rows,1):
                cells=[]
                for col,v in enumerate(row):
                    if v is None: continue
                    if col>=26: raise ValueError("Too many columns")
                    a=f'{chr(65+col)}{row_i}'
                    if type(v) in (float,int) and isfinite(v): cells.append(f'<c r="{a}"><v>{v}</v></c>')
                    else: cells.append(f'<c r="{a}" t="inlineStr"><is><t xml:space="preserve">{escape(usable(v))}</t></is></c>')
                xml.append(f'<row r="{row_i}">{"".join(cells)}</row>')
            save(f"xl/worksheets/sheet{i}.xml",f'<worksheet xmlns="{S}"><sheetViews><sheetView workbookViewId="0"><pane ySplit="1" topLeftCell="A2" activePane="bottomLeft" state="frozen"/></sheetView></sheetViews><cols><col min="1" max="1" width="17" customWidth="1"/><col min="2" max="12" width="32" customWidth="1"/></cols><sheetData>{"".join(xml)}</sheetData></worksheet>')
    return out.getvalue()

def cursor(src):
    if not src: return ""
    if src.get("source_rows"):
        return "\n".join([*(cursor(row) for row in machine_sources(src)), src["identity_note"]])
    return " • ".join(str(x) for x in (src["file"],f'стр. {src["page"]}' if src.get("page") else None,src.get("section"),src.get("excerpt")) if x)

def turning_evidence_rows(op, review, calc):
    scope=op["turning_scope"]
    evidence=review.get("turn_evidence") or {}
    surface=scope["surface_candidate"] or {}
    rows=[["010","Выноска-кандидат",surface.get("value"),cursor(surface.get("source"))],
          ["010","Исполнение по ТЗ",None,cursor(scope["variant_source"])]]
    rows.extend(["010","Методика",None,cursor(source)] for source in scope["methods"])
    for key,label,source in (
        ("surface","Поверхность",evidence.get("geometry_source")),
        ("transition","Переход и установ",evidence.get("geometry_source")),
        ("resource_source","Паспорт и применимость инструмента",None),
        ("setup_source","Отдельное основание Тпз",None),
    ):
        confirmed=evidence.get(key) if review.get("checked") and not review.get("stale") else None
        rows.append(["010",label,confirmed,"Не подтверждено" if not confirmed else source])
    rows.extend(["010","Нужно подтвердить",label,None] for label in calc.get("scope_missing",[]))
    return rows

def route_workbook(route, draft, calculations, task):
    rows=[["№","Операция","Статус","Кандидаты оборудования (источник)","Кандидаты инструмента (источник)","Что проверить","Тшт, мин","Тпз, мин / партия","Тшт-к, мин","Заметка инженера","Расчёт","Выбранный станок","Выбранный инструмент","Установы и переходы","Сверено инженером"]]
    for op in route["operations"]:
        n=draft.get(op["id"],{})
        calc=calculations.get(op["id"],{})
        status="Источники изменились, нужна повторная проверка" if n.get("stale") else "Не для производства"
        if op.get("turning_scope"):
            status += " · Тшт не подтверждено" if calc.get("t_unit_min") is None else ""
            status += " · Тпз не подтверждено" if calc.get("t_setup_min") is None else ""
        if n.get("stale"): n={}
        rows.append([op["number"],op["title"],status,
                     "\n".join(cursor(x) for x in op["equipment"]),
                     "\n".join(cursor(x["source"]) for x in op["tools"]),
                     op["needs"],calc.get("t_unit_min"),calc.get("t_setup_min"),calc.get("t_unit_calc_min"),n.get("note"),calc.get("label"),
                     cursor(n.get("selected_machine")),
                     cursor((n.get("selected_tool") or {}).get("source")),
                     n.get("transitions"),"Да" if n.get("checked") else "Нет"])
    detail=[["Поле","Значение","Источник","Проверка"]]
    detail.extend([[f["label"],f["value"],cursor(f["source"]),f["review"]] for f in route["facts"]])
    detail += [["Деталь",route["title"],route["file"]],["Коэффициент загрузки",task["load_factor"],task["file"],"Не коэффициент времени резания"],
               ["Остатки инструмента",route["stock_date"],None,"Снимок, не подтверждение текущего наличия"]]
    detail.extend([["Ограничение",v] for v in route["issues"]])
    times=[["Операция","Исходный параметр","Значение","Основание"]]
    for op in route["operations"]:
        if op.get("turning_scope"):
            times.extend(turning_evidence_rows(op,draft.get(op["id"],{}),calculations.get(op["id"],{})))
    for key,c in calculations.items():
        times+= [[key, "Формула / методика",c["method"],c["label"]]]
        if c.get("setup_source"):
            times.append([key,"Основание Тпз",None,c["setup_source"]])
        if c.get("source_url"):
            times.append([key,"Публичный источник",c["source_url"],"Справочная оценка, не заводская карта."])
        times+= [[key,"Карта "+q["card"],q["position"],q["detail"]] for q in c.get("basis",[])]
        times+= [[key,field,value,c["inputs"].get("input_source",c["inputs"].get("applicability_note",""))] for field,value in c["inputs"].items()]
        times+= [[key,"Замечание",n,""] for n in c["notes"]]
    return xlsx([("Маршрут-черновик",rows),("Источники",detail),("Исходные для расчёта",times)])
