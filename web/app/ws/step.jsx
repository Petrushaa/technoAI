"use client";
import {useEffect, useRef, useState} from "react";
import Icon, {Status} from "./icons";
import {get, post, put, STEP_VERB, STEP_HINT, STATUS_WORD, fmt} from "../api.mjs";

const STEP_NAMES = ["Заготовка", "Предварительный маршрут", "Оборудование", "Припуски", "Инструмент", "Режимы резания",
  "Окончательный маршрут", "Норма времени"];
const READONLY = /:(tsht|tshtk|line)$/;

function Source({s, onOpen}) {
  if (!s || !(s.file || s.section)) return null;
  const text = [s.file, s.page && "лист " + s.page, s.section].filter(Boolean).join(" · ");
  if (s.file && /\.pdf$/i.test(s.file)) {
    return <button type="button" className="src" title={s.excerpt || text} onClick={() => onOpen(s)}>
      <span>{text}</span> ↗</button>;
  }
  return <span className="src" title={s.excerpt || text}><span>{text}</span></span>;
}

function NumberInput({f, onSave, setDirty}) {
  const [v, setV] = useState(f.value ?? "");
  const [busy, setBusy] = useState(false);
  const orig = useRef(f.value ?? "");
  useEffect(() => { setV(f.value ?? ""); orig.current = f.value ?? ""; }, [f.value]);
  const changed = String(v) !== String(orig.current);
  useEffect(() => { setDirty(f.id, changed); return () => setDirty(f.id, false); }, [changed]);
  const save = async () => {
    if (!changed || busy) return;
    setBusy(true);
    try { await onSave(f.id, v === "" ? null : v); } finally { setBusy(false); }
  };
  const isNum = f.kind === "number";
  if (f.options && f.kind === "text" && !f.options[0]?.key) {
    return <select className="inp text" value={v} aria-label={f.label}
      onChange={e => { setV(e.target.value); onSave(f.id, e.target.value); }}>
      {[...new Set([v, ...f.options])].filter(x => x !== "").map(o => <option key={o}>{o}</option>)}
    </select>;
  }
  return <input className={"inp " + (isNum ? "num" : "text") + (v === "" ? " empty" : "")} aria-label={f.label}
    inputMode={isNum ? "decimal" : undefined} value={v} placeholder={isNum ? "—" : "Не задано"}
    onChange={e => setV(isNum ? e.target.value.replace(/[^0-9.,]/g, "") : e.target.value)}
    onBlur={save} onKeyDown={e => { if (e.key === "Enter") e.currentTarget.blur(); if (e.key === "Escape") setV(orig.current); }}/>;
}

function Choice({f, onSave, onAccept, onOpen}) {
  const [open, setOpen] = useState(false);
  const opts = f.options || [];
  const cur = opts.find(o => o.key === f.value);
  const p = f.proposal;
  const pOpt = p && opts.find(o => o.key === p.key);
  const who = p?.by === "agent" ? "агент GigaCowork" : "программа";
  const same = p && p.key === f.value;
  const other = p && pOpt && !same && f.status !== "confirmed";
  return <div className="choice">
    {cur ? <div className="cur">{cur.label}
      <small>{f.kind === "machine"
        ? [cur.section, cur.cnc ? "ЧПУ " + cur.cnc : "универсальный", "в наличии " + cur.quantity + " шт."].filter(Boolean).join(" · ")
        : "на складе " + fmt(cur.quantity) + " " + (cur.unit || "шт")}</small></div>
      : f.value ? <div className="cur">{f.value}</div> : <div className="reason">Не выбрано</div>}
    {same && p.why && !/^на складе\s[\d.,\s]+\S*$/i.test(p.why.trim()) && <p className="why-note"><b>Почему выбрала {who}:</b> {p.why}</p>}
    {other && <div className={"prop" + (p.by === "agent" ? " agent" : "")}>
      <div className="who">{p.by === "agent" ? "Агент GigaCowork предлагает другой вариант" : "Программа предлагает другой вариант"}</div>
      <div className="pick">{pOpt.label}</div>
      {p.why && <div className="why">{p.why}</div>}
      <button className="btn small" type="button" onClick={() => onAccept(f.id)}>Взять этот вариант</button>
    </div>}
    {opts.length > 1 && !open && <button className="linkbtn" type="button" onClick={() => setOpen(true)}>
      Выбрать другой из {opts.length}</button>}
    {(open || !cur) && opts.length > 0 && <select className="inp text" aria-label={"Выбор: " + f.label}
      value={f.value || ""} onChange={e => { onSave(f.id, e.target.value); setOpen(false); }}>
      {!cur && <option value="">— выберите —</option>}
      {opts.map(o => <option key={o.key} value={o.key}>{o.label}{f.kind === "machine" && !o.envelope_known ? " (габарит не указан)" : ""}</option>)}
    </select>}
    {cur?.source && <Source s={cur.source} onOpen={onOpen}/>}
  </div>;
}

