"use client";
import {useCallback, useEffect, useRef, useState} from "react";
import {reviewTarget, focusReviewField} from "./review-links.mjs";
import {aiAction} from "./ai-action.mjs";
import {readNumberEntry} from "./number-entry.mjs";
import {useDraftInput} from "./use-draft-input.mjs";
import {routeKindChanges} from "./route-edits.mjs";
import {confirmationDestination} from "./stage-navigation.mjs";
import {fieldDisplayStatus, hasReading, routeDisplayText} from "./review-display.mjs";
import StepQuestion from "./step-question";
import Icon, {Status} from "./icons";
import {get, post, put, STEP_VERB, STEP_HINT, fmt} from "../api.mjs";

const STEP_NAMES = ["Заготовка", "Предварительный маршрут", "Оборудование", "Припуски", "Инструмент", "Режимы резания",
  "Окончательный маршрут", "Норма времени"];
const READONLY = /:(tsht|tshtk|line)$/;

function AiConsent({action, onCancel, onRun}) {
  const box = useRef(null);
  useEffect(() => { if (!box.current.open) box.current.showModal(); }, []);
  const finish = action => { box.current.close(); action(); };
  return <dialog ref={box} className="card ai-consent" aria-labelledby="ai-consent-title"
    onCancel={e => { e.preventDefault(); finish(onCancel); }}>
    <h3 id="ai-consent-title">{action.label}</h3>
    <p>{action.effect}</p>
    <p className="reason">{action.sharing}</p>
    <div className="line ai-consent-actions">
      <button type="button" className="btn" autoFocus onClick={() => finish(onCancel)}>Отмена</button>
      <button type="button" className="btn primary" onClick={() => finish(onRun)}>{action.confirm}</button>
    </div>
  </dialog>;
}

function ocrDisplay(f) {
  const value = String(f.value);
  const unit = String(f.unit || "");
  const unitAlreadyThere = unit && (value.toLowerCase() === unit.toLowerCase() ||
    value.toLowerCase().endsWith(" " + unit.toLowerCase()));
  const evidence = String(f.evidence || "");
  const noise = evidence.match(/[™¢¤¦§«»ŸœŒŠš£€\uFFFD]/g)?.length || 0;
  const unreadable = (noise >= 3 && noise * 7 >= evidence.replace(/\s/g, "").length) || /[“”„][™¢¤£€Ÿ¨]|[™¢¤£€Ÿ¨][“”„¨]/u.test(evidence);
  return {value: unit && !unitAlreadyThere ? value + " " + unit : value,
    evidence: unreadable ? "Текстовая цитата не читается. Проверьте изображение листа." : evidence,
    confidence: unreadable ? "uncertain" : f.confidence};
}

function Source({s, onOpen}) {
  if (!s || !(s.file || s.section)) return null;
  const text = [s.file, s.page && "лист " + s.page, s.section].filter(Boolean).join(" · ");
  if (s.url) return <a className="src" href={s.url} target="_blank" rel="noreferrer" title={s.excerpt || text}>{text} ↗</a>;
  if (s.file && /\.pdf$/i.test(s.file)) {
    return <button type="button" className="src" title={s.excerpt || text} data-pdf-return={text} onClick={e => onOpen(s, e.currentTarget)}>
      <span>{text}</span> ↗</button>;
  }
  return <span className="src" title={s.excerpt || text}><span>{text}</span></span>;
}

function NumberInput({f, onSave, setDirty}) {
  const instruction = f.id.endsWith(":instruction");
  const display = value => instruction ? routeDisplayText(value) : value;
  const saved = display("n_actual" in f ? f.n_actual ?? "" : f.value ?? "");
  const [inputError, setInputError] = useState("");
  const onDirty = useCallback(dirty => setDirty(f.id, dirty), [setDirty, f.id]);
  const draft = useDraftInput(saved, onDirty);
  const v = draft.value;
  const mark = value => { setInputError(""); draft.edit(value); };
  const save = () => {
    const sent = draft.current();
    const positive = ["mass", "nitriding", "blank_d", "blank_l", "part_d", "part_l", "mass_density"].includes(f.id) || /:(d|l|i|s|v|n|t|pitch|depth)$/.test(f.id);
    const integer = /:i$/.test(f.id);
    const parsed = f.kind === "number" ? readNumberEntry(sent, {positive, integer}) : {ok: true, value: sent === "" ? null : sent};
    if (!parsed.ok) {
      setInputError(integer ? "Введите целое число больше нуля." :
        positive ? "Введите число больше нуля без букв и единиц." : "Введите неотрицательное число без букв и единиц.");
      return;
    }
    draft.submit(commit => onSave(f.id, parsed.value, result => {
      const field = result?.fields?.find(x => x.id === f.id);
      if (field) commit(display("n_actual" in field ? field.n_actual ?? "" : field.value ?? ""));
    }));
  };
  const isNum = f.kind === "number";
  if (f.context_only || instruction) {
    return <textarea className={"inp text" + (instruction ? " route-instruction" : "")} aria-label={f.label} rows={3}
      maxLength={f.context_only ? 2000 : undefined}
      value={v} placeholder={instruction ? "Опишите переход" : "Название источника и строка с нормами"}
      onChange={e => mark(e.target.value)} onBlur={save}/>;
  }
  if (f.options && f.kind === "text" && !f.options[0]?.key) {
    const select = <select className="inp text" value={v} aria-label={f.label}
      onChange={e => { mark(e.target.value); save(); }} onBlur={save}>
      {f.id === "blank_type" && v === "" && <option value="" disabled>Не задано</option>}
      {[...new Set([v, ...f.options])].filter(x => x !== "").map(o => <option key={o}>{o}</option>)}
    </select>;
    if (f.id !== "blank_type" || !f.geometry_stale_file) return select;
    return <div className="choice">
      {select}
      <button className="btn small" type="button" disabled={draft.saving}
        onClick={() => { mark(""); save(); }}>Очистить для пересчёта</button>
    </div>;
  }
  return <><input className={"inp " + (isNum ? "num" : "text") + (v === "" ? " empty" : "")} aria-label={"n_actual" in f ? [f.label.slice(0, 3), f.thread_transition?.label, "Фактические обороты n"].filter(Boolean).join(" ") : f.label}
    inputMode={isNum ? "decimal" : undefined} value={v}
    placeholder={"n_actual" in f ? "Введите обороты" : isNum ? "—" : "Не задано"}
    aria-describedby={f.unit ? "unit-" + f.id : undefined}
    aria-invalid={inputError ? true : undefined} onChange={e => mark(e.target.value)}
    onBlur={save} onKeyDown={e => { if (e.key === "Enter") e.currentTarget.blur(); if (e.key === "Escape") mark(draft.committed()); }}/>
    {inputError && <span className="reason" role="alert">{inputError}</span>}</>;
}

