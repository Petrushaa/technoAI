"""One local, read-only development run. No approvals are created here."""
from hashlib import sha256
import json
from math import isfinite

from pydantic import ValidationError

from . import engine
from .calc import AllowanceInput, NormInput, TurningInput, allowance, norm, spindle_speeds, turning
from .production import PRESETS, DevelopmentInput
from .public_norms import PublicInput, public_estimate
from .turn_review import scope_times, reviewed_allowance

WAIT = "ожидает выполнения"
DONE = "выполнено"
SUGGEST = "рекомендация"
NEED = "нужны данные"
CHECK = "требует проверки"
ERROR = "ошибка"

STEPS = ("drawing", "requirements", "blank", "route", "equipment", "tools",
         "allowances", "cutting", "time", "validation", "summary")
TIME_METHODS = {"calculation": TurningInput, "norm": NormInput, "public": PublicInput}
CUTTING = {"turn", "mill", "bore", "thread", "spline", "finish"}
TURN_FIELDS = ("diameter_mm", "length_mm", "cutting_speed_m_min", "feed_mm_rev", "passes")
NORM_FIELDS = ("auxiliary_min", "service_rest_pct", "setup_min")
TIME_KEYS = ("t_unit_min", "t_setup_min", "t_unit_calc_min")
BLANK_METHODS = {"casting": "Отливка", "rolled": "Стальной прокат", "forging": "Поковка"}


def preset_revision(preset_id, profile=None):
    payload = json.dumps(profile if profile is not None else PRESETS[preset_id], sort_keys=True, ensure_ascii=False)
    return sha256(payload.encode()).hexdigest()


def value(item, origin, source, status=CHECK):
    if item is None or item == "":
        return {"value": None, "origin": None, "source": None, "status": NEED}
    return {"value": item, "origin": origin, "source": source, "status": status}


