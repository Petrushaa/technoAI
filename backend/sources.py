from functools import lru_cache
from hashlib import sha256
from io import BytesIO
from pathlib import Path
import os, re, unicodedata
from zipfile import ZipFile
from xml.etree import ElementTree as ET
from pypdf import PdfReader

from .vector_pdf import geometry_pages
from . import thread_tools

ROOT=Path(__file__).resolve().parents[1]
FOLDER=Path(os.environ.get("TECHNOAI_INPUT_DIR",str(ROOT/"Приложение к заданию")))
OFFICE="{http://schemas.openxmlformats.org/spreadsheetml/2006/main}"
CURATED={
    ".doc":"481402e0b7891232f129bfdebf608c6b03555cf300e16de93fb38477f9999e3e",
    ".djvu":"c8b73ad16edbed60e93dac061eb89d36044d7f32f1b8f395dad1723102b824af",
}
TECH_PDF=24*1024*1024

def resolve_files(folder=None):
    folder=folder or FOLDER
    if not folder.is_dir():
        return ()
    return tuple(sorted(p for p in folder.iterdir() if p.is_file() and not p.is_symlink()
                        and not p.name.startswith(("~$", "."))))

def snapshot(folder=None):
    return tuple((str(p),p.stat().st_mtime_ns,p.stat().st_size) for p in resolve_files(folder))

def normalize(s):
    return unicodedata.normalize("NFKC",s).replace("\u00ad","").replace("\uf0c7","Ø").replace("\uf03e",">").replace("\uf03c","<")

def compact(s):
    return re.sub(r"\s+", " ", normalize(s)).strip()

def docx_text(p):
    with ZipFile(p) as z:
        xml=z.getinfo("word/document.xml")
        if xml.file_size>3*1024*1024:
            raise ValueError("Слишком крупный текст ТЗ")
        root=ET.fromstring(z.read(xml))
    ns={"w":"http://schemas.openxmlformats.org/wordprocessingml/2006/main"}
    return ["".join(t.text or "" for t in node.findall(".//w:t",ns)).strip()
            for node in root.findall(".//w:p",ns)]

def read_pdf(path_or_bytes, layout=False, fragments=None, thread_positions=None):
    pdf=PdfReader(BytesIO(path_or_bytes) if isinstance(path_or_bytes,bytes) else path_or_bytes,strict=False)
    if pdf.is_encrypted:
        raise ValueError("Зашифрованный PDF")
    if len(pdf.pages)>45:
        raise ValueError("Слишком много страниц для локальной версии (максимум 45)")
    result=[]
    for p in pdf.pages:
        if fragments is None or layout:
            raw=p.extract_text(extraction_mode="layout" if layout else "plain")
        else:
            tokens=[]
            positions={}
            def visitor(txt,cm,tm,*_):
                t=compact(txt)
                if not t:
                    return
                if thread_positions is not None and thread_tools.CALLOUT.fullmatch(t):
                    point=thread_tools.text_origin(cm,tm,p.cropbox)
                    if point is not None:
                        positions[str(len(tokens))]=point
                tokens.append(t)
            raw=p.extract_text(visitor_text=visitor)
            fragments.append(tokens)
            if thread_positions is not None:
                thread_positions.append(positions)
        result.append(normalize(raw or ""))
    return result

def drawing_geometry(pdf, pages, *, warnings=None):
    """Keep title-cell coordinates separate from PDF text and labelled prose."""
    blocked, cells = set(), []
    checked = geometry_pages(pdf, pages, normalize, warnings=warnings, blocked=blocked, title_mass_cells=cells)
    return {"geometry_pages": checked, "geometry_hold": sorted(blocked), "title_mass_cells": cells}


def file_digest(p):
    digest=sha256()
    with p.open("rb") as stream:
        for chunk in iter(lambda:stream.read(1024*1024),b""):
            digest.update(chunk)
    return digest.hexdigest()

def get_id(path):
    return sha256(path.name.encode("utf-8")).hexdigest()[:20]

EQUIPMENT_WORDS=re.compile(r"Участки основного производства|Оборудование применяемое для|перечень оборудования|"
                           r"оборудование (?:предприятия|цеха|завода)|станочный парк|ведомость оборудования",re.I)

def is_equipment_catalog(name, pages):
    """Каталог оборудования, а не чертёж: по заголовку, имени файла или плотности слов «станок»/«модель»."""
    first=" ".join(pages[:2])
    if EQUIPMENT_WORDS.search(first): return True
    if re.search(r"оборуд|станк|станоч|equipment|machines",name,re.I): return True
    machines=len(re.findall(r"станок|станки|станков",first,re.I))
    return machines>=6 and bool(re.search(r"модел|кол-?во|количеств",first,re.I))

def _stock_columns(rows):
    """Найти колонки «наименование» и «количество/остаток» по шапке; иначе A и B."""
    for num,cells in rows[:40]:
        name_col=next((k for k,v in cells.items() if re.search(r"наименован|номенклатур|инструмент",v,re.I)),None)
        qty_col=next((k for k,v in cells.items() if re.search(r"остат|кол-?во|количеств|наличи",v,re.I)),None)
        if name_col and qty_col and name_col!=qty_col:
            return name_col,qty_col,num
    return "A","B",0

