"""Редактируемые справочники завода: станки и склад инструмента.

Начальные данные берутся из файлов комплекта (PDF оборудования и XLSX склада).
Дальше технолог правит их в программе; каждое изменение пишется в историю,
любую строку или весь справочник можно вернуть «как в файле».
"""
from contextlib import contextmanager
from datetime import datetime, timezone
from hashlib import sha256
import json
import os
from tempfile import NamedTemporaryFile
import re
import sqlite3
from uuid import uuid4

from .plant_parse import parse_equipment, KIND_LABEL, CURATED_CNC_SHA256

SHARED_STOCK_NAME = "Перечень инструмента на складе.xlsx"
SHARED_MACHINE_NAME = "Оборудование предприятия.pdf"
SHARED_MACHINE_SOURCE = "Общий каталог оборудования (копия для проекта)"
SHARED_PUBLISHED_SOURCE = "Общий PDF-каталог · " + SHARED_MACHINE_NAME
SHARED_PROJECT_SOURCE = "Копия общего PDF-каталога"

MACHINE_FIELDS = ("section", "table", "group", "name", "model", "quantity", "cnc", "kind", "available", "note",
                  "max_diameter_mm", "max_length_mm", "table_mm", "max_part_mm", "max_mass_kg", "range")
STOCK_FIELDS = ("name", "unit", "quantity", "kind", "note")

TOOL_KINDS = (
    ("insert", "Пластина", r"^(пласт|в-ки|вставк)"),
    ("drill", "Сверло", r"^сверл"),
    ("mill", "Фреза", r"^фрез"),
    ("cutter", "Резец", r"^(резец|резцов|державк|алмазный резец)"),
    ("tap", "Метчик", r"^метчик"),
    ("die", "Плашка", r"^плашк"),
    ("reamer", "Развёртка", r"^развертк|^развёртк"),
    ("countersink", "Зенкер, зенковка", r"^зенк"),
    ("grinding", "Шлифовальный круг, абразив", r"^(шлиф|круг|абразив|алмазн|эльбор|брус|головка)"),
    ("gauge", "Калибр, измерительный", r"^(калибр|скоба|пробк|кольц|штанген|микрометр|индикатор|угломер|шаблон)"),
    ("holder", "Оправка, патрон, цанга", r"^(оправк|патрон|цанг|втулк|адаптер|переходн)"),
    ("broach", "Протяжка", r"^протяжк"),
    ("component", "Компонент", r""),
    ("part", "Деталь", r""),
    ("other", "Прочее", r""),
)
TOOL_KIND_LABEL = {k: label for k, label, _ in TOOL_KINDS}

LOOKALIKE = str.maketrans("авекмнорстухё", "abekmhopctyxe")


def norm(text):
    text = (text or "").lower().replace("ё", "е")
    text = re.sub(r"[×*]", "x", text).replace(",", ".")
    return text.translate(LOOKALIKE)


def matches(query, *texts):
    hay = norm(" ".join(str(t) for t in texts if t is not None))
    return all(token in hay for token in norm(query).split())


def tool_kind(name):
    low = (name or "").lower().strip()
    for key, _, pattern in TOOL_KINDS:
        if pattern and re.search(pattern, low):
            return key
    return "other"


def split_unit(raw):
    m = re.match(r"^(.*?),\s*([^,]{1,8})$", raw.strip())
    return (m.group(1).strip(), m.group(2).strip()) if m else (raw.strip(), "шт")


def now():
    return datetime.now(timezone.utc).isoformat(timespec="seconds")


