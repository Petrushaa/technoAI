"""Versioned project snapshots in the application's existing SQLite database."""
from contextlib import contextmanager
import json
import sqlite3

from fastapi import HTTPException

from .profiles import write_json


@contextmanager
def connection(path, *, write=False):
    if not write and not path.exists():
        yield None
        return
    if write:
        path.parent.mkdir(parents=True, exist_ok=True)
    conn = sqlite3.connect(path)
    try:
        if write:
            conn.executescript("""
                CREATE TABLE IF NOT EXISTS enterprise_profile (
                    id TEXT PRIMARY KEY, version INTEGER NOT NULL, content TEXT NOT NULL);
                CREATE TABLE IF NOT EXISTS work_project (
                    id TEXT PRIMARY KEY, drawing_id TEXT, filename TEXT, pdf BLOB);
                CREATE TABLE IF NOT EXISTS work_revision (
                    id TEXT NOT NULL, version INTEGER NOT NULL, content TEXT NOT NULL,
                    PRIMARY KEY(id, version));
            """)
        yield conn
        if write:
            conn.commit()
    finally:
        conn.close()


def query(conn, sql, args=()):
    if conn is None:
        return []
    try:
        return conn.execute(sql, args).fetchall()
    except sqlite3.OperationalError as exc:
        if "no such table" not in str(exc):
            raise
        return []


def local_profiles(path):
    with connection(path) as conn:
        return {key: json.loads(content) for key, content in query(conn, "SELECT id,content FROM enterprise_profile")}


def save_profile(path, profile, expected=None):
    with connection(path, write=True) as conn:
        args = profile["id"], profile["version"], write_json(profile)
        if expected is None:
            conn.execute("INSERT INTO enterprise_profile VALUES (?,?,?)", args)
        elif not conn.execute("UPDATE enterprise_profile SET version=?, content=? WHERE id=? AND version=?",
                              (args[1], args[2], args[0], expected)).rowcount:
            raise HTTPException(409, "Профиль изменился. Откройте его заново.")


def append(path, key, content, expected, drawing=None):
    with connection(path, write=True) as conn:
        conn.execute("BEGIN IMMEDIATE")
        row = conn.execute("SELECT MAX(version) FROM work_revision WHERE id=?", (key,)).fetchone()
        if (row[0] or 0) != expected:
            raise HTTPException(409, "Проект изменился. Откройте актуальную версию.")
        if drawing is not None:
            conn.execute("INSERT INTO work_project VALUES (?,?,?,?)", (key, *drawing))
        conn.execute("INSERT INTO work_revision VALUES (?,?,?)", (key, expected + 1, write_json(content)))


def record(path, key, version=None):
    with connection(path) as conn:
        versions = query(conn, "SELECT version,content FROM work_revision WHERE id=? AND (? IS NULL OR version=?) "
                               "ORDER BY version DESC LIMIT 1", (key, version, version))
        if not versions:
            raise HTTPException(404, "Проект или версия не найдены.")
        return json.loads(versions[0][1])


def drawing_ref(path, key):
    with connection(path) as conn:
        rows = query(conn, "SELECT drawing_id,filename,pdf FROM work_project WHERE id=?", (key,))
    if not rows:
        raise HTTPException(404, "Чертёж проекта не найден.")
    return rows[0]


def history(path, key=None):
    with connection(path) as conn:
        if key:
            rows = query(conn, "SELECT content FROM work_revision WHERE id=? ORDER BY version DESC", (key,))
        else:
            rows = query(conn, """SELECT r.content FROM work_revision r JOIN
                         (SELECT id, MAX(version) AS version FROM work_revision GROUP BY id) latest
                         ON r.id=latest.id AND r.version=latest.version ORDER BY r.rowid DESC""")
    return [dict(id=r["id"], version=r["version"], title=r["result"]["drawing"].get("title", r["result"]["drawing"]["file"]),
                 profile=r["result"]["preset"]["name"], saved=r["saved"], event=r["event"])
            for raw, in rows if (r := json.loads(raw))]