function Choice({f, onSave, onAccept, onOpen}) {
  const [open, setOpen] = useState(false);
  const opts = f.options || [];
  const cur = opts.find(o => o.key === f.value);
  const p = f.proposal;
  const pOpt = p && opts.find(o => o.key === p.key);
  const who = p?.by === "agent" ? "ИИ" : "программа";
  const same = p && p.key === f.value;
  const other = p && pOpt && !same && f.status !== "confirmed";
  return <div className="choice">
    {cur ? <div className="cur">{cur.label}
      <small>{f.kind === "machine"
        ? [cur.section, cur.cnc ? "ЧПУ " + cur.cnc : "универсальный", "в наличии " + cur.quantity + " шт."].filter(Boolean).join(" · ")
        : (f.thread_transition || f.thread_legacy ? "в срезе склада " : "на складе ") + fmt(cur.quantity) + " " + (cur.unit || "шт")}</small></div>
      : f.value ? <div className="cur">{f.legacy_label || f.value}</div> : <div className="reason">Не выбрано</div>}
    {!f.thread_legacy && same && p.why && !/^на складе\s[\d.,\s]+\S*$/i.test(p.why.trim()) && <p className="why-note"><b>{p.by === "agent" ? "Почему ИИ предложил этот вариант" : "Почему выбрала программа"}:</b> {p.why}</p>}
    {!f.thread_legacy && other && <div className={"prop" + (p.by === "agent" ? " agent" : "")}>
      <div className="who">{p.by === "agent" ? "ИИ предлагает другой вариант" : "Программа предлагает другой вариант"}</div>
      <div className="pick">{pOpt.label}</div>
      {p.why && <div className="why">{p.why}</div>}
      <button className="btn small" type="button" data-review-control onClick={() => onAccept(f.id)}>Взять этот вариант</button>
    </div>}
    {!f.thread_legacy && opts.length > 1 && !open && <button className="linkbtn" type="button" data-review-control onClick={() => setOpen(true)}>
      Выбрать другой из {opts.length}</button>}
    {!f.thread_legacy && (open || !cur) && opts.length > 0 && <select className="inp text" aria-label={"Выбор: " + f.label}
      value={f.value || ""} onChange={e => { onSave(f.id, e.target.value); setOpen(false); }}>
      {!cur && <option value="">— выберите —</option>}
      {opts.map(o => <option key={o.key} value={o.key}>{o.label}{o.compatibility === "conditional" ? " · требуется сверка ограничений" : ""}{f.kind === "machine" && !o.envelope_known ? " (габарит не указан)" : ""}</option>)}
    </select>}
    {f.thread_transition && <details><summary>Ограничения кандидатов и складской срез</summary>
      <p>Совпадение известных признаков не подтверждает применимость или фактическое наличие. Выбор выполняет технолог.</p>
      {opts.map(o => <div key={o.key}><b>{o.label}</b><ul>{(o.constraints || []).map((s, i) => <li key={i}>{s}</li>)}</ul>
        <Source s={o.source} onOpen={onOpen}/></div>)}
    </details>}
    {cur?.constraints && <ul>{cur.constraints.map((s, i) => <li key={i}>{s}</li>)}</ul>}
    {cur?.source && <Source s={cur.source} onOpen={onOpen}/>}
  </div>;
}

function FieldRow({f, act, onOpen, setDirty, flash, stepState}) {
  const badge = fieldDisplayStatus(f, stepState);
  const ref = useRef(null);
  useEffect(() => { if (flash && ref.current) focusReviewField(ref.current); }, [flash]);
  const ro = f.editable === false || READONLY.test(f.id);
  const empty = !hasReading(f);
  const canConfirm = !f.context_only && !empty && ["auto", "edited", "agent"].includes(f.status) && f.editable !== false && !f.provisional;
  const label = f.thread_transition || f.thread_legacy ? f.label.replace(/^\d{3}\s/, "") : f.kind === "machine" ? "Станок" : f.kind === "tool" ? "Инструмент" : /:line$/.test(f.id) ? "Операция в маршруте"
    : "n_actual" in f ? "Фактические обороты n" : f.op ? f.label.replace(/^\d{3}\s/, "") : f.label;
  return <div className={"frow" + (flash ? " flash" : "")} id={"f-" + f.id} ref={ref} tabIndex={-1}
    data-field-status={badge.tone}>
    <div className="flabel">{label}{f.formula && <span className="formula">{f.formula}</span>}</div>
    <div className="fval">
      {f.kind === "machine" || f.kind === "tool"
        ? <Choice f={f} onSave={act.save} onAccept={act.accept} onOpen={onOpen}/>
        : ro ? <span className={"ro" + (/:tsht$/.test(f.id) && !empty ? " big" : "") + (empty ? " muted" : "")}>
            {empty ? "пусто" : /:line$/.test(f.id) ? routeDisplayText(fmt(f.value)) : fmt(f.value)}</span>
        : <NumberInput f={f} onSave={act.save} setDirty={setDirty}/>}
      {f.unit && <span className="unit" id={"unit-" + f.id}>{f.unit}</span>}
    </div>
    <div className="fmeta">
      {f.thread_legacy && f.value && <button className="btn small ghost" type="button"
        onClick={() => act.skip(f.id)}>Снять общий выбор, сохранив историю</button>}
      {f.thread_history && <div className="reason">Сохранено в истории: {f.thread_history.label}. Переходы сверяются отдельно.</div>}
      {f.thread_note && <div className="reason">{f.thread_note}</div>}
      {f.thread_source && <Source s={f.thread_source} onOpen={onOpen}/>}
      {f.context_only ? <div className="reason">Укажите название источника и вставьте точную строку для этой операции, например «Тв: 0,4 мин». Программа берёт однозначные значения прямо из этой выдержки. При замене источника связанные оценки будут сняты.</div> : <>
      {"n_calc" in f && f.n_calc != null && <div className="reason">Расчётное значение: {fmt(f.n_calc)} {f.unit} (не фактическая настройка станка).</div>}
      {f.id.endsWith(":tv") && <div className="reason">На одну деталь: установка, снятие, вспомогательные замеры и другие действия вне основной обработки. Не Тпз на партию.</div>}
      <div className="line stage-field-evidence">
        <span className={"st " + badge.tone}><i aria-hidden="true"/><span>{badge.text}</span></span>
        {f.was != null && f.was !== f.value && <span className="was">Было {fmt(f.was)}</span>}
        {f.kind !== "machine" && f.kind !== "tool" && (f.source?.file || f.source?.section) &&
          <span className="stage-field-source"><span>Источник</span><Source s={f.source} onOpen={onOpen}/></span>}
      </div>
      {f.geometry_note && <div className="reason">{f.geometry_note}</div>}
      {f.drawing_ocr && <div className="reason">
        <b>{f.drawing_ocr.basis === "part_envelope" ? "Габарит готовой детали:" : "На чертеже:"}</b> {f.drawing_ocr.evidence}
        {f.drawing_ocr.basis === "part_envelope" && f.status !== "confirmed" &&
          <div>Это размер готовой детали. Проверьте его по изображению; в размер заготовки он напрямую не переносится.</div>}
      </div>}
      {f.ai_draft && <div className="reason"><b>{f.ai_draft.source_kind === "norm_excerpt" ? "Цитата из источника:" : "Обоснование ИИ:"}</b> {f.ai_draft.basis}</div>}
      {f.provisional && !empty && !f.recheck && <div className="reason">{"n_actual" in f
        ? "Для сверки введите фактические обороты в поле выше."
        : f.id.endsWith(":to") && f.time_basis === "calculated_rpm"
        ? "Черновик: на этапе 6 нужны фактические обороты."
        : "Черновик: сначала проверьте исходные данные."}</div>}
      {f.plant_issue && <div className="reason neg">{f.plant_issue}</div>}
      {f.recheck && <div className="reason neg">{f.recheck}</div>}
      {empty && f.reason && <div className={f.status === "skipped" ? "was" : "reason"}>{f.reason}</div>}
      {(canConfirm || (empty && f.required && f.status !== "skipped")) && <div className="line">
        {canConfirm && <button className="btn small ok" type="button" onClick={() => act.confirm([f.id])}>
          <Icon name="check"/>Подтвердить</button>}
        {empty && f.required && f.status !== "skipped" && <button className="btn small ghost" type="button"
          onClick={() => act.skip(f.id)}>Оставить без данных</button>}
      </div>}
    </>}
    </div>
  </div>;
}