class PlantStore:
    def __init__(self, path, bundle_loader, equipment_file=None, folder=None, machine_fallback=None, stock_file=None):
        self.path = path
        self.bundle_loader = bundle_loader
        self.equipment_file = equipment_file
        self.folder = folder          # папка с файлами проекта; None — общий комплект
        self.machine_fallback = machine_fallback
        self.stock_file = stock_file

    @contextmanager
    def db(self):
        self.path.parent.mkdir(parents=True, exist_ok=True)
        con = sqlite3.connect(self.path)
        con.row_factory = sqlite3.Row
        try:
            con.executescript("""
                CREATE TABLE IF NOT EXISTS plant_item (
                    kind TEXT NOT NULL, key TEXT NOT NULL, content TEXT NOT NULL, origin TEXT,
                    deleted INTEGER NOT NULL DEFAULT 0, edited INTEGER NOT NULL DEFAULT 0, pos INTEGER,
                    PRIMARY KEY(kind, key));
                CREATE TABLE IF NOT EXISTS plant_change (
                    id INTEGER PRIMARY KEY AUTOINCREMENT, kind TEXT NOT NULL, key TEXT NOT NULL,
                    at TEXT NOT NULL, action TEXT NOT NULL, before TEXT, after TEXT);
                CREATE TABLE IF NOT EXISTS plant_meta (kind TEXT PRIMARY KEY, seeded TEXT, source TEXT);
                CREATE TABLE IF NOT EXISTS plant_import (
                    kind TEXT PRIMARY KEY, source TEXT NOT NULL, content TEXT NOT NULL);
                CREATE TABLE IF NOT EXISTS plant_stock_backup (id INTEGER PRIMARY KEY CHECK(id=1), content TEXT NOT NULL);
            """)
            yield con
            con.commit()
        finally:
            con.close()

    # ---------- seeding ----------
    def _seed_rows(self, kind):
        if kind == "stock" and self.stock_file and self.stock_file.is_file():
            from .sources import xlsx_stock
            date, entries = xlsx_stock(self.stock_file)
            return self._stock_rows(self.stock_file.name, date, entries)
        data = self.bundle_loader()
        if kind == "machine":
            from . import sources
            if self.has_shared_equipment():
                return self._shared_rows(), SHARED_PUBLISHED_SOURCE
            name = next((f["name"] for f in data["files"] if f.get("role") == "Каталог оборудования"), None)
            if not name:
                if self.machine_fallback is not None:
                    shared = self.machine_fallback.all("machine")
                    if shared:
                        return [{k: v for k, v in row.items() if k not in ("edited", "added", "was")}
                                for row in shared], (SHARED_PROJECT_SOURCE if self.machine_fallback.has_shared_equipment()
                                                     else SHARED_MACHINE_SOURCE)
                return [], None
            rows = parse_equipment((self.folder or sources.FOLDER) / name)
            return rows, name
        stock = data.get("stock")
        if not stock or not stock.get("file"):
            return [], None
        return self._stock_rows(stock["file"], stock.get("date"), stock["rows"])

    def has_shared_equipment(self):
        return self.equipment_file is not None and self.equipment_file.is_file()

    def _shared_rows(self):
        return [{**row, "source": {**(row.get("source") or {}), "shared_catalog": True}}
                for row in parse_equipment(self.equipment_file)]

    def _merge_machines(self, con, rows, source):
        index = con.execute("SELECT COALESCE(MAX(pos),0)+1 FROM plant_item WHERE kind='machine'").fetchone()[0]
        con.executemany("INSERT OR IGNORE INTO plant_item(kind,key,content,origin,pos) VALUES('machine',?,?,?,?)",
                        [(r["key"], json.dumps(r, ensure_ascii=False), json.dumps(r, ensure_ascii=False), index+i)
                         for i, r in enumerate(rows)])
        con.execute("INSERT OR REPLACE INTO plant_meta VALUES('machine',?,?)", (now(), source))

    def publish_shared_equipment(self, content):
        if self.equipment_file is None:
            raise ValueError("Общий каталог не настроен.")
        if sha256(content).hexdigest() != CURATED_CNC_SHA256:
            raise ValueError("В общий доступ можно опубликовать только согласованную версию каталога.")
        target = self.equipment_file
        target.parent.mkdir(parents=True, exist_ok=True)
        if not self.has_shared_equipment():
            with NamedTemporaryFile(dir=target.parent, delete=False) as out:
                temp = target.parent / os.path.basename(out.name)
                out.write(content)
            try:
                os.replace(temp, target)
            finally:
                temp.unlink(missing_ok=True)
        with self.db() as con:
            con.execute("BEGIN IMMEDIATE")
            meta = con.execute("SELECT source FROM plant_meta WHERE kind='machine'").fetchone()
            if meta is None or meta["source"] != SHARED_PUBLISHED_SOURCE or not con.execute(
                    "SELECT 1 FROM plant_item WHERE kind='machine' LIMIT 1").fetchone():
                self._merge_machines(con, self._shared_rows(), SHARED_PUBLISHED_SOURCE)
        return {"source": SHARED_MACHINE_NAME, "total": len(self.all("machine"))}

    @staticmethod
    def _stock_rows(file, date, entries):
        rows = []
        for r in entries:
            name, unit = split_unit(r["name"])
            rows.append({
                "key": sha256(f'{r["sheet"]}:{r["row"]}:{r["name"]}'.encode()).hexdigest()[:16],
                "name": name, "unit": unit, "quantity": r["quantity"], "kind": tool_kind(name), "note": "",
                "source": {"file": file, "section": f'{r["sheet"]}!{r.get("column", "A")}{r["row"]}', "excerpt": r["name"],
                           "date": date},
            })
        return rows, f'{file} на {date or "дату выгрузки"}'

    @staticmethod
    def _backup_stock(con):
        snapshot = {table: [dict(row) for row in con.execute(f"SELECT * FROM {table} WHERE kind='stock'")]
                    for table in ("plant_item", "plant_meta", "plant_import")}
        con.execute("INSERT OR REPLACE INTO plant_stock_backup VALUES(1,?)",
                    (json.dumps(snapshot, ensure_ascii=False),))

    def restore_stock_snapshot(self):
        with self.db() as con:
            con.execute("BEGIN IMMEDIATE")
            record = con.execute("SELECT content FROM plant_stock_backup WHERE id=1").fetchone()
            if record is None:
                raise ValueError("Нет снимка до импорта или сброса.")
            data = json.loads(record["content"])
            # Swap with the current snapshot, so restoring is itself reversible.
            self._backup_stock(con)
            for table, columns in (
                ("plant_item", ("kind", "key", "content", "origin", "deleted", "edited", "pos")),
                ("plant_meta", ("kind", "seeded", "source")),
                ("plant_import", ("kind", "source", "content")),
            ):
                con.execute(f"DELETE FROM {table} WHERE kind='stock'")
                con.executemany(f"INSERT INTO {table} ({','.join(columns)}) VALUES({','.join('?' for _ in columns)})",
                                [tuple(row[c] for c in columns) for row in data[table]])
            self._log(con, "stock", "*", "restore_snapshot", None, None)
        return {"ok": True}

    def import_stock(self, name, date, entries, replace=False):
        rows, source = self._stock_rows(name, date, entries)
        if not rows:
            raise ValueError("Нет читаемых складских позиций. Нужны наименование и остаток.")
        self.ensure("stock")
        with self.db() as con:
            con.execute("BEGIN IMMEDIATE")
            exists = con.execute("SELECT 1 FROM plant_item WHERE kind='stock' LIMIT 1").fetchone()
            if exists and not replace:
                raise ValueError("Склад уже заполнен. Подтвердите его замену.")
            self._backup_stock(con)
            con.execute("INSERT OR REPLACE INTO plant_import VALUES(?,?,?)",
                        ("stock", source, json.dumps(rows, ensure_ascii=False)))
            con.execute("DELETE FROM plant_item WHERE kind='stock'")
            self._insert_seed(con, "stock", rows, source)
            self._log(con, "stock", "*", "import", None, {"file": name, "rows": len(rows), "date": date})
        return {"rows": len(rows), "name": name, "date": date}

    def reseed(self, kind):
        """Файл источника заменён: перечитать справочник с нуля (ручные правки этого вида сбрасываются)."""
        with self.db() as con:
            con.execute("DELETE FROM plant_item WHERE kind=?", (kind,))
            con.execute("DELETE FROM plant_import WHERE kind=?", (kind,))
            con.execute("DELETE FROM plant_change WHERE kind=?", (kind,))
            con.execute("DELETE FROM plant_meta WHERE kind=?", (kind,))
        self.ensure(kind)

    def ensure(self, kind):
        with self.db() as con:
            meta = con.execute("SELECT source FROM plant_meta WHERE kind=?", (kind,)).fetchone()
            if kind == "stock" and self.stock_file and self.stock_file.is_file():
                marker = con.execute("SELECT 1 FROM plant_meta WHERE kind='bundled-stock-v1'").fetchone()
                if not marker:
                    con.execute("BEGIN IMMEDIATE")
                    if not con.execute("SELECT 1 FROM plant_meta WHERE kind='bundled-stock-v1'").fetchone():
                        if not con.execute("SELECT 1 FROM plant_import WHERE kind='stock'").fetchone():
                            rows, source = self._seed_rows("stock")
                            index = con.execute("SELECT COALESCE(MAX(pos),-1)+1 FROM plant_item WHERE kind='stock'").fetchone()[0]
                            con.executemany("INSERT OR IGNORE INTO plant_item(kind,key,content,origin,pos) VALUES('stock',?,?,?,?)",
                                            [(r["key"], json.dumps(r, ensure_ascii=False), json.dumps(r, ensure_ascii=False), index+i)
                                             for i, r in enumerate(rows)])
                            con.execute("INSERT OR REPLACE INTO plant_meta VALUES('stock',?,?)", (now(), source))
                        con.execute("INSERT OR IGNORE INTO plant_meta VALUES('bundled-stock-v1',?,?)", (now(), None))
                    return
            if meta is not None:
                if kind == "machine" and meta["source"] in (None, SHARED_MACHINE_SOURCE) and self.machine_fallback is not None \
                        and self.machine_fallback.has_shared_equipment():
                    rows, source = self._seed_rows(kind)
                    self._merge_machines(con, rows, source)
                    return
                if kind != "machine" or meta["source"] is not None or self.machine_fallback is None:
                    return
                if con.execute("SELECT 1 FROM plant_item WHERE kind=? LIMIT 1", (kind,)).fetchone() or \
                        con.execute("SELECT 1 FROM plant_change WHERE kind=? LIMIT 1", (kind,)).fetchone():
                    return
            override = con.execute("SELECT source,content FROM plant_import WHERE kind=?", (kind,)).fetchone()
            rows, source = (json.loads(override["content"]), override["source"]) if override else self._seed_rows(kind)
            if meta is None or rows:
                self._insert_seed(con, kind, rows, source)

    def _insert_seed(self, con, kind, rows, source):
        con.executemany("INSERT OR REPLACE INTO plant_item(kind,key,content,origin,pos) VALUES(?,?,?,?,?)",
                            [(kind, r["key"], json.dumps(r, ensure_ascii=False), json.dumps(r, ensure_ascii=False), i)
                             for i, r in enumerate(rows)])
        con.execute("INSERT OR REPLACE INTO plant_meta VALUES(?,?,?)", (kind, now(), source))

    # ---------- reading ----------
    def all(self, kind, include_deleted=False):
        self.ensure(kind)
        with self.db() as con:
            rows = con.execute("SELECT key, content, origin, deleted, edited FROM plant_item WHERE kind=? ORDER BY pos, rowid",
                               (kind,)).fetchall()
        out = []
        for r in rows:
            if r["deleted"] and not include_deleted:
                continue
            item = json.loads(r["content"])
            origin = json.loads(r["origin"]) if r["origin"] else None
            item["edited"] = bool(r["edited"])
            item["added"] = origin is None
            if origin and item["edited"]:
                item["was"] = {f: origin.get(f) for f in item if f in origin and origin.get(f) != item.get(f)
                               and f not in ("edited", "added", "was", "source")}
            out.append(item)
        return out

    def meta(self, kind):
        self.ensure(kind)
        with self.db() as con:
            m = con.execute("SELECT seeded, source FROM plant_meta WHERE kind=?", (kind,)).fetchone()
            edited = con.execute("SELECT COUNT(*) FROM plant_item WHERE kind=? AND (edited=1 OR origin IS NULL OR deleted=1)",
                                 (kind,)).fetchone()[0]
        return {"seeded": m["seeded"], "source": m["source"], "edited": edited}

    def revision(self, kind):
        self.ensure(kind)
        with self.db() as con:
            row = con.execute("SELECT seeded, source FROM plant_meta WHERE kind=?", (kind,)).fetchone()
            edit, undone = con.execute(
                "SELECT MAX(id), SUM(CASE WHEN action LIKE 'undone:%' THEN 1 ELSE 0 END) "
                "FROM plant_change WHERE kind=?", (kind,)
            ).fetchone()
        return [row["seeded"], row["source"], edit, undone]

    def get(self, kind, key):
        item = next((x for x in self.all(kind, include_deleted=True) if x["key"] == key), None)
        if not item:
            raise KeyError(key)
        return item

    # ---------- writing ----------
    def _log(self, con, kind, key, action, before, after):
        con.execute("INSERT INTO plant_change(kind,key,at,action,before,after) VALUES(?,?,?,?,?,?)",
                    (kind, key, now(), action, json.dumps(before, ensure_ascii=False) if before is not None else None,
                     json.dumps(after, ensure_ascii=False) if after is not None else None))

    def _row(self, con, kind, key):
        r = con.execute("SELECT content, origin, deleted FROM plant_item WHERE kind=? AND key=?", (kind, key)).fetchone()
        if not r:
            raise KeyError(key)
        return r

    def update(self, kind, key, fields, action="edit"):
        allowed = MACHINE_FIELDS if kind == "machine" else STOCK_FIELDS
        self.ensure(kind)
        with self.db() as con:
            r = self._row(con, kind, key)
            item = json.loads(r["content"])
            before = {f: item.get(f) for f in fields if f in allowed}
            for f, v in fields.items():
                if f in allowed:
                    item[f] = v
            origin = json.loads(r["origin"]) if r["origin"] else None
            edited = int(origin is not None and any(item.get(f) != origin.get(f) for f in allowed))
            con.execute("UPDATE plant_item SET content=?, edited=? WHERE kind=? AND key=?",
                        (json.dumps(item, ensure_ascii=False), edited, kind, key))
            self._log(con, kind, key, action, before, {f: item.get(f) for f in before})
        return self.get(kind, key)

    def adjust(self, kind, key, delta):
        item = self.get(kind, key)
        current = item.get("quantity") or 0
        value = round(max(0.0, float(current) + float(delta)), 3)
        if kind == "machine" or item.get("unit") == "шт":
            value = int(round(value))
        return self.update(kind, key, {"quantity": value}, action="adjust")

    def add(self, kind, fields):
        allowed = MACHINE_FIELDS if kind == "machine" else STOCK_FIELDS
        item = {f: fields.get(f) for f in allowed}
        item["key"] = "u" + uuid4().hex[:15]
        item["source"] = {"file": None, "section": "добавлено вручную", "excerpt": None}
        if kind == "machine":
            item.setdefault("available", True)
            item["available"] = True if item["available"] is None else item["available"]
            item["kind"] = item.get("kind") or "other"
        else:
            item["kind"] = item.get("kind") or tool_kind(item.get("name"))
            item["unit"] = item.get("unit") or "шт"
        self.ensure(kind)
        with self.db() as con:
            pos = con.execute("SELECT COALESCE(MAX(pos),0)+1 FROM plant_item WHERE kind=?", (kind,)).fetchone()[0]
            con.execute("INSERT INTO plant_item(kind,key,content,origin,pos,edited) VALUES(?,?,?,NULL,?,1)",
                        (kind, item["key"], json.dumps(item, ensure_ascii=False), pos))
            self._log(con, kind, item["key"], "add", None, item)
        return self.get(kind, item["key"])

    def delete(self, kind, key):
        self.ensure(kind)
        with self.db() as con:
            r = self._row(con, kind, key)
            if r["origin"] is None:
                con.execute("DELETE FROM plant_item WHERE kind=? AND key=?", (kind, key))
            else:
                con.execute("UPDATE plant_item SET deleted=1 WHERE kind=? AND key=?", (kind, key))
            self._log(con, kind, key, "delete", json.loads(r["content"]), None)

    def reset(self, kind, key=None):
        self.ensure(kind)
        with self.db() as con:
            if key is None:
                if kind == "stock":
                    con.execute("BEGIN IMMEDIATE")
                    self._backup_stock(con)
                con.execute("DELETE FROM plant_item WHERE kind=?", (kind,))
                con.execute("DELETE FROM plant_meta WHERE kind=?", (kind,))
                self._log(con, kind, "*", "reset", None, None)
            else:
                r = self._row(con, kind, key)
                if r["origin"] is None:
                    raise ValueError("Позиция добавлена вручную, в файле её нет. Её можно только удалить.")
                con.execute("UPDATE plant_item SET content=origin, edited=0, deleted=0 WHERE kind=? AND key=?", (kind, key))
                self._log(con, kind, key, "reset", json.loads(r["content"]), json.loads(r["origin"]))
        if key is None:
            self.ensure(kind)
            return None
        return self.get(kind, key)

    def undo(self, kind):
        """Отменить последнее изменение (кроме полного сброса)."""
        self.ensure(kind)
        with self.db() as con:
            ch = con.execute("SELECT * FROM plant_change WHERE kind=? AND action NOT IN ('reset','undo','import') "
                             "AND action NOT LIKE 'undone:%' "
                             "AND id > COALESCE((SELECT MAX(id) FROM plant_change WHERE kind=? AND key='*'),0) "
                             "ORDER BY id DESC LIMIT 1", (kind, kind)).fetchone()
            if not ch:
                return None
            con.execute("UPDATE plant_change SET action='undone:'||action WHERE id=?", (ch["id"],))
        key, action = ch["key"], ch["action"]
        before = json.loads(ch["before"]) if ch["before"] else None
        if action == "add":
            with self.db() as con:
                con.execute("DELETE FROM plant_item WHERE kind=? AND key=?", (kind, key))
        elif action == "delete":
            with self.db() as con:
                con.execute("UPDATE plant_item SET deleted=0 WHERE kind=? AND key=?", (kind, key))
                if not con.execute("SELECT 1 FROM plant_item WHERE kind=? AND key=?", (kind, key)).fetchone():
                    con.execute("INSERT INTO plant_item(kind,key,content,origin,edited) VALUES(?,?,?,NULL,1)",
                                (kind, key, json.dumps(before, ensure_ascii=False)))
        elif before:
            with self.db() as con:
                r = self._row(con, kind, key)
                item = json.loads(r["content"])
                item.update(before)
                origin = json.loads(r["origin"]) if r["origin"] else None
                allowed = MACHINE_FIELDS if kind == "machine" else STOCK_FIELDS
                edited = int(origin is None or any(item.get(f) != origin.get(f) for f in allowed))
                con.execute("UPDATE plant_item SET content=?, edited=? WHERE kind=? AND key=?",
                            (json.dumps(item, ensure_ascii=False), edited, kind, key))
        return {"key": key, "action": action}

    def history(self, kind, key=None, limit=50):
        self.ensure(kind)
        with self.db() as con:
            sql = "SELECT id, key, at, action, before, after FROM plant_change WHERE kind=?"
            args = [kind]
            if key:
                sql += " AND key=?"
                args.append(key)
            rows = con.execute(sql + " ORDER BY id DESC LIMIT ?", (*args, limit)).fetchall()
        return [{"id": r["id"], "key": r["key"], "at": r["at"], "action": r["action"],
                 "before": json.loads(r["before"]) if r["before"] else None,
                 "after": json.loads(r["after"]) if r["after"] else None} for r in rows]