function FieldRow({f, act, onOpen, setDirty, flash}) {
  const ref = useRef(null);
  useEffect(() => { if (flash && ref.current) ref.current.scrollIntoView({block: "center", behavior: "smooth"}); }, [flash]);
  const ro = f.editable === false || READONLY.test(f.id);
  const canConfirm = f.value != null && f.value !== "" && ["auto", "edited", "agent"].includes(f.status) && f.editable !== false;
  const empty = f.value == null || f.value === "";
  const label = f.kind === "machine" ? "Станок" : f.kind === "tool" ? "Инструмент" : /:line$/.test(f.id) ? "Операция в маршруте"
    : f.op ? f.label.replace(/^\d{3}\s/, "") : f.label;
  return <div className={"frow" + (flash ? " flash" : "")} id={"f-" + f.id} ref={ref}>
    <div className="flabel">{label}{f.formula && <span className="formula">{f.formula}</span>}</div>
    <div className="fval">
      {f.kind === "machine" || f.kind === "tool"
        ? <Choice f={f} onSave={act.save} onAccept={act.accept} onOpen={onOpen}/>
        : ro ? <span className={"ro" + (/:tsht$/.test(f.id) && !empty ? " big" : "") + (empty ? " muted" : "")}>
            {empty ? "пусто" : fmt(f.value)}</span>
        : <NumberInput f={f} onSave={act.save} setDirty={setDirty}/>}
      {f.unit && <span className="unit">{f.unit}</span>}
    </div>
    <div className="fmeta">
      <div className="line">
        <span className={"st " + ({confirmed: "confirmed", skipped: "new", empty: "questions", edited: "computed", agent: "computed", auto: "computed"}[f.status] || "new")}>
          <i aria-hidden="true"/><span>{STATUS_WORD[f.status] || f.status}</span></span>
        {f.was != null && f.was !== f.value && <span className="was">было {fmt(f.was)}</span>}
        {f.kind !== "machine" && f.kind !== "tool" && <Source s={f.source} onOpen={onOpen}/>}
      </div>
      {f.plant_issue && <div className="reason neg">{f.plant_issue}</div>}
      {f.recheck && <div className="reason neg">{f.recheck}</div>}
      {empty && f.reason && <div className={f.status === "skipped" ? "was" : "reason"}>{f.reason}</div>}
      {(canConfirm || (empty && f.required && f.status !== "skipped")) && <div className="line">
        {canConfirm && <button className="btn small ok" type="button" onClick={() => act.confirm([f.id])}>
          <Icon name="check"/>Подтвердить</button>}
        {empty && f.required && f.status !== "skipped" && <button className="btn small ghost" type="button"
          onClick={() => act.skip(f.id)}>Оставить пустым</button>}
      </div>}
    </div>
  </div>;
}

const renumber = l => l.map((o, i) => ({...o, number: String((i + 1) * 5).padStart(3, "0")}));

function OpsEditor({ops, onSave, setDirty}) {
  const [list, setList] = useState(ops);
  const [busy, setBusy] = useState(false);
  const [drag, setDrag] = useState(null);   // {from, to, dy}
  const [menu, setMenu] = useState(null);   // индекс строки с открытым меню переноса
  const listRef = useRef(null);
  useEffect(() => setList(ops), [JSON.stringify(ops)]);
  const dirty = JSON.stringify(list) !== JSON.stringify(ops);
  useEffect(() => { setDirty("ops", dirty); return () => setDirty("ops", false); }, [dirty]);
  const upd = (i, k, v) => setList(l => l.map((o, j) => j === i ? {...o, [k]: v} : o));
  const move = (from, to) => setList(l => {
    if (from === to || to < 0 || to >= l.length) return l;
    const n = [...l]; const [x] = n.splice(from, 1); n.splice(to, 0, x); return renumber(n);
  });
  const start = (e, i) => {
    if (e.button !== 0) return;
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
        <input className="inp num" aria-label="Номер операции" value={o.number} onChange={e => upd(i, "number", e.target.value)}/>
        <input className="inp text" aria-label="Наименование операции" value={o.title} onChange={e => upd(i, "title", e.target.value)}/>
        <button className="btn small danger" type="button" title="Удалить" aria-label={"Удалить операцию " + o.number} onClick={() => setList(l => renumber(l.filter((_, j) => j !== i)))}><Icon name="trash"/></button>
      </li>)}
    </ol>
    <div className="ops-foot">
      <button className="btn" type="button" onClick={() => setList(l => renumber([...l, {id: "op" + Date.now().toString(36), number: "", title: "Новая операция", origin: "user"}]))}>
        <Icon name="plus"/>Добавить операцию</button>
      <button className="btn primary" type="button" disabled={!dirty || busy} onClick={async () => { setBusy(true); try { await onSave(list); } finally { setBusy(false); } }}>
        Сохранить маршрут</button>
      {dirty && <span className="reason">Маршрут изменён и ещё не сохранён</span>}
    </div>
  </section>;
}