const renumber = l => l.map((o, i) => ({...o, number: String((i + 1) * 5).padStart(3, "0")}));

function OpsEditor({ops, kinds = [], onSave, setDirty}) {
  const [list, setList] = useState(ops);
  const [busy, setBusy] = useState(false);
  const [drag, setDrag] = useState(null);   // {from, to, dy}
  const [menu, setMenu] = useState(null);   // индекс строки с открытым меню переноса
  const listRef = useRef(null);
  useEffect(() => setList(ops), [JSON.stringify(ops)]);
  const dirty = JSON.stringify(list) !== JSON.stringify(ops);
  const {needsKind, resetsData} = routeKindChanges(ops, list, kinds);
  const previouslyTyped = new Set(ops.filter(o => o.kind).map(o => o.id));
  const blocked = needsKind.length > 0;
  useEffect(() => { setDirty("ops", dirty); return () => setDirty("ops", false); }, [dirty, setDirty]);
  const upd = (i, k, v) => !busy && setList(l => l.map((o, j) => j === i ? {...o, [k]: v} : o));
  const move = (from, to) => !busy && setList(l => {
    if (from === to || to < 0 || to >= l.length) return l;
    const n = [...l]; const [x] = n.splice(from, 1); n.splice(to, 0, x); return renumber(n);
  });
  const start = (e, i) => {
    if (e.button !== 0 || busy) return;
    e.preventDefault();
    try { e.currentTarget.setPointerCapture(e.pointerId); } catch {}
    const rows = [...listRef.current.children].map(r => r.getBoundingClientRect());
    setDrag({from: i, to: i, dy: 0, y0: e.clientY, rows});
  };
  const moving = e => {
    if (!drag) return;
    const dy = e.clientY - drag.y0;
    const y = drag.rows[drag.from].top + drag.rows[drag.from].height / 2 + dy;
    let to = drag.rows.findIndex(r => y < r.top + r.height / 2);
    if (to === -1) to = drag.rows.length - 1;
    else if (to > drag.from) to -= 1;
    setDrag(d => ({...d, dy, to}));
  };
  const drop = () => {
    if (drag && Math.abs(drag.dy) < 4) setMenu(m => m === drag.from ? null : drag.from);   // щелчок без протягивания
    else if (drag) move(drag.from, drag.to);
    setDrag(null);
  };
  const place = (i, to) => { move(i, to); setMenu(null); };
  useEffect(() => {
    if (menu == null) return;
    const close = e => { if (!e.target.closest(".move-menu, .grip")) setMenu(null); };
    document.addEventListener("pointerdown", close);
    return () => document.removeEventListener("pointerdown", close);
  }, [menu]);
  const shift = i => {
    if (!drag || i === drag.from) return 0;
    const h = drag.rows[drag.from].height + 4;
    if (drag.from < i && i <= drag.to) return -h;
    if (drag.to <= i && i < drag.from) return h;
    return 0;
  };
  return <section className="group">
    <header><h3>Операции маршрута</h3><span className="count">{list.length} операций · тяните строку за ручку слева или щёлкните по ней; номера пересчитаются</span></header>
    <ol className={"ops-edit" + (drag ? " sorting" : "")} ref={listRef}>
      {list.map((o, i) => <li key={o.id} className={"orow" + (drag?.from === i ? " dragging" : "")}
        style={drag ? {transform: `translateY(${drag.from === i ? drag.dy : shift(i)}px)`} : undefined}>
        <span className="grip" role="button" tabIndex={0} aria-label={`Переместить операцию ${o.number} ${o.title}. Стрелки вверх и вниз`}
          title="Потяните, чтобы переставить"
          onPointerDown={e => start(e, i)} onPointerMove={moving} onPointerUp={drop} onPointerCancel={() => setDrag(null)}
          aria-haspopup="menu" aria-expanded={menu === i}
          onKeyDown={e => { if (e.key === "ArrowUp" || e.key === "ArrowDown") { e.preventDefault(); move(i, i + (e.key === "ArrowUp" ? -1 : 1)); }
            else if (e.key === "Enter" || e.key === " ") { e.preventDefault(); setMenu(m => m === i ? null : i); }
            else if (e.key === "Escape") setMenu(null); }}>
          <Icon name="grip"/></span>
        {menu === i && <div className="move-menu" role="menu" aria-label={"Перенести операцию " + o.number}>
          <button role="menuitem" type="button" disabled={i === 0} onClick={() => place(i, 0)}>В начало</button>
          <button role="menuitem" type="button" disabled={i === 0} onClick={() => place(i, i - 1)}>Выше на одну</button>
          <button role="menuitem" type="button" disabled={i === list.length - 1} onClick={() => place(i, i + 1)}>Ниже на одну</button>
          <button role="menuitem" type="button" disabled={i === list.length - 1} onClick={() => place(i, list.length - 1)}>В конец</button>
        </div>}
        <input className="inp num" aria-label="Номер операции" disabled={busy} value={o.number} onChange={e => upd(i, "number", e.target.value)}/>
        <div className="op-content">
          <input className="inp text" aria-label="Наименование операции" disabled={busy} value={o.title} onChange={e => upd(i, "title", e.target.value)}/>
          {kinds.length > 0 && <label className="op-kind">
            <span>Вид</span>
            <select className="inp" aria-label={"Вид операции " + o.number} disabled={busy} value={o.kind || ""}
              aria-invalid={needsKind.includes(o.id) || undefined}
              onChange={e => upd(i, "kind", e.target.value)}>
              {!previouslyTyped.has(o.id) && <option value="">Не выбран</option>}
              {kinds.map(({key, label}) => <option key={key} value={key}>{label}</option>)}
            </select>
          </label>}
        </div>
        <button className="btn small danger" type="button" title="Удалить" aria-label={"Удалить операцию " + o.number} disabled={busy} onClick={() => setList(l => renumber(l.filter((_, j) => j !== i)))}><Icon name="trash"/></button>
      </li>)}
    </ol>
    <div className="ops-foot">
      {!kinds.length && <span className="reason">Список видов операций не загружен.</span>}
      <button className="btn" type="button" disabled={busy || !kinds.length}
        onClick={() => setList(l => renumber([...l, {id: "op" + Date.now().toString(36), number: "", title: "Новая операция", origin: "user", kind: ""}]))}>
        <Icon name="plus"/>Добавить операцию</button>
      <button className="btn primary" type="button" disabled={!dirty || busy || blocked}
        aria-describedby={blocked ? "ops-needs-kind" : resetsData.length ? "ops-resets-data" : undefined}
        onClick={async () => { setBusy(true); try { await onSave(list); } finally { setBusy(false); } }}>
        {resetsData.length ? "Сохранить и сбросить данные" : "Сохранить маршрут"}</button>
      {blocked && <span className="reason" id="ops-needs-kind">Выберите допустимый вид для отмеченных операций.</span>}
      {resetsData.length > 0 && <span className="reason" id="ops-resets-data">
        Смена вида сбросит данные этапов 3–8 только у операций {list.filter(o => resetsData.includes(o.id)).map(o => o.number).join(", ")}.</span>}
      {dirty && <span className="reason">Маршрут изменён и ещё не сохранён</span>}
    </div>
  </section>;
}

