from functools import lru_cache
from hashlib import sha256
from io import BytesIO
from pathlib import Path
import os, re, unicodedata
from zipfile import ZipFile
from xml.etree import ElementTree as ET
from pypdf import PdfReader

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

def read_pdf(path_or_bytes, layout=False, fragments=None):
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
            def visitor(txt,*_):
                t=compact(txt)
                if t: tokens.append(t)
            raw=p.extract_text(visitor_text=visitor)
            fragments.append(tokens)
        result.append(normalize(raw or ""))
    return result

def file_digest(p):
    digest=sha256()
    with p.open("rb") as stream:
        for chunk in iter(lambda:stream.read(1024*1024),b""):
            digest.update(chunk)
    return digest.hexdigest()

def get_id(path):
    return sha256(path.name.encode("utf-8")).hexdigest()[:20]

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
                a,b=cells.get("A",""),cells.get("B","")
                if "Период:" in a:
                    date=re.search(r"\d{2}\.\d{2}\.\d{4}",a)
                    if date: stock_date=date[0]
                if not a or re.match(r"^(итог|всего|склад(?:\s|$))",a,re.I): continue
                try: qty=float(b.replace(",","."))
                except ValueError: continue
                if not (-1e12<qty<1e12): continue
                result.append({"name":a,"quantity":qty,"sheet":sheet.get("name"),"row":num})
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
                head=read_pdf(str(p),fragments=fragments)
                if re.search(r"Участки основного производства|Оборудование применяемое для",head[0],re.I):
                    info["role"]="Каталог оборудования"
                    pages=read_pdf(str(p),layout=True)
                    for i,t in enumerate(pages,1):
                        for line in t.splitlines():
                            ln=compact(line)
                            if len(ln)>=10:
                                equipment.append({"file":p.name,"id":info["id"],"page":i,"line":ln})
                else:
                    info["role"]="Чертёж"
                    drawings.append({"id":info["id"],"name":p.name,"pages":head,"fragments":fragments,"sha256":digest})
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
            warnings.append(f"{p.name}: не удалось прочитать ({type(exc).__name__}).")
            versions.append((p.name,"error",mtime,size))
    return {"files":files,"drawings":drawings,"task":task,"equipment":equipment,"stock":stock,"warnings":warnings,"curated":curated,"source_version":sha256(repr(versions).encode("utf-8")).hexdigest()}

def bundle():
    return load_snapshot(snapshot())