class Development:
    def __init__(self, doc, data, reviews, revision, request: DevelopmentInput, profile=None):
        self.doc, self.data, self.request = doc, data, request
        self.preset = profile if profile is not None else PRESETS[request.preset_id]
        self.features = {}
        self.reviews = {k: v for k, v in reviews.items() if not v["stale"]}
        self.stale = [k for k, v in reviews.items() if v["stale"]]
        self.review_conflicts = []
        self.questions = []
        self.ops = []
        self.prepared = {}
        self.analytic = {}
        self.steps = dict.fromkeys(STEPS, WAIT)
        self.result = {
            "draft_only": True, "mode": "deterministic", "source_revision": revision,
            "preset_revision": preset_revision(request.preset_id, profile),
            "drawing": {"id": doc["id"], "file": doc["name"], "sha256": doc["sha256"],
                        "temporary": bool(doc.get("uploaded"))},
            "sources": data["files"], "preset": self.preset, "production": {},
            "facts": [], "features": [], "requirements": [], "blank": None,
            "material": value(None, None, None), "variant": None,
            "operations": self.ops, "allowances": {}, "stale_reviews": self.stale,
            "reviews_to_recheck": self.review_conflicts,
            "recommendations": [], "issues": list(data["warnings"]),
            "questions": self.questions, "steps": self.steps,
        }

    def ask(self, key, message, fields=(), status=NEED):
        self.questions.append({"id": key, "message": message, "fields": list(fields), "status": status})

    def suspend_reviews(self):
        self.review_conflicts.extend(self.reviews)
        self.reviews.clear()

    def run(self):
        for step in STEPS:
            try:
                self.steps[step] = getattr(self, step)()
            except Exception as exc:
                self.steps[step] = self.failure(step, exc)
        return self.result

    def failure(self, key, exc):
        if isinstance(exc, ValidationError):
            detail = exc.errors()[0]["msg"]
            self.ask(key, detail, status=CHECK)
            return CHECK
        self.ask(key, f"Не удалось выполнить расчёт или подбор ({type(exc).__name__}).", status=ERROR)
        return ERROR

    def each(self, stage, items, process):
        statuses = []
        for key, item in items:
            try:
                statuses.append(process(key, item))
            except Exception as exc:
                statuses.append(self.failure(f"{stage}.{key}", exc))
        return next((s for s in (ERROR, CHECK, NEED, SUGGEST) if s in statuses),
                    DONE if statuses else NEED)

    def drawing(self):
        answers = {}
        if self.request.material is not None:
            answers["material_answer"] = self.request.material
        if self.request.variant is not None:
            answers["variant_answer"] = self.request.variant
        f = self.features = engine.drawing_facts(self.doc, self.data, **answers)
        if f["identity_changed"] or f["conflicts"]:
            self.suspend_reviews()
        for key, message in f["conflicts"]:
            self.ask(key + ".conflict", message, status=CHECK)
        self.result["issues"].extend(f["issues"])
        def annotate(fact):
            origin = fact.get("origin", "task" if fact["label"] == "Исполнение по ТЗ" else "drawing")
            return {**fact, "origin": origin, "status": CHECK}

        for fact in f["facts"]:
            self.result["facts"].append(annotate(fact))
        self.result["drawing"]["title"] = f["name"]["value"] if f["name"] else self.doc["name"]
        if f["material"]:
            self.result["material"] = annotate(f["material"])
        self.result["features"] = [annotate(x) for x in f["elements"]]
        if not f["material"]:
            self.ask("material", "Уточните материал по основной надписи.", ("value", "source"))
        if not f["type"]:
            self.ask("drawing", "Уточните тип детали и разметку чертежа для построения маршрута.")
        return CHECK if f["conflicts"] else NEED if not f["type"] or not f["material"] else DONE

    def requirements(self):
        before = len(self.questions)
        task = self.data["task"]
        source = task["file"]
        production = self.result["production"]
        for key, field in (("production", "production"), ("planning_load_factor", "load_factor")):
            actual = task[field]
            if actual is not None and actual != self.preset[key]:
                self.ask(key, f"Проверьте расхождение ТЗ ({actual}) и пресета ({self.preset[key]}).",
                         status=CHECK)
            production[key] = (value(actual, "task", source) if actual is not None else
                               value(self.preset[key], "preset", self.preset["id"]))
        production["batch"] = value(self.request.batch, "answer", self.request.batch_source or None)
        if self.request.batch and not self.request.batch_source:
            production["batch"]["status"] = NEED
        self.result["catalogs"] = {
            key: [f["id"] for f in self.data["files"] if f["role"] == role]
            for key, role in self.preset["references"].items() if isinstance(role, str)
        }
        self.result["stock_date"] = self.data["stock"]["date"]
        variant = self.features.get("variant")
        self.result["variant"] = {"origin": "task", **variant, "status": CHECK} if variant else None
        if self.features.get("options") and not variant:
            self.ask("variant", "Уточните исполнение по чертежу.", ("variant", "figure", "source"))
            self.result["variant_options"] = self.features["options"]
        if variant and variant.get("origin") == "answer":
            self.ask("variant.geometry", "Сверьте привязку выносок и переходов к указанному исполнению.", status=CHECK)
        self.result["requirements"] = [{**x, "origin": "drawing", "status": CHECK}
                                       for x in self.features.get("requirements", [])]
        if variant and variant.get("origin") != "answer" and not self.features["spline"] and any("шлицев" in s.lower() for s in task["paragraphs"]):
            self.ask("spline", "Сверьте выноску шлицев с исполнением по ТЗ.", status=CHECK)
        return CHECK if len(self.questions) > before else DONE

    def blank(self):
        blank = engine.propose_blank(self.features, self.data) if self.features else None
        if not blank:
            return NEED
        self.result["blank"] = {**blank, "origin": "rule", "status": SUGGEST}
        self.result["recommendations"].append({"target": "blank", **self.result["blank"]})
        answer = self.request.blank
        methods = ["casting"] if self.features["casting"] else ["rolled", "forging"]
        self.result["blank"]["alternatives"] = [{"id": key, "title": BLANK_METHODS[key]} for key in methods]
        if answer:
            self.suspend_reviews()
            if answer.method not in methods:
                self.ask("blank.conflict", "Указанный тип заготовки расходится с чертежом или правилами подбора.", status=CHECK)
                return CHECK
            self.features["blank_method"] = answer.method
            self.result["blank"]["selection"] = {**answer.model_dump(), "origin": "answer", "status": CHECK}
            self.result["recommendations"][0]["selection"] = self.result["blank"]["selection"]
            return CHECK
        if not self.features["casting"]:
            self.ask("blank", "Уточните способ получения и размеры заготовки для сравнения проката и поковки.",
                     ("method", "dimensions", "source"))
        return SUGGEST

    def route(self):
        if not self.features:
            return NEED
        for op in engine.preliminary_route(self.features):
            key = op["id"]
            review = self.reviews.get(key)
            op.update(origin="rule", status=SUGGEST, rule=f"rules.json#stages/{key}",
                      review=review, selected_machine=None, selected_tool=None,
                      time=None, cutting=None, parameters={})
            if key=="turn" and (scope:=engine.turning_scope(self.features,self.data)):
                op["turning_scope"]=scope
            if review:
                op["review"] = {**review, "origin": "engineer", "source": review["updated"],
                                "status": DONE if review["checked"] else CHECK}
                if review["checked"]:
                    op["selected_machine"] = review["selected_machine"]
                    op["selected_tool"] = review["selected_tool"]
                if op.get("turning_scope"):
                    op["allowance_review"] = reviewed_allowance(review)
            self.ops.append(op)
        if self.ops:
            self.result["recommendations"].append({
                "target": "route", "origin": "rule", "source": "rules.json",
                "status": SUGGEST, "operations": [o["id"] for o in self.ops]})
        return SUGGEST if self.ops else NEED

    def resources(self, kind):
        def match(key, op):
            if kind == "tools" and not engine.STAGES[key]["tool"]:
                return DONE
            if kind == "tools" and key == "blank" and self.features.get("blank_method") == "forging":
                self.ask("tools.blank", "Уточните оснастку для ковки. Каталог подбора оснастки не подключён.")
                return NEED
            if kind=="tools" and key=="blank" and self.features["casting"]:
                self.ask("tools.blank","Для получения отливки инструмент не подобран. Уточните оснастку литейного участка.")
                return NEED
            candidates = (engine.equipment_for(key, self.features, self.data)
                          if kind == "equipment" else engine.tools_for(key, self.data))
            op[kind] = [{**entry, "origin": "catalog", "status": SUGGEST} for entry in candidates]
            if not candidates:
                label = "оборудование" if kind == "equipment" else "инструмент"
                self.ask(f"{kind}.{key}", f"{op['number']} · Уточните {label}. Совпадений в комплекте нет.")
                return NEED
            return SUGGEST
        return self.each(kind, ((o["id"], o) for o in self.ops), match)

    def equipment(self):
        return self.resources("equipment")

    def tools(self):
        return self.resources("tools")

    def allowances(self):
        def check(surface, answer):
            inputs = answer.model_dump(exclude_none=True)
            result = {"inputs": inputs, "result": None, "origin": "answer", "status": NEED}
            self.result["allowances"][surface] = result
            missing = [k for k in AllowanceInput.model_fields if not inputs.get(k)]
            if missing:
                self.ask(f"allowances.{surface}", f"{surface} · Дополните цепочку размеров.", missing)
                return NEED
            result["status"] = CHECK
            estimate = allowance(AllowanceInput(**inputs))
            result.update(result=estimate, status=CHECK, source=inputs["input_source"])
            if not estimate["positive"]:
                self.ask(f"allowances.{surface}", estimate["note"], status=CHECK)
                return CHECK
            return DONE

        if "allowance" not in self.preset["methods"]:
            return CHECK
        if not self.request.allowances and any(o["id"] in CUTTING for o in self.ops):
            self.ask("allowances", "Укажите обрабатываемые поверхности и предельные размеры до и после перехода.",
                     AllowanceInput.model_fields)
        return self.each("allowances", self.request.allowances.items(), check)

    def inputs(self, key, op):
        review = op["review"] or {}
        answer = self.request.operations.get(key)
        supplied = {key: block.model_dump(exclude_unset=True) for key in TIME_METHODS
                    if (block := getattr(answer, key, None)) is not None}
        if review and not review["checked"]:
            if not supplied and any(review.get(k) for k in TIME_METHODS):
                self.ask(f"reviews.{key}", "Сверьте сохранённые исходные данные операции.", status=CHECK)
                return
            review = {}
        default = "calculation" if key == "turn" else "norm"
        method = next(iter(supplied), next((k for k in TIME_METHODS if review.get(k)), default))
        if method not in self.preset["methods"] or (method != "norm" and key != "turn"):
            self.ask(f"operations.{key}", "Метод неприменим к этой операции.", status=CHECK)
            return
        saved = review.get(method) or {}
        if saved.get("demo"):
            self.ask(f"operations.{key}", "Учебные значения исключены. Укажите рабочие данные.")
            saved = {}
        changes = supplied.get(method, {})
        basis = "applicability_note" if method == "public" else "input_source"
        fields = {}
        for name in TIME_METHODS[method].model_fields:
            if name == "demo":
                continue
            if name in changes:
                fields[name] = value(changes[name], "answer", changes.get(basis) or None)
            elif name == "batch" and self.request.batch is not None and saved.get(name) is None:
                fields[name] = self.result["production"]["batch"]
            else:
                fields[name] = value(saved.get(name), "review", saved.get(basis), DONE)
        op.update(method=method, parameters=fields)
        if any(v is not None for k, v in changes.items() if k != basis) and not changes.get(basis):
            # Retain missing fields in the same list even when the new source is absent.
            fields[basis] = value(None, None, None)
        inputs = {k: v["value"] for k, v in fields.items() if v["value"] is not None}
        if inputs.get("batch") and self.request.batch and inputs["batch"] != self.request.batch:
            self.ask(f"operations.{key}.{method}.batch", "Партия операции отличается от общей. Уточните размер.",
                     ["batch"], CHECK)
            inputs.pop("batch")
            fields["batch"]["status"] = CHECK
        elif inputs.get("batch") and fields["batch"]["origin"] == "answer" and not fields["batch"]["source"]:
            inputs.pop("batch")
        return method, inputs

    def cutting(self):
        def compute(key, op):
            if key != "turn":
                return DONE
            pair = self.inputs(key, op)
            if not pair:
                return CHECK
            method, inputs = self.prepared[key] = pair
            if method != "calculation":
                return DONE
            missing = [k for k in (*TURN_FIELDS, "actual_rpm", "machine_min_rpm", "machine_max_rpm",
                                   "input_source") if not inputs.get(k)]
            if missing:
                self.ask("operations.turn.calculation", "Дополните параметры точения по переходу и паспорту.",
                         missing)
            if not inputs.get("input_source"):
                return NEED
            if any(k not in inputs for k in TURN_FIELDS):
                if inputs.get("diameter_mm") and inputs.get("cutting_speed_m_min"):
                    rpm, upper = spindle_speeds(inputs["diameter_mm"], inputs["cutting_speed_m_min"],
                                                inputs.get("machine_max_rpm"))
                    if not isfinite(rpm):
                        raise ArithmeticError("Non-finite spindle speed")
                    op["cutting"] = {"rpm_theoretical": rpm, "rpm_upper_bound": upper,
                                     "t0_min": None, "actual_speed_m_min": None, "origin": "calculation",
                                     "source": "n = 1000 V / (π D)", "status": CHECK}
                return NEED
            result = turning(TurningInput(**inputs))
            if any(isinstance(v, float) and not isfinite(v) for v in result.values()):
                raise ArithmeticError("Non-finite turning result")
            op["cutting"] = {k: result[k] for k in ("rpm_theoretical", "rpm_upper_bound",
                                                   "actual_speed_m_min", "t0_min")}
            op["cutting"].update(origin="calculation", source=result["method"], status=CHECK)
            self.analytic[key] = result
            if inputs.get("actual_rpm") and result["t0_min"] is None:
                self.ask("operations.turn.rpm", "Выбранные обороты превышают допустимые по скорости.",
                         ["actual_rpm", "cutting_speed_m_min"], CHECK)
                return CHECK
            return NEED if missing else DONE

        status = self.each("cutting", ((o["id"], o) for o in self.ops), compute)
        if not any(o.get("method") == "calculation" for o in self.ops) and status == DONE:
            return NEED
        return status

    def time(self):
        def compute(key, op):
            pair = self.prepared.get(key) if key == "turn" else self.inputs(key, op)
            if not pair:
                return CHECK
            method, inputs = pair
            if method == "public":
                result = public_estimate(PublicInput(**inputs))
                required = ["standard_lathe", "power_kw", "applicability_note", "single_station",
                            "swing_mm", "fixture", "complexity", "tool_count", "replace_fixture",
                            "handling", "blank_mass_kg", "incomplete_unit_min", "transition_source"]
                if inputs.get("handling", "").startswith("tail"):
                    required.append("blank_length_mm")
            else:
                required = list(NORM_FIELDS)
                if method == "norm":
                    required += ["t0_min", "input_source"]
                    result = norm(NormInput(**inputs)) if inputs.get("input_source") else None
                else:
                    result = self.analytic.get(key)
                    if result is None and inputs.get("setup_min") is not None and inputs.get("input_source"):
                        result = norm(NormInput(**{k: v for k, v in inputs.items() if k in NormInput.model_fields}))
            missing = [k for k in required if inputs.get(k) in (None, "")]
            if missing:
                self.ask(f"operations.{key}.{method}.time",
                         f"{op['number']} · Дополните исходные данные для нормы времени.", missing)
            if result is None:
                if op.get("turning_scope"):
                    blocked=scope_times({},inputs,op.get("review"),method)
                    self.ask("turn.evidence","Для 010 не подтверждены входы перехода и нормы.",blocked["scope_missing"])
                    self.ask("turn.setup_source","Укажите отдельное основание Тпз: карту наладки или подтверждённый замер.")
                return NEED
            if op.get("turning_scope"):
                review=op["review"] or {}
                saved=review.get(method) or {}
                setup_review=review if inputs.get("setup_min")==saved.get("setup_min") else {}
                if any(inputs.get(k)!=saved.get(k) for k in set(inputs)|set(saved) if k not in ("batch","demo")):
                    review={}
                result=scope_times(result,inputs,review,method,setup_review=setup_review)
                if result["scope_missing"]:
                    self.ask("turn.evidence","Для 010 не подтверждены входы перехода и нормы.",result["scope_missing"])
                    if op["cutting"]:
                        op["cutting"]["t0_min"]=None
                if result["t_setup_min"] is None:
                    self.ask("turn.setup_source","Укажите отдельное основание Тпз: карту наладки или подтверждённый замер.")
            op["time"] = {**result, "inputs": inputs, "origin": "calculation",
                          "source": result["method"], "status": CHECK}
            op["unit_min"], op["setup_min"] = result["t_unit_min"], result["t_setup_min"]
            if method == "public" and not missing and (op["setup_min"] is None or
                    result["t_handling_min"] is None or (inputs.get("batch") and op["unit_min"] is None)):
                self.ask("operations.turn.public.conditions",
                         "Проверьте условия применимости карт и замечания расчёта.", status=CHECK)
                return CHECK
            return DONE if all(result[k] is not None for k in TIME_KEYS) else NEED

        return self.each("time", ((o["id"], o) for o in self.ops), compute)

    def validation(self):
        for key in self.stale:
            self.ask(f"reviews.{key}", "Повторно сверьте решение после изменения исходников.", status=CHECK)
        for key in self.review_conflicts:
            self.ask(f"reviews.{key}", "Сверьте прежнее решение с новыми ответами о детали или заготовке.", status=CHECK)
        for key in sorted(self.request.operations.keys() - {o["id"] for o in self.ops}):
            self.ask(f"operations.{key}", "Операция отсутствует в текущем маршруте.", status=CHECK)
        if self.request.batch and not self.request.batch_source:
            self.ask("batch", "Укажите источник общей партии.", ["batch_source"])
        elif not self.request.batch and any(o["parameters"].get("batch", {}).get("value") is None
                                            for o in self.ops):
            self.ask("batch", "Укажите размер партии и основание.", ["batch", "batch_source"])
        for warning in self.data["warnings"]:
            self.ask(f"sources.{len(self.questions)}", warning, status=CHECK)
        return CHECK if self.questions else DONE

    def summary(self):
        self.result["summary"] = {
            "operations": len(self.ops),
            "with_unit_time": sum(o["unit_min"] is not None for o in self.ops),
            "with_setup_time": sum(o["setup_min"] is not None for o in self.ops),
            "questions": len(self.questions),
            "errors": [k for k, v in self.steps.items() if v == ERROR],
            "status": CHECK,
            "message": "Предварительный маршрут. Необходима инженерная проверка.",
        }
        return DONE


def develop(doc, data, reviews, revision, request, profile=None):
    return Development(doc, data, reviews, revision, request, profile).run()