function AgentResult({res, fields, onClose, onField, stage}) {
  const differ = fields.filter(f => f.proposal?.by === "agent" && f.proposal.key && f.proposal.key !== f.value
    && f.status !== "confirmed").length;
  return <section className="agent" aria-live="polite" aria-label={res.from_sources ? "Результат по источникам" : "Ответ ИИ"}>
    <h3><Icon name="agent"/>{res.from_sources ? "Результат по источникам" : "ИИ-помощник"}
      <button className="btn small ghost" style={{marginLeft: "auto"}} type="button" onClick={onClose}>Закрыть</button></h3>
    {res.error ? <p className="err">{res.error}</p> : <>
      <p>{res.draft
        ? res.applied.length
          ? `Оценок добавлено: ${res.applied.length}. Сверьте каждое значение и его обоснование.`
          : res.remaining?.length ? "Ничего не заполнено: для полей ниже нужен источник."
          : "Значения не добавлены. Проверьте замечания."
        : res.review ? "Проверка завершена. Если замечание связано с полем, нажмите на него, чтобы перейти к этому полю."
        : res.applied.length
        ? differ
          ? `Предложений: ${res.applied.length}, из них с выбором программы расходятся ${differ}. Они отмечены у операций ниже: нажмите «Взять этот вариант» или оставьте свой.`
          : `Предложений: ${res.applied.length}. ИИ согласен с выбором программы, его доводы показаны у операций ниже.`
        : "ИИ не предложил изменений."}</p>
      {!res.review && res.applied.length > 0 && <ul className="remarks result-targets">{[...new Set(res.applied)].map(id => {
        const f = reviewTarget(id, fields, stage);
        return f && <li key={id}><button type="button" className="remark-link" onClick={() => onField(f.id)}>
          {f.label}<span className="remark-go">Перейти к полю ↗</span>
        </button></li>;
      })}</ul>}
      {res.remaining?.length > 0 && <ul className="remarks result-targets">{res.remaining.map(r => {
        const f = reviewTarget(r.field, fields, stage);
        return f && <li key={f.id}><button className="remark-link" type="button" onClick={() => onField(r.source_field)}>
          <b>{f.label}: </b>{r.why}<span className="remark-go">К источнику ↗</span>
        </button></li>;
      })}</ul>}
      {res.rejected.length > 0 && <div className="reason neg">Отклонено программой: {res.rejected.length}.
        {" "}{[...new Set(res.rejected.map(x => x.why))].join(" ")}</div>}
    </>}
    {!res.error && !res.review && <p className="was">{res.draft ? (res.from_sources ? "Проверьте применимость выдержки перед подтверждением." : "Оценка ИИ не заменяет заводскую норму.") :
      "Станки и инструмент выбираются только из кандидатов программы."}</p>}
  </section>;
}

function Remarks({list, fields, stage, onField}) {
  if (!list?.length) return null;
  return <section className="group">
    <header><h3>Замечания ИИ</h3><span className="count">{list.length}</span></header>
    <ul className="remarks">{list.map((r, i) => {
      const field = reviewTarget(r.field, fields, stage);
      return <li key={i}>{field
        ? <button className="remark-link" type="button" onClick={() => onField(field.id)}>
            <b>{field.label}: </b>{r.text}
            <span className="remark-go">Перейти к полю ↗</span>
          </button>
        : r.text}</li>;
    })}</ul>
  </section>;
}