def _num(v):
    return v if isinstance(v, (int, float)) else None


def _dims(text):
    if not text:
        return []
    return sorted((float(x.replace(",", ".")) for x in re.findall(r"\d+(?:[.,]\d+)?", str(text).split("(")[0])), reverse=True)


def fits(machine, diameter=None, length=None, width=None, height=None):
    """True — проходит, False — не проходит, None — габарит станка не задан."""
    if diameter is None and length is None:
        return True
    checks = []
    d, l = _num(machine.get("max_diameter_mm")), _num(machine.get("max_length_mm"))
    part = _dims(machine.get("max_part_mm")) or _dims(machine.get("table_mm"))
    if d is not None or l is not None:
        if diameter is not None and d is not None:
            checks.append(diameter <= d)
        if length is not None and l is not None:
            checks.append(length <= l)
    elif part:
        need = sorted([x for x in (diameter, length, width, height) if x is not None], reverse=True)
        checks.append(all(n <= p for n, p in zip(need, part)))
    elif machine.get("range"):
        nums = _dims(machine["range"])
        if nums and diameter is not None:
            checks.append(diameter <= max(nums))
    return all(checks) if checks else None


def filter_machines(items, q="", section="", kind="", cnc=None, working=None, diameter=None, length=None):
    out = []
    for m in items:
        if q and not matches(q, m.get("model"), m.get("name"), m.get("group"), m.get("cnc"), m.get("note")):
            continue
        if section and m.get("section") != section:
            continue
        if kind and m.get("kind") != kind:
            continue
        if cnc is True and not m.get("cnc"):
            continue
        if working is True and (not m.get("available") or not m.get("quantity")):
            continue
        fit = fits(m, diameter, length)
        if fit is False:
            continue
        out.append({**m, "fit": fit if (diameter is not None or length is not None) else None})
    if diameter is not None or length is not None:
        out.sort(key=lambda m: 0 if m["fit"] is True else 1)
    return out


def filter_stock(items, q="", kind="", in_stock=None, edited=None):
    out = []
    for s in items:
        if q and not matches(q, s.get("name"), s.get("note")):
            continue
        if kind and s.get("kind") != kind:
            continue
        if in_stock is True and not (s.get("quantity") or 0) > 0:
            continue
        if edited is True and not (s.get("edited") or s.get("added")):
            continue
        out.append(s)
    return out


__all__ = ["PlantStore", "filter_machines", "filter_stock", "fits", "matches", "KIND_LABEL", "TOOL_KIND_LABEL",
           "TOOL_KINDS"]