def xlsx_stock(file):
    with ZipFile(file) as z:
        if sum(x.file_size for x in z.infolist())>45*1024*1024:
            raise ValueError("Слишком крупный складской файл")
        ss=[]
        if "xl/sharedStrings.xml" in z.namelist():
            ss=["".join(t.text or "" for t in si.iter(OFFICE+"t"))
                for si in ET.fromstring(z.read("xl/sharedStrings.xml"))]
        wb=ET.fromstring(z.read("xl/workbook.xml"))
        rels={x.get("Id"):x.get("Target") for x in ET.fromstring(z.read("xl/_rels/workbook.xml.rels"))}
        result=[]
        stock_date=None
        for sheet in wb.findall(".//"+OFFICE+"sheet"):
            key=sheet.get("{http://schemas.openxmlformats.org/officeDocument/2006/relationships}id")
            target=rels.get(key) or ""
            target=target.lstrip("/") if target.startswith("/") else "xl/"+target
            if target not in z.namelist() or not target.startswith("xl/worksheets/"):
                continue
            root=ET.fromstring(z.read(target))
            table=[]
            for row in root.findall(".//"+OFFICE+"row"):
                num=int(row.get("r","0"))
                cells={}
                for c in row.findall(OFFICE+"c"):
                    letter=re.match(r"^[A-Z]+",c.get("r",""))
                    if not letter: continue
                    v=c.findtext(OFFICE+"v","")
                    if c.get("t")=="s" and v:
                        v=ss[int(v)]
                    elif c.get("t")=="inlineStr":
                        v="".join(t.text or "" for t in c.iter(OFFICE+"t"))
                    cells[letter[0]]=v.strip()
                table.append((num,cells))
            name_col,qty_col,header=_stock_columns(table)
            for num,cells in table:
                line=" ".join(cells.values())
                if not stock_date and re.search(r"Период:|по состоянию на|остатки на|дата",line,re.I):
                    date=re.search(r"\d{2}\.\d{2}\.\d{4}",line)
                    if date: stock_date=date[0]
                if num<=header: continue
                a,b=cells.get(name_col,""),cells.get(qty_col,"")
                if not a or re.match(r"^(итог|всего|склад(?:\s|$))",a,re.I): continue
                try: qty=float(b.replace(",",".").replace("\xa0","").replace(" ",""))
                except ValueError: continue
                if not (-1e12<qty<1e12): continue
                result.append({"name":a,"quantity":qty,"sheet":sheet.get("name"),"row":num,"column":name_col})
    return stock_date,result

@lru_cache(maxsize=3)
def load_snapshot(records):
    files,drawings,warnings,equipment=[],[],[],[]
    task={"file":None,"paragraphs":[],"load_factor":None,"production":None}
    stock={"file":None,"date":None,"rows":[]}
    curated={}; versions=[]
    for s,mtime,size in records:
        p=Path(s); ext=p.suffix.lower()
        info={"id":get_id(p),"name":p.name,"status":"прочитан","size":size,"role":ext[1:]}
        files.append(info)
        try:
            if ext in {".docx",".pdf",".xlsx",".doc",".djvu"}:
                if size>55*1024*1024: raise ValueError("File exceeds bundle limit")
                digest=file_digest(p)
                versions.append((p.name,digest))
            if ext==".docx":
                paragraphs=[v for v in docx_text(p) if v]
                summary=" ".join(paragraphs)
                if not task["file"] or "ТШТ" in summary:
                    ratio=re.search(r"коэффициент загрузки оборудования\s+([0-9]+[.,][0-9]+)",summary,re.I)
                    task={"file":p.name,"paragraphs":paragraphs,
                          "load_factor":float(ratio[1].replace(",",".")) if ratio else None,
                          "production":"Мелкосерийное" if "мелкосерийное" in summary.lower() else None}
                info["role"]="Техническое задание"
            elif ext==".pdf":
                if size>TECH_PDF: raise ValueError("PDF превышает локальный лимит")
                fragments=[]
                thread_positions=[]
                head=read_pdf(str(p),fragments=fragments,thread_positions=thread_positions)
                if is_equipment_catalog(p.name, head):
                    info["role"]="Каталог оборудования"
                    pages=read_pdf(str(p),layout=True)
                    for i,t in enumerate(pages,1):
                        for line in t.splitlines():
                            ln=compact(line)
                            if len(ln)>=10:
                                equipment.append({"file":p.name,"id":info["id"],"page":i,"line":ln})
                else:
                    info["role"]="Чертёж"
                    drawings.append({"id":info["id"],"name":p.name,"pages":head,"fragments":fragments,
                                     "thread_positions":thread_positions,
                                     **drawing_geometry(p, head, warnings=warnings),"sha256":digest})
            elif ext==".xlsx":
                date, rows=xlsx_stock(p)
                stock={"file":p.name,"date":date,"rows":rows}
                info["role"]="Склад инструмента"
            elif ext in CURATED:
                info["role"]="Возможности производства" if ext==".doc" else "Методика"
                if digest==CURATED[ext]:
                    curated[ext]=p.name
                    info["status"]="используется сверенная выжимка"
                else:
                    info["status"]="другая редакция; нужна новая сверка"
                    warnings.append(f"{p.name}: выжимка не применена, версия файла отличается.")
            else:
                info["status"]="формат не поддержан"
        except Exception as exc:
            info["status"]="не прочитан"
            why={"BadZipFile":"файл повреждён или это не настоящий XLSX/DOCX","PdfReadError":"PDF повреждён",
                 "KeyError":"в файле нет ожидаемых листов"}.get(type(exc).__name__, type(exc).__name__)
            warnings.append(f"{p.name}: не удалось прочитать — {why}.")
            versions.append((p.name,"error",mtime,size))
    return {"files":files,"drawings":drawings,"task":task,"equipment":equipment,"stock":stock,"warnings":warnings,"curated":curated,"source_version":sha256(repr(versions).encode("utf-8")).hexdigest()}

@lru_cache(maxsize=16)
def load_cached(records):
    return load_snapshot(records)

def bundle_of(folder):
    """Комплект из любой папки: файлы распознаются по содержимому, а не по именам."""
    return load_cached(snapshot(Path(folder)))

def bundle():
    return load_snapshot(snapshot())