const STEP_ICON = n => "s" + n;
const SHORT = ["Заготовка", "Маршрут", "Оборудование", "Припуски", "Инструмент", "Режимы", "Окончательный маршрут", "Норма времени"];

/** Восемь этапов ТЗ по детали: где вы сейчас, что сверено, где вопросы. */
export function Stepper({steps, n, onGo, label = "Этапы детали"}) {
  const done = steps.filter(x => x.state === "confirmed").length;
  return <ol className="stepper" aria-label={`${label}: сверено ${done} из 8`}>
    {steps.map(x => <li key={x.n} className={x.state + (x.n === n ? " cur" : "")}>
      <button type="button" onClick={() => onGo(x.n)} aria-current={x.n === n ? "step" : undefined}
        title={`${x.n}. ${x.title}: ${x.label}`}>
        <span className="sico"><Icon name={x.state === "confirmed" && x.n !== n ? "check" : STEP_ICON(x.n)}/></span>
        <span className="slbl"><span className="sn">Этап {x.n}</span>{SHORT[x.n - 1]}</span>
        <span className="sstate">{x.sub ? x.sub : x.state === "questions" ? `вопросов: ${x.questions}` : x.state === "recheck" ? "сверить заново"
          : x.state === "confirmed" ? "сверен" : x.state === "computed" ? "ждёт сверки" : "не посчитан"}</span>
      </button>
    </li>)}
  </ol>;
}

function stageStatusText(step) {
  if (step.state === "questions") return "Вопросы: " + step.questions;
  if (step.state === "recheck") return "Сверить заново";
  if (step.state === "confirmed") return "Сверен";
  if (step.state === "computed") return "Ждёт сверки";
  return "Не посчитан";
}

function StagePicker({steps, n, onGo, disabled}) {
  const panel = useRef(null);
  const trigger = useRef(null);
  useEffect(() => {
    const dismiss = e => {
      if (panel.current?.open && !panel.current.contains(e.target)) panel.current.open = false;
    };
    document.addEventListener("pointerdown", dismiss);
    return () => document.removeEventListener("pointerdown", dismiss);
  }, []);
  useEffect(() => {
    if (disabled && panel.current) panel.current.open = false;
  }, [disabled]);
  return <details className="stage-picker" ref={panel} onBlur={e => {
    if (e.relatedTarget && !e.currentTarget.contains(e.relatedTarget)) e.currentTarget.open = false;
  }} onKeyDown={e => {
    if (e.key !== "Escape" || !e.currentTarget.open) return;
    e.preventDefault();
    e.stopPropagation();
    e.currentTarget.open = false;
    trigger.current?.focus();
  }}>
    <summary ref={trigger} title="Все этапы детали" aria-disabled={disabled || undefined}
      onClick={e => { if (disabled) e.preventDefault(); }}
      onKeyDown={e => {
        if (e.key !== "Enter" && e.key !== " ") return;
        e.preventDefault();
        if (!disabled && !e.repeat && panel.current) panel.current.open = !panel.current.open;
      }}>
      <span className="stage-number">{n}/8</span><strong>{STEP_NAMES[n - 1]}</strong><Icon name="down"/>
    </summary>
    <ol className="stage-menu" aria-label="Все этапы детали">
      {steps.map(step => <li key={step.n}>
        <button type="button" className="stage-choice" data-stage={step.n} aria-current={step.n === n ? "step" : undefined}
          disabled={disabled} onClick={() => {
            panel.current.open = false;
            trigger.current?.focus({preventScroll: true});
            onGo(step.n);
          }}>
          <span className="stage-number">{step.n}</span><span>{STEP_NAMES[step.n - 1] ?? step.title}</span>
          <span className={"stage-status " + step.state}>{stageStatusText(step)}</span>
        </button>
      </li>)}
    </ol>
  </details>;
}

function StageContext({root, children}) {
  const panel = useRef(null);
  const summary = useRef(null);
  useEffect(() => {
    const host = root.current;
    const details = panel.current;
    if (!host || !details) return;
    let wide;
    const sync = () => {
      const next = host.clientWidth >= 1060;
      if (next === wide) return;
      wide = next;
      if (!wide && details.contains(document.activeElement) && document.activeElement !== summary.current) {
        summary.current?.focus({preventScroll: true});
      }
      details.open = wide;
    };
    sync();
    const observer = new ResizeObserver(sync);
    observer.observe(host);
    return () => observer.disconnect();
  }, [root]);
  return <details className="card stage-context" ref={panel}>
    <summary ref={summary}><Icon name="pdf"/><strong>Деталь и чертёж</strong><Icon name="down"/></summary>
    <div className="stage-context-body">{children}</div>
  </details>;
}

function StageActions({n, onGo, disabled}) {
  return <div className="wh-nav">
    <button className="btn" type="button" data-prev-stage disabled={n === 1 || disabled} onClick={() => onGo(n - 1)}><Icon name="back"/>Назад</button>
    <button className="btn next" type="button" data-next-stage disabled={disabled} onClick={() => onGo(n < 8 ? n + 1 : "release")}>
      {n < 8 ? "Далее" : "К сводной"}<Icon name="arrow"/>
    </button>
  </div>;
}