function AgentPanel({base, n, onApplied, onClose}) {
  const [packet, setPacket] = useState(null);
  const [reply, setReply] = useState("");
  const [msg, setMsg] = useState(null);
  const [err, setErr] = useState("");
  useEffect(() => { get(`${base}/steps/${n}/agent-packet`).then(setPacket).catch(e => setErr(e.message)); }, [n]);
  const text = packet ? JSON.stringify(packet, null, 2) : "";
  const copy = async () => {
    try { await navigator.clipboard.writeText(text); setMsg({ok: "Пакет скопирован. Вставьте его в агента GigaCowork."}); }
    catch { setMsg({err: "Не удалось скопировать автоматически: выделите текст в поле и скопируйте вручную."}); }
  };
  const send = async () => {
    setErr(""); setMsg(null);
    try {
      const r = await post(`${base}/steps/${n}/agent-reply`, {reply});
      const {applied, rejected} = r.result;
      setMsg({ok: `Принято предложений: ${applied.length}.` + (rejected.length ? ` Отклонено: ${rejected.length} — ${rejected.map(x => x.why).join(" ")}` : "")});
      onApplied(r.view);
    } catch (e) { setErr(e.message); }
  };
  return <section className="agent" aria-label="Обмен с агентом GigaCowork">
    <h3><Icon name="agent"/>Спросить агента GigaCowork <button className="btn small ghost" style={{marginLeft: "auto"}} type="button" onClick={onClose}>Закрыть</button></h3>
    <ol>
      <li>Нажмите «Скопировать пакет» и вставьте его в агента GigaCowork.</li>
      <li>Скопируйте ответ агента целиком и вставьте в нижнее поле.</li>
      <li>Нажмите «Вставить ответ агента». Предложения появятся у операций: их нужно принять или выбрать другое.</li>
    </ol>
    <p className="was">Агент выбирает только из кандидатов программы и не вводит нормативные числа. Всё остальное программа отклонит.</p>
    {err && <p className="err">{err}</p>}
    <textarea readOnly value={text} aria-label="Пакет для агента"/>
    <div className="row"><button className="btn" type="button" onClick={copy} disabled={!packet}><Icon name="copy"/>Скопировать пакет</button></div>
    <textarea value={reply} onChange={e => setReply(e.target.value)} placeholder='Ответ агента, например {"recommendations":[...]}' aria-label="Ответ агента"/>
    <div className="row">
      <button className="btn primary" type="button" onClick={send} disabled={!reply.trim()}>Вставить ответ агента</button>
      {msg?.ok && <span className="ok-msg">{msg.ok}</span>}
      {msg?.err && <span className="err">{msg.err}</span>}
    </div>
  </section>;
}

