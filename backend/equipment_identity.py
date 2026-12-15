"""A catalogue citation is not an independent machine in a What-If run."""
import re
import unicodedata


IDENTITY_POLICY = "model-evidence-v1"
MODEL_NOTE = ("Несколько строк каталога относятся к одной модели. Независимые станки "
              "и их доступность не подтверждены; количества не суммируются.")
_HOMOGLYPHS = str.maketrans("АВЕКМНОРСТУХ", "ABEKMHOPCTYX")
_UNIT = re.compile(
    r"\b(инв(?:ентарный)?|зав(?:одской)?|сер(?:ийный)?)\.?\s*(?:№|номер|no\.?)\s*"
    r"([a-zа-яё0-9][a-zа-яё0-9./_-]*)", re.I)
_CODE = re.compile(r"[A-ZА-ЯЁ0-9]+(?:[./-][A-ZА-ЯЁ0-9]+)*", re.I)


def _normal(value):
    value = unicodedata.normalize("NFKC", value).upper().translate(_HOMOGLYPHS)
    return re.sub(r"(?<=[A-ZА-ЯЁ])[-‐‑–—\s]+(?=\d)", "", value)


def _model(text):
    """Conservative model token: ignore row numbers, quantities and work envelopes."""
    tokens = re.sub("[‐‑–—]", "-", text).split()
    for i, token in enumerate(tokens):
        token = token.strip("().,:;")
        if not _CODE.fullmatch(token) or sum(ch.isdigit() for ch in token) < 2:
            continue
        if re.search(r"\d[хx]\d|\d(?:мм|кг)$", token, re.I):
            continue
        # A separated machine model (DMU 50, VMC 3016D) precedes its CNC code.
        if i and re.fullmatch(r"[A-Z]{2,6}", tokens[i-1]) and re.match(r"\d", token):
            return tokens[i-1] + " " + token
        if not any(ch.isalpha() for ch in token):
            continue
        return token
    numeric = re.search(r"\s(\d{4,5})\s+\d{1,3}$", text)
    return numeric[1] if numeric else None


def _identity(row):
    text = row.get("name") or row["excerpt"]
    match = _UNIT.search(text)
    unit = (match[1][:3].lower(), match[2].upper()) if match else None
    model = row.get("model") or _model(_UNIT.sub("", text))
    # Never infer an asset number from a table number, page, shop or quantity.
    return (("model", _normal(model)) if model else ("line", text.casefold())), model, unit


def machine_keys(row):
    return {r["key"] for r in row.get("source_rows") or [row]}


def machine_sources(row):
    return [s.get("source") or s for s in row.get("source_rows") or [row]]


def find_machine(candidates, key):
    """Preserve the exact citation of an old choice, even if it is not the first."""
    for row in candidates:
        if row["key"] == key:
            return row
        for citation in row.get("source_rows", ()):
            if citation["key"] == key:
                return {**row, **citation, "canonical_key": row["key"]}
    return None


def group_machines(rows, excluded=()):
    """Group before exclusion and the display limit; retain the first stable row key.

    Only split a model by asset number if every row identifies a unit in the same
    numbering scheme. An unlabelled row is not evidence of an additional machine.
    """
    groups = {}
    for row in rows:
        identity, model, unit = _identity(row)
        groups.setdefault(identity, []).append((row, model, unit))
    candidates = []
    for entries in groups.values():
        schemes = {unit and unit[0] for _, _, unit in entries}
        split = len(schemes) == 1 and None not in schemes
        units = {}
        for row, _, unit in entries:
            units.setdefault(unit if split else None, {}).setdefault(row["key"], row)
        for citations in units.values():
            if not citations.keys().isdisjoint(excluded):
                continue
            first = next(iter(citations.values()))
            if len(citations) == 1:
                candidates.append(first)
                continue
            refs = [{k: r[k] for k in ("key", "file", "file_id", "page", "section", "excerpt", "source", "name")
                     if k in r} for r in citations.values()]
            candidate = {**first, "source_rows": refs, "model": entries[0][1],
                         "identity_note": MODEL_NOTE, "availability": "unknown", "quantity": None}
            if not split and candidate["model"] and not first.get("name"):
                # The last column of a raw citation is a row quantity, not verified stock.
                candidate["name"] = candidate["model"]
            candidates.append(candidate)
    return candidates