export default function StepView({pid, part, n, focus, parts, onPart, onGo, captureAdvance, calculationVersion, batchRunning, onOpenSource, onEquipment, onCatalogFiles, refreshOverview, setDirty, hasDirty, trackSave, toast}) {
  const base = `/api/ws/projects/${pid}/parts/${part}`;
  const [view, setView] = useState(null);
  const [busy, setBusy] = useState("");
  const [agent, setAgent] = useState(false);
  const [consent, setConsent] = useState(null);
  const reviewRoot = useRef(null);
  const [visionConsent, setVisionConsent] = useState(false);
  const visionTrigger = useRef(null);
  const [err, setErr] = useState("");
  const [loading, setLoading] = useState(false);
  const pendingLoad = useRef(null);
  const blockerTitle = useRef(null);
  const draftStage = [4, 6, 7, 8].includes(n);
  const stageAction = aiAction(n);
  const partAction = aiAction("part");
  const load = (afterCurrent = false) => {
    if (pendingLoad.current) {
      // A retry shares its in-flight request. Invalidation from a completed
      // calculation may need one more read after that older response.
      return afterCurrent ? pendingLoad.current.then(() => load()) : pendingLoad.current;
    }
    setLoading(true);
    pendingLoad.current = (async () => {
      try {
        let v = await get(`${base}/steps/${n}`);
        if ((n === 3 && v.equipment_stale && v.equipment_count > 0) || (n === 5 && v.stock_stale && v.step.computed_at)) {
          v = await post(`${base}/steps/${n}/compute`);
          refreshOverview();
        }
        setView(v); setErr("");
      } catch (e) { setErr(e.message); }
      finally { pendingLoad.current = null; setLoading(false); }
    })();
    return pendingLoad.current;
  };
  useEffect(() => { setAgent(false); setConsent(null); setVisionConsent(false); load(); }, [pid, part, n]);
  const lastCalculation = useRef(calculationVersion);
  useEffect(() => {
    if (lastCalculation.current === calculationVersion) return;
    lastCalculation.current = calculationVersion;
    void load(true);
  }, [calculationVersion]);

  const run = async (label, fn) => {
    setBusy(label);
    try { const v = await fn(); if (v) setView(v.view || v); refreshOverview(); return v?.view || v; }
    catch (e) { toast(e.message, true); return null; }
    finally { setBusy(""); }
  };
  const act = {
    save: (field, value, committed) => trackSave(async () => {
      const result = await run("save", () => post(`${base}/steps/${n}/value`, {field, value}));
      if (result) committed?.(result);
    }),
    confirm: fields => trackSave(() => {
      if (hasDirty()) {
        toast("Сначала исправьте или отмените несохранённый ввод.", true);
        return null;
      }
      return run("confirm", () => post(`${base}/steps/${n}/confirm`, {fields}));
    }),
    skip: field => trackSave(() => run("skip", () => post(`${base}/steps/${n}/skip`, {field, reason: ""}))),
    accept: field => trackSave(() => run("accept", () => post(`${base}/steps/${n}/accept`, {field}))),
  };
  const confirmAndAdvance = async () => {
    const advance = captureAdvance();
    const result = await act.confirm(null);
    const destination = confirmationDestination(n, result);
    if (destination !== null && !hasDirty()) advance(destination);
  };
  if (err) return <div className="work-section"><section className="card work-panel">
    <h2>Не удалось открыть этап</h2><p role="alert">{err}</p>
    <button className="btn work-secondary-button" type="button" disabled={loading} onClick={() => void load()}>
      {loading ? "Загружаю этап…" : "Повторить"}
    </button>
  </section></div>;
  if (!view) return <div className="work-section"><p className="work-secondary" role="status">Загружаю этап…</p></div>;
  const stale = view.step.n !== n;

  const s = view.step;
  const compute = () => trackSave(() => run("compute", () => post(`${base}/steps/${n}/compute`)));
  const requestStageAi = () => {
    if (n === 8 && !view.fields.some(f => f.context_only && f.value)) {
      const first = view.fields.find(f => f.context_only);
      toast("Добавьте выдержку из техкарты, норматива или замера в строку «Источник нормы времени».");
      if (first) goToField(first.id);
      return;
    }
    if (n === 8) void askAgent();
    else setConsent("stage");
  };
  const askAgent = async () => {
    setBusy("agent"); setAgent(null);
    try {
      const r = draftStage
        ? await post(`${base}/steps/${n}/ai-draft`, {allow_external: n !== 8})
        : await post(`${base}/steps/${n}/agent-ask`);
      setView(r.view); refreshOverview();
      setAgent({model: r.model, draft: draftStage, review: !draftStage && n !== 3 && n !== 5, ...r.result});
    } catch (e) { setAgent({error: e.message}); }
    finally { setBusy(""); }
  };
  const readDrawing = async () => {
    setVisionConsent(false);
    setBusy("vision"); setAgent(null);
    try {
      const r = await post(`${base}/drawing-vision`, {allow_external: true});
      await load(true);
      const sizes = Object.values(r.drawing_vision?.blank_dimensions || {});
      toast(sizes.some(v => v.basis === "part_envelope")
        ? "Габариты готовой детали показаны отдельно. Для заготовки укажите суммарный запас или готовые размеры."
        : sizes.length ? "Найдены размеры заготовки. Сверьте их на этапе «Заготовка»."
        : "Распознавание готово. Сверьте реквизиты в карточке чертежа и в полях заготовки.");
    } catch (e) { toast(e.message, true); }
    finally { setBusy(""); }
  };
  const preparePart = async () => {
    let filled = 0, rejected = 0, missing = 0;
    setAgent(null);
    setBusy("draft-part");
    try {
      await post(`${base}/run`);
      for (const step of [4, 6, 7, 8]) {
        const r = await post(`${base}/steps/${step}/ai-draft`, {allow_external: step !== 8});
        filled += (r.result?.applied || []).length;
        rejected += (r.result?.rejected || []).length;
        missing += (r.result?.remaining || []).length;
      }
      toast(`Предложения готовы: заполнено полей — ${filled}. Нужен источник времени: ${missing}. Не применено оценок: ${rejected}.`);
    } catch (e) {
      toast(`Черновик не завершён. Уже сохранено полей: ${filled}. ${e.message}`, true);
    } finally {
      await load(true);
      refreshOverview();
      setBusy("");
    }
  };
  const blocked = stale ? [] : n === 6 ? view.fields
    .filter(f => "n_actual" in f && f.n_actual == null)
    .map(f => ({op: f.op, step: 6, field: f.id, text: (f.thread_transition ? f.thread_transition.label + " · " : "") + "Укажите фактические обороты"}))
    : n === 7 ? view.fields.flatMap(f => (f.blocker_targets || []).map(x => ({...x, op: f.op}))) : [];
  const noOps = n >= 2 && !view.operations.length;
  const hasBlockers = blocked.length > 0 || s.state === "questions" ||
    view.fields.some(f => f.provisional || (f.required && f.value == null));
  let primary = null;
  if (s.state === "new") primary = {label: STEP_VERB[n], do: compute, icon: "play"};
  else if (s.state === "recheck" && n < 7) primary = {label: "Пересчитать этап", do: compute, icon: "refresh"};
  else if (s.state !== "confirmed" && !noOps) primary = {label: hasBlockers ? "Сверить готовые поля" : "Подтвердить этап", do: confirmAndAdvance, icon: "check"};

  const what = noOps && s.state !== "new"
    ? n === 2 ? "Программа не предложила операции. Сверьте чертёж, добавьте операции вручную и сохраните маршрут."
      : "Нет операций для сверки. Добавьте операции на этапе 2."
    : s.state === "new" ? STEP_HINT[n]
    : s.state === "questions" ? `Заполните пустые обязательные поля (${s.questions}) или оставьте без данных. Обязательные поля без данных не дают закрыть этап.`
    : s.state === "computed" ? "Проверьте значения в центре. Кнопка подтвердит только поля без блокировок."
    : s.state === "recheck" ? (s.why || "Данные изменились после сверки.") + " Пересчитайте этап и подтвердите заново."
    : n < 8 ? "Этап сверен. Переходите к следующему кнопкой «Далее»." : "Этап сверен. Статус всей детали и Тшт/Тпз смотри в сводной.";

  const groups = [];
  const byOp = new Map();
  for (const f of view.fields) {
    const key = f.op || "_";
    if (!byOp.has(key)) { byOp.set(key, []); groups.push(key); }
    byOp.get(key).push(f);
  }
  const opInfo = Object.fromEntries(view.operations.map(o => [o.id, o]));
  const facts = view.part.facts || {};
  const steps = view.part_steps || [];
  const empty = view.fields.filter(f => !hasReading(f) && f.required && (f.kind === "number" || f.status !== "skipped")).length;
  const pending = view.fields.filter(f => !f.context_only && ["auto", "edited", "agent"].includes(f.status) && f.value != null && f.value !== "").length;

  const goToField = id => {
    if (stale || !reviewTarget(id, view.fields, n)) return;
    const row = reviewRoot.current?.querySelector("#" + CSS.escape("f-" + id));
    focusReviewField(row);
  };

  return <div ref={reviewRoot} inert={(batchRunning || undefined)} aria-busy={batchRunning}
    className={"wiz" + (stale ? " stale" : "")}>
    {consent && !stale && <AiConsent action={consent === "part" ? partAction : stageAction}
      onCancel={() => setConsent(null)} onRun={() => {
        setConsent(null);
        void (consent === "part" ? preparePart() : askAgent());
      }}/>}
    <section className="card wiz-head">
      <div className="wh-context">
        <h2 className="wh-part" title={view.part.title}>{view.part.title}</h2>
        <StagePicker steps={steps} n={n} onGo={onGo} disabled={busy === "draft-part"}/>
        <span className={"stage-status " + s.state}>{stageStatusText(s)}</span>
      </div>
      <StageActions n={n} onGo={onGo} disabled={busy === "draft-part"}/>
    </section>

    <div className="wiz-body">
      <aside className="wiz-left" aria-label="Контекст детали">
        <StageContext root={reviewRoot}>
          <dl className="stage-facts">
            <dt>Материал</dt><dd>{view.material_preview?.stale ? <span className="miss">Требует сверки</span>
              : view.material_preview?.value ? <>{view.material_preview.value}{view.material_preview.draft && " · нужна сверка"}</>
              : facts.material || <span className="miss">не прочитан с чертежа</span>}</dd>
            <dt>Масса</dt><dd>{view.mass_preview?.stale ? <span className="miss">Требует сверки</span> :
              (view.mass_preview ? view.mass_preview.value : facts.mass_kg) != null ? <>
                {fmt(view.mass_preview ? view.mass_preview.value : facts.mass_kg)} кг{view.mass_preview?.estimate && " · оценка"}
              </> : <span className="miss">нет</span>}</dd>
            {facts.hardness && <><dt>Твёрдость</dt><dd>{facts.hardness}</dd></>}
            {facts.nitriding && <><dt>Термообработка</dt><dd>Азотирование{facts.nitriding_depth ? `, ${facts.nitriding_depth}` : ""}</dd></>}
            {facts.threads?.length > 0 && <><dt>Резьбы</dt><dd>{facts.threads.length}</dd></>}
          </dl>
          <div className="stage-context-actions">
            <button className="btn wide" type="button" data-pdf-return="stage-drawing" onClick={e => onOpenSource({file: view.part.file, page: 1, file_id: part}, e.currentTarget)}>
              <Icon name="pdf"/>Открыть чертёж</button>
            {(n === 1 || n === 2) && <button className="btn wide" type="button" disabled={!!busy} ref={visionTrigger}
              aria-expanded={visionConsent} aria-controls={visionConsent ? "stage-vision-consent" : undefined} onClick={() => setVisionConsent(v => !v)}>
              <Icon name="agent"/>{busy === "vision" ? "Читаю чертёж…" : "Распознать чертёж ИИ"}
            </button>}
          </div>
          {visionConsent && <div className="stage-vision-consent" id="stage-vision-consent" role="group" aria-label="Передача чертежа в ИИ">
            <p className="reason">Страницы и текст PDF будут переданы во внешний ИИ-сервис. Продолжайте только если передача этого чертежа разрешена.</p>
            <button type="button" className="btn wide" onClick={readDrawing}>Передать PDF и распознать</button>
            <button type="button" className="btn wide" onClick={() => { setVisionConsent(false); visionTrigger.current?.focus(); }}>Отмена</button>
          </div>}
          {n === 1 && <button className="btn wide" type="button" disabled={!!busy || stale} onClick={() => setConsent("part")}>
            <Icon name="agent"/>{busy === "draft-part" ? "Предлагаю данные…" : partAction.label}
          </button>}
          {parts.length > 1 && <section className="stage-related">
            <h3>Другие детали</h3>
            <div className="plist2">{parts.filter(p => p.id !== part).map(p => <button type="button" key={p.id} onClick={() => onPart(p)}>
              <span>{p.title}</span><span className="count">{p.done} из 8</span></button>)}</div>
          </section>}
        </StageContext>
      </aside>

      <div className="wiz-main" aria-label="Данные текущего этапа">
        {s.state !== "new" && <h3 className="stage-data-title">{n === 2 ? "Операции и признаки с чертежа" : "Данные этапа"}</h3>}
        {blocked.length > 0 && <button className="link stage-blocker-jump" type="button" onClick={() => {
          blockerTitle.current?.focus({preventScroll: true});
          blockerTitle.current?.scrollIntoView({block: "start"});
        }}>К замечаниям: {blocked.length}</button>}
        {view.drawing_vision && <section className="card info">
          <h3>Чертёж: распознано ИИ, нужна сверка</h3>
          <p>Листов обработано: {view.drawing_vision.pages_analyzed} из {view.drawing_vision.total_pages}. Не используйте непроверенные размеры для производства.</p>
          {(view.drawing_vision.warnings || []).map((w, i) => <p className="reason" key={i}>{w}</p>)}
          <dl>{(view.drawing_vision.fields || []).map((f, i) => {
            const row = ocrDisplay(f);
            return <div key={i}>
              <dt>{f.label}</dt>
              <dd>{row.value}<br/>
                <Source s={{file: view.part.file, page: f.page, file_id: part, excerpt: row.evidence}} onOpen={onOpenSource}/>
                {row.evidence && <span className="reason"> {row.evidence}</span>}
                {row.confidence && <span className="reason"> · {({clear: "читается", uncertain: "сомнительно"})[row.confidence] || row.confidence}</span>}
              </dd>
            </div>;
          })}</dl>
        </section>}
        {s.state === "new" ? <section className="card blank-state">
          <span className="big-ico"><Icon name={STEP_ICON(n)}/></span>
          <h3>{STEP_NAMES[n - 1]}: этап ещё не посчитан</h3>
          <p>{STEP_HINT[n]}</p>
          <button className="btn primary big" type="button" disabled={!!busy} onClick={compute}>
            {busy === "compute" ? <span className="spin" aria-hidden="true"/> : <Icon name="play"/>}{STEP_VERB[n]}</button>
        </section> : <>
          {n === 2 && <OpsEditor ops={view.operations} kinds={view.operation_kinds} setDirty={setDirty}
            onSave={list => trackSave(async () => {
              const result = await run("ops", () => put(`${base}/operations`, {operations: list}));
              if (result) setDirty("ops", false);
              return result;
            })}/>}
          {groups.map(key => {
            const op = opInfo[key];
            const list = byOp.get(key);
            if (n === 2 && key !== "_") return null;
            return <section className="group stage-field-group" key={key}>
              <header>{op ? <><span className="code">{op.number}</span><h3>{op.title}</h3></> : <h3>{n === 2 ? "Признаки с чертежа" : "Общие данные"}</h3>}</header>
              {list.map(f => <FieldRow key={f.id} f={f} act={act} onOpen={onOpenSource} setDirty={setDirty} flash={focus === f.id} stepState={s.state}/>)}
            </section>;
          })}
        </>}
      </div>

      <aside className="wiz-right">
        <section className={"card todo stage-review " + s.state} aria-labelledby="stage-review-title">
          <div className="todo-h"><h3 id="stage-review-title">Сверка и действия</h3></div>
          <Status s={s}/>
          {s.state === "recheck" && view.fields.some(f => f.status === "confirmed") &&
            <p className="reason">«Ранее сверено» относится к прошлой проверке, не к текущей готовности этапа.</p>}
          {n === 3 && <div className="stage-review-links">
            {view.equipment_count === 0 && <p className="reason">В проекте нет станков. Добавьте PDF каталога или внесите оборудование вручную.</p>}
            <button type="button" className="btn wide" onClick={onCatalogFiles}><Icon name="up"/>Открыть загрузку каталога</button>
            <button type="button" className="btn wide" onClick={onEquipment}><Icon name="machine"/>Открыть оборудование</button>
          </div>}
          <p>{what}</p>
          {noOps && n > 2 && s.state !== "new" && <button type="button" className="btn wide" onClick={() => onGo(2)}>К операциям маршрута</button>}
          {s.state !== "new" && s.state !== "confirmed" && <ul className="tally">
            {empty > 0 && <li className="q"><b>{empty}</b> пустых обязательных полей</li>}
            {pending > 0 && <li><b>{pending}</b> значений ждут сверки</li>}
          </ul>}
          {blocked.length > 0 && <section className="stage-blockers" aria-labelledby="stage-blockers-title">
            <h4 id="stage-blockers-title" tabIndex={-1} ref={blockerTitle}>Что мешает подтвердить этап</h4>
            <ul className="remarks result-targets">
            {blocked.map((b, idx) => <li key={b.step + b.field + idx}>
              <button className="remark-link" type="button" onClick={() => b.step === n ? goToField(b.field) : onGo(b.step, b.field)}>
                <b>{opInfo[b.op]?.number}: </b>{b.text}<span className="remark-go">К полю этапа {b.step} ↗</span>
              </button>
            </li>)}
            </ul>
          </section>}
          {s.state !== "new" && <div className="stage-review-actions">
            {primary && <button className="btn primary big wide" type="button" disabled={!!busy} onClick={primary.do}>
              {busy && busy !== "save" && busy !== "agent" ? <span className="spin" aria-hidden="true"/> : <Icon name={primary.icon}/>}{primary.label}</button>}
            {primary?.do !== compute && <button className="btn wide" type="button" disabled={!!busy} onClick={compute}><Icon name="refresh"/>Пересчитать этап</button>}
          </div>}
        </section>
        {s.state !== "new" && <section className="card ai-card">
          <div className="todo-h"><Icon name="agent"/><h3>{n === 8 ? "Нормы из источника" : "ИИ-помощник"}</h3></div>
          <p>{n === 3 || n === 5 ? "Предложит станок или инструмент из кандидатов программы и объяснит выбор." : draftStage ? (n === 7 ? "Предложит содержание переходов и отметит, что нужно сверить. Список операций не меняется."
            : n === 8 ? "Перенесёт явно подписанные значения из выдержек без отправки в ИИ. Программа считает итоги. Уже заполненные поля не изменятся."
            : "Предложит значения с пояснениями. Уже заполненные поля не изменятся.")
            : "Проверит поля этапа и напишет замечания."} Решение остаётся за вами.</p>
          <button className="btn wide" type="button" disabled={!!busy || stale} onClick={requestStageAi}>
            {busy === "agent" ? <span className="spin" aria-hidden="true"/> : <Icon name="agent"/>}{busy === "agent" ? n === 8 ? "Разбираю выдержки…" : "ИИ проверяет…" : stageAction.label}</button>
        </section>}
        {!stale && <StepQuestion key={base + ":" + n} base={base} n={n} disabled={!!busy}/>}
        {agent && <AgentResult res={agent} fields={view.fields} stage={n} onField={goToField} onClose={() => setAgent(null)}/>}
        {s.state !== "new" && <Remarks list={view.remarks} fields={view.fields} stage={n} onField={goToField}/>}
      </aside>
    </div>
    <nav className="stage-footer" aria-label="Переход между этапами">
      <StageActions n={n} onGo={onGo} disabled={busy === "draft-part"}/>
    </nav>
  </div>;
}