export default function StepView({pid, part, n, focus, onGo, onOpenSource, refreshOverview, setDirty, toast}) {
  const base = `/api/ws/projects/${pid}/parts/${part}`;
  const [view, setView] = useState(null);
  const [busy, setBusy] = useState("");
  const [agent, setAgent] = useState(false);
  const [err, setErr] = useState("");
  const load = () => get(`${base}/steps/${n}`).then(v => { setView(v); setErr(""); }).catch(e => setErr(e.message));
  useEffect(() => { setView(null); setAgent(false); load(); }, [pid, part, n]);

  const run = async (label, fn) => {
    setBusy(label);
    try { const v = await fn(); if (v) setView(v.view || v); refreshOverview(); }
    catch (e) { toast(e.message, true); }
    finally { setBusy(""); }
  };
  const act = {
    save: (field, value) => run("save", () => post(`${base}/steps/${n}/value`, {field, value})),
    confirm: fields => run("confirm", () => post(`${base}/steps/${n}/confirm`, {fields})),
    skip: field => run("skip", () => post(`${base}/steps/${n}/skip`, {field, reason: ""})),
    accept: field => run("accept", () => post(`${base}/steps/${n}/accept`, {field})),
  };
  if (err) return <div className="page"><p className="err">{err}</p></div>;
  if (!view) return <div className="page"><p className="was">Загружаю шаг…</p></div>;

  const s = view.step;
  const compute = () => run("compute", () => post(`${base}/steps/${n}/compute`));
  let primary;
  if (s.state === "new") primary = {label: STEP_VERB[n], do: compute, icon: "play"};
  else if (s.state === "recheck") primary = {label: "Пересчитать и сверить заново", do: compute, icon: "refresh"};
  else if (s.state === "confirmed") primary = n < 8 ? {label: `Дальше: ${STEP_NAMES[n].toLowerCase()}`, do: () => onGo(n + 1), icon: "arrow"}
    : {label: "К выпуску документов", do: () => onGo("release"), icon: "arrow"};
  else primary = {label: `Подтвердить: ${STEP_NAMES[n - 1].toLowerCase()}`, do: () => act.confirm(null), icon: "check"};

  const what = s.state === "new" ? STEP_HINT[n]
    : s.state === "questions" ? `Заполните ${s.questions} пустых обязательных полей или отметьте «Оставить пустым». Подтверждение отметит сверенными все заполненные значения.`
    : s.state === "computed" ? "Проверьте значения ниже. Кнопка отметит все заполненные поля шага как сверенные."
    : s.state === "recheck" ? null
    : n < 8 ? "Шаг сверен. Можно переходить к следующему." : "Все шаги детали сверены — можно выпускать документы.";

  const groups = [];
  const byOp = new Map();
  for (const f of view.fields) {
    const key = f.op || "_";
    if (!byOp.has(key)) { byOp.set(key, []); groups.push(key); }
    byOp.get(key).push(f);
  }
  const opInfo = Object.fromEntries(view.operations.map(o => [o.id, o]));

  return <div className="page">
    <div className="part-head">
      <h1>{view.part.title}</h1>
      <span className="sub">{view.part.type === "shaft" ? "Вал" : "Корпус"} · {view.part.facts.material || "материал не прочитан"}
        {view.part.facts.mass_kg ? ` · ${fmt(view.part.facts.mass_kg)} кг` : ""}</span>
      <button className="btn small ghost" type="button" onClick={() => onOpenSource({file: view.part.file, page: 1, file_id: part})}>
        <Icon name="pdf"/>Открыть чертёж</button>
    </div>
    <section className="action">
      <div>
        <h2><span className="code acc">{n}</span>{STEP_NAMES[n - 1]} <Status s={s}/></h2>
        {what && <p className="what">{what}</p>}
        {s.state === "recheck" && <p className="why">{s.why || "Данные изменились после сверки."} Пересчитайте шаг и подтвердите заново.</p>}
      </div>
      <div className="btns">
        <button className="btn primary big" type="button" disabled={!!busy} onClick={primary.do}>
          {busy && busy !== "save" ? <span className="spin" aria-hidden="true"/> : <Icon name={primary.icon}/>}{primary.label}</button>
      </div>
      {s.state !== "new" && <div className="secondary">
        <button className="btn" type="button" disabled={!!busy} onClick={compute}><Icon name="refresh"/>Пересчитать шаг</button>
        <button className="btn" type="button" onClick={() => setAgent(a => !a)}><Icon name="agent"/>Спросить агента</button>
        {n > 1 && <button className="btn ghost" type="button" onClick={() => onGo(n - 1)}>← {STEP_NAMES[n - 2]}</button>}
        {n < 8 && s.state !== "confirmed" && <button className="btn ghost" type="button" onClick={() => onGo(n + 1)}>{STEP_NAMES[n]} →</button>}
      </div>}
    </section>
    {agent && <AgentPanel base={base} n={n} onApplied={v => { setView(v); refreshOverview(); }} onClose={() => setAgent(false)}/>}
    {n === 2 && s.state !== "new" && <OpsEditor ops={view.operations} setDirty={setDirty}
      onSave={list => run("ops", () => put(`${base}/operations`, {operations: list}))}/>}
    {s.state !== "new" && groups.map(key => {
      const op = opInfo[key];
      const list = byOp.get(key);
      if (n === 2 && key !== "_") return null;
      return <section className="group" key={key}>
        <header>{op ? <><span className="code">{op.number}</span><h3>{op.title}</h3></> : <h3>{n === 2 ? "Признаки с чертежа" : "Общие данные"}</h3>}</header>
        {list.map(f => <FieldRow key={f.id} f={f} act={act} onOpen={onOpenSource} setDirty={setDirty} flash={focus === f.id}/>)}
      </section>;
    })}
    {s.state === "new" && <div className="note">Шаг ещё не посчитан. Нажмите «{STEP_VERB[n]}» — программа заполнит всё, что может, и покажет, что нужно проверить.</div>}
  </div>;
}
