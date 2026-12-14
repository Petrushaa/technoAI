"use client";
import {useCallback, useEffect, useRef, useState} from "react";
import Icon, {Status} from "./icons";
import {Confirm} from "./plant";
import {API, get, del, upload, fmt, kb, ACCEPT, STEP_HINT} from "../api.mjs";
import {Stepper} from "./step";
import {readNumberEntry} from "./number-entry.mjs";
import {useDraftInput} from "./use-draft-input.mjs";
import {noOpenProblemsText} from "./review-display.mjs";
import {warningsForFile} from "./file-warnings.mjs";

const ROLE = {"Чертёж": "pdf", "Техническое задание": "task", "Каталог оборудования": "machine", "Склад инструмента": "box", "Методика": "book"};

const plural = (n, one, few, many) => {
  const a = n % 10, b = n % 100;
  return a === 1 && b !== 11 ? one : a >= 2 && a <= 4 && (b < 12 || b > 14) ? few : many;
};

const STOCK_UPLOAD_HINT = "XLSX сохраняется во вложениях проекта. Для подбора на этапе 5 используется общий склад инструмента.";
const ROLE_HINT = {
  "Чертёж": "станет деталью проекта",
  "Каталог оборудования": "станки для выбора на шаге 3",
  "Склад инструмента": "вложение; для подбора используется общий склад",
  "Техническое задание": "тип производства и коэффициент загрузки",
};

/** Зона загрузки: перетаскивание или выбор файлов. */
export function Drop({onFiles, busy, big, label = "Перетащите сюда файлы заказа или выберите их"}) {
  const input = useRef(null);
  const [over, setOver] = useState(false);
  const pick = list => { const files = [...(list || [])]; if (files.length) onFiles(files); };
  return <div className={"drop" + (big ? " big" : "") + (over ? " over" : "") + (busy ? " busy" : "")}
    onDragOver={e => { e.preventDefault(); setOver(true); }} onDragLeave={() => setOver(false)}
    onDrop={e => { e.preventDefault(); setOver(false); if (!busy) pick(e.dataTransfer.files); }}>
    <Icon name="up"/>
    <div><b>{label}</b><span className="was">Чертежи PDF, каталог оборудования PDF, склад XLSX, ТЗ DOCX. До 24 МБ на файл</span></div>
    <button className="btn" type="button" disabled={busy} onClick={() => input.current?.click()}>Выбрать файлы</button>
    <input ref={input} type="file" multiple accept={ACCEPT} hidden onChange={e => { pick(e.target.files); e.target.value = ""; }}/>
  </div>;
}

const STEPS8 = ["Тип заготовки", "Предварительный маршрут", "Оборудование", "Припуски на поверхности", "Режущий инструмент",
  "Режимы резания по переходам", "Окончательный маршрут", "Норма времени Тшт и Тпз"];

const FORMATS = [
  {t: "Чертежи деталей", ext: "PDF", ok: "Каждый PDF-чертёж становится деталью. Текст читается сразу. Для сканов и размеров на изображении есть кнопка «Распознать чертёж ИИ»."},
  {t: "Каталог оборудования", ext: "PDF", ok: "Станки для этапа 3. Узнаётся по заголовку «Оборудование» или по таблице станков."},
  {t: "Склад инструмента", ext: "XLSX", ok: STOCK_UPLOAD_HINT + " Чтобы обновить его, откройте «Склад инструмента» и выберите «Заменить общий склад из XLSX»."},
  {t: "Техническое задание", ext: "DOCX", ok: "Тип производства, коэффициент загрузки и исполнение чертежа."},
];

export function StartView({projects, onCreate, onCreateFromFiles, onOpen, onArchive, onRestore, toast}) {
  const [name, setName] = useState("Новый заказ");
  const [files, setFiles] = useState([]);
  const [kit, setKit] = useState(null);
  const [deleteTarget, setDeleteTarget] = useState(null);
  const [trash, setTrash] = useState(null);
  const loadTrash = async () => setTrash(await get("/api/ws/project-trash"));
  const [busy, setBusy] = useState(false);
  useEffect(() => { get("/api/project").then(setKit).catch(() => setKit({files: []})); }, []);
  const kitDrawings = (kit?.files || []).filter(f => f.role === "Чертёж").length;
  const add = list => setFiles(old => [...old.filter(o => !list.some(n => n.name === o.name)), ...list]);
  const run = async fn => { setBusy(true); try { await fn(); } catch (e) { toast(e.message, true); } finally { setBusy(false); } };
  const pdfs = files.filter(f => /\.pdf$/i.test(f.name)).length;
  return <div className="start">
    <section className="card start-head">
      <div className="wh-title"><h2>Новый проект</h2><p>Загрузите файлы заказа. Программа определит тип файлов и подготовит черновики восьми этапов. Нормы требуют сверки технологом.</p></div>
      <div className="start-create">
        <label className="sr" htmlFor="pname">Название проекта</label>
        <input id="pname" className="inp" value={name} onChange={e => setName(e.target.value)}/>
        <button className="btn primary big" type="button" disabled={busy || files.length === 0}
          onClick={() => run(() => onCreateFromFiles(name, files))}>
          {busy ? <span className="spin" aria-hidden="true"/> : <Icon name="arrow"/>}Создать проект</button>
      </div>
    </section>

    <div className="start-body">
      <section className="card info">
        <h3>Что посчитает программа</h3>
        <p className="muted">По каждой детали — восемь этапов из ТЗ. Вы сверяете и подтверждаете каждый.</p>
        <ol className="steps8">{STEPS8.map((t, i) => <li key={t}><span className="sico"><Icon name={"s" + (i + 1)}/></span><span><small>Этап {i + 1}</small>{t}</span></li>)}</ol>
      </section>

      <section className="card upload">
        <h3>Файлы заказа</h3>
        <Drop onFiles={add} busy={busy} big/>
        {files.length > 0 && <div className="kit" aria-label="Выбранные файлы">
          {files.map(f => <div className="f" key={f.name}><Icon name={/\.pdf$/i.test(f.name) ? "pdf" : /\.xlsx$/i.test(f.name) ? "box" : "file"}/>
            <b>{f.name}</b><small>{kb(f.size)}</small>
            <button className="btn icon ghost" type="button" aria-label={"Убрать " + f.name}
              onClick={() => setFiles(files.filter(x => x !== f))}><Icon name="x"/></button></div>)}
        </div>}
        {files.length > 0 && pdfs === 0 && <p className="note warn">Среди файлов нет PDF. Без чертежей деталей не будет — их можно добавить позже в разделе «Файлы проекта».</p>}
        {kitDrawings > 0 && <p className="muted">Нет своих файлов под рукой?{" "}
          <button className="link" type="button" disabled={busy} onClick={() => run(() => onCreate("Комплект задания хакатона"))}>
            Открыть комплект задания</button>: {kitDrawings} чертежа, оборудование и склад из папки «Приложение к заданию».</p>}
      </section>

      <section className="card info formats">
        <h3>Какие файлы подходят</h3>
        {FORMATS.map(f => <div className="fmt" key={f.t}><div className="fmt-h"><b>{f.t}</b><span className="ext">{f.ext}</span></div><p>{f.ok}</p></div>)}
        <div className="fmt no"><div className="fmt-h"><b>Не подойдут</b></div>
          <p>Не поддерживаются DWG, DXF, отдельные фото, старый Excel (XLS) и CSV. Скан в PDF можно распознать через ИИ; результат нужно сверить.</p></div>
      </section>
    </div>

    {projects.length > 0 && <section className="card plist-card">
      <h3>Мои проекты <span className="count">{projects.length}</span></h3>
      <div className="rows">{projects.map(p => <div className="project-list-row" key={p.id}>
        <button className="row-btn" type="button" disabled={busy} onClick={() => onOpen(p.id)}>
          <span className="tile"><Icon name="box"/></span>
          <span className="rt"><b>{p.name}</b><small>изменён {new Date(p.updated).toLocaleString("ru", {dateStyle: "long", timeStyle: "short"})}</small></span>
          <Icon name="chev"/>
        </button>
        <button className="btn icon ghost danger project-delete" type="button" disabled={busy}
          aria-label={`Убрать в корзину проект «${p.name}»`} title="Убрать в корзину" onClick={() => setDeleteTarget(p)}>
          <Icon name="trash"/>
        </button>
      </div>)}</div>
    </section>}
    <section className="card plist-card">
      <h3>Корзина проектов</h3>
      {trash === null ? <button className="btn" type="button" disabled={busy} onClick={() => run(loadTrash)}>Открыть корзину</button>
        : <>
          {!trash.length && <p className="reason">Корзина пуста.</p>}
          {trash.map(p => <div key={p.id} className="project-list-row">
            <span className="rt"><b>{p.name}</b></span>
            <button type="button" className="btn" disabled={busy} onClick={() => run(async () => {
              await onRestore(p.id);
              await loadTrash();
            })}>Восстановить</button>
          </div>)}
        </>}
    </section>
    {deleteTarget && <Confirm danger yes="Да, убрать в корзину"
      text={`Убрать проект «${deleteTarget.name}» из списка? Его файлы и расчёты сохранятся, проект можно восстановить из корзины.`}
      onClose={() => setDeleteTarget(null)} onYes={() => run(async () => {
        await onArchive(deleteTarget.id);
        if (trash !== null) await loadTrash();
      })}/>}
  </div>;
}

function FileWarnings({warnings, onMore}) {
  if (!warnings?.length) return null;
  const shown = onMore ? warnings.slice(0, 5) : warnings;
  return <section className="notes" aria-label="Предупреждения по файлам">
    {shown.map((w, index) => <p key={index}>{w}</p>)}
    {shown.length < warnings.length && <button className="link" type="button" onClick={onMore}>Все предупреждения в файлах проекта</button>}
  </section>;
}

/** Файлы проекта: что программа распознала, добавить и убрать файлы. */
export function FilesView({ov, onChanged, onOpen, toast}) {
  const pid = ov.project.id;
  const [data, setData] = useState(null);
  const [ask, setAsk] = useState(null);
  const [busy, setBusy] = useState(false);
  const load = () => get(`/api/ws/projects/${pid}/files`).then(setData).catch(e => toast(e.message, true));
  useEffect(() => { load(); }, [pid, ov.project.updated]);
  const add = async files => {
    setBusy(true);
    try {
      const r = await upload(`/api/ws/projects/${pid}/files`, files);
      setData(r); onChanged();
      if (r.refused.length) toast(r.refused.map(x => `${x.name}: ${x.why}`).join(" "), true);
      else toast(`Загружено файлов: ${r.saved.length}. Новые детали появились слева — нажмите «Рассчитать черновики по всем деталям».`);
    } catch (e) { toast(e.message, true); } finally { setBusy(false); }
  };
  const remove = f => setAsk({
    text: `Убрать «${f.name}» из проекта? ` + (f.role === "Чертёж" ? "Деталь по этому чертежу и все её шаги будут удалены." :
      f.role === "Каталог оборудования" ? "Справочник будет перечитан без этого файла, ручные правки в нём пропадут." : "Файл больше не будет учитываться."),
    yes: "Убрать", go: async () => { try { setData(await del(`/api/ws/projects/${pid}/files/${f.id}`)); onChanged(); } catch (e) { toast(e.message, true); } }});
  const files = data?.files || [];
  return <div className="page">
    <div className="part-head"><h1>Файлы проекта</h1><span className="sub">{files.length ? `${files.length} ${plural(files.length, "файл", "файла", "файлов")}` : ""}</span></div>
    <p className="lead">Роль файла программа определяет по содержимому, а не по имени. Если файл с таким именем уже есть, он заменяется.</p>
    <p className="was">{STOCK_UPLOAD_HINT}</p>
    <Drop onFiles={add} busy={busy} label={busy ? "Загружаю и распознаю…" : "Добавить файлы в проект"}/>
    {data && !data.own && <p className="was">Это старый проект: он читает общую папку комплекта. Новые файлы сюда добавить нельзя — создайте новый проект.</p>}
    <FileWarnings warnings={data?.warnings}/>
    {!data ? <p className="was">Читаю файлы…</p> : files.length === 0 ? <p className="was">Файлов пока нет.</p> :
      <table className="tbl files"><thead><tr><th>Файл</th><th>Распознан как</th><th>Что даёт</th><th className="numc">Размер</th><th/></tr></thead>
        <tbody>{files.map(f => <tr key={f.id}>
          <td><Icon name={ROLE[f.role] || "file"}/> {/\.pdf$/i.test(f.name) ? <button className="link" type="button" onClick={() => onOpen(f, data.warnings)}>{f.name}</button> : f.name}</td>
          <td>{f.role && !/^[a-z]+$/.test(f.role) ? f.role : "не распознан"}{f.status !== "прочитан" && <div className="was">{f.status}</div>}</td>
          <td className="was">{ROLE_HINT[f.role] || "справочно"}</td>
          <td className="numc">{kb(f.size)}</td>
          <td className="numc">{data.own && <button className="btn small ghost" type="button" aria-label={"Убрать " + f.name} onClick={() => remove(f)}><Icon name="trash"/></button>}</td>
        </tr>)}</tbody></table>}
    {ask && <Confirm text={ask.text} yes={ask.yes} onYes={ask.go} onClose={() => setAsk(null)}/>}
  </div>;
}

const STATE_WORD = {new: "не посчитан", computed: "ждёт сверки", questions: "есть вопросы", recheck: "сверить заново", confirmed: "сверен"};

/** Сводное состояние этапа n по всем деталям проекта. */
function stageOf(ov, n) {
  const list = ov.parts.map(p => p.steps.find(x => x.n === n)).filter(Boolean);
  const q = ov.problems.filter(x => x.step === n).length;
  const ok = list.filter(x => x.state === "confirmed").length;
  const has = st => list.some(x => x.state === st);
  const state = !list.length ? "new" : ok === list.length ? "confirmed" : has("recheck") ? "recheck"
    : q || has("questions") ? "questions" : has("computed") || ok ? "computed" : "new";
  return {n, title: STEPS8[n - 1], state, questions: q, ok, total: list.length,
    label: STATE_WORD[state], sub: !list.length ? "нет деталей" : ok === list.length ? "сверен" : `сверено ${ok} из ${list.length}`};
}

export function Overview({ov, onOpenPart, onOpenStep, onRunAll, running, onProblems, onGo}) {
  const s = ov.stats;
  const started = ov.parts.some(p => p.started);
  const stages = [1, 2, 3, 4, 5, 6, 7, 8].map(n => stageOf(ov, n));
  const [sel, setSel] = useState(() => (stages.find(x => x.state !== "confirmed") || stages[7]).n);
  const st = stages[sel - 1];
  const qs = ov.problems.filter(x => x.step === sel);
  const projQ = ov.problems.filter(x => !x.part);
  return <div className="dash">
    <FileWarnings warnings={ov.warnings} onMore={() => onGo("files")}/>
    <div className="dash-top">
      <section className="card proj">
        <span className="tile big"><Icon name="box"/></span>
        <div>
          <h2>{ov.project.name}</h2>
          <dl className="params">
            <div><dt>Производство</dt><dd>{ov.params.production || <span className="miss">не прочитано из ТЗ</span>}</dd></div>
            <div><dt>Кз</dt><dd>{fmt(ov.params.load_factor) || <span className="miss">нет</span>}</dd></div>
            <div><dt>Партия</dt><dd>{ov.params.batch || <button className="link" type="button" onClick={() => onGo("task")}>задать</button>}</dd></div>
          </dl>
        </div>
      </section>
      <section className="card banner">
        <div className="bn-text">
          <b className="bn-num">{s.steps_confirmed}<small> из {s.steps_total}</small></b>
          <span>этапов сверено по {ov.parts.length} {plural(ov.parts.length, "детали", "деталям", "деталям")}</span>
        </div>
        <button className="btn light big" type="button" disabled={running || !ov.parts.length} onClick={onRunAll}>
          {running ? <span className="spin" aria-hidden="true"/> : <Icon name={started ? "refresh" : "play"}/>}{started ? "Пересчитать черновики" : "Рассчитать черновики по всем деталям"}</button>
      </section>
    </div>

    {projQ.length > 0 && <section className="card pq">
      <Icon name="warn"/><div><b>Нужно для расчёта</b>{projQ.map((x, i) => <span key={i}>{x.label}: {x.text}</span>)}</div>
      <button className="btn" type="button" onClick={() => onGo("task")}>Открыть ТЗ</button>
    </section>}

    <section className="card stages">
      <div className="stages-head">
        <h3>Этапы расчёта</h3>
        <span className="muted">Выберите этап — ниже его состояние по каждой детали и вопросы этого этапа</span>
      </div>
      <Stepper steps={stages} n={sel} onGo={setSel} label="Этапы проекта"/>
    </section>

    <div className="stage-body">
      <section className="card stage-parts">
        <div className="sp-head">
          <span className="sico big"><Icon name={"s" + sel}/></span>
          <div><small>Этап {sel} из 8</small><h2>{st.title}</h2></div>
        </div>
        <p className="muted">{STEP_HINT[sel]}</p>
        {ov.parts.length === 0 && <p className="muted">Чертежей нет. <button className="link" type="button" onClick={() => onGo("files")}>Добавьте PDF в файлы проекта</button>.</p>}
        <div className="rows">{ov.parts.map(p => {
          const x = p.steps.find(y => y.n === sel) || {state: "new"};
          const q = qs.filter(y => y.part === p.id).length;
          return <button className={"row-btn sp-row " + x.state} type="button" key={p.id} onClick={() => onOpenStep(p.id, sel)}>
            <span className="tile"><Icon name={x.state === "confirmed" ? "check" : p.type === "casting" ? "box" : "s1"}/></span>
            <span className="rt"><b>{p.title}</b><small>{p.type_label} · сверено этапов {p.done} из 8</small></span>
            <span className={"chip " + x.state}>{x.state === "questions" || q ? `вопросов: ${q || x.questions}` : STATE_WORD[x.state]}</span>
            <span className="go">{x.state === "new" ? "Посчитать" : x.state === "confirmed" ? "Открыть" : "Сверить"}<Icon name="chev"/></span>
          </button>;
        })}</div>
        <div className="sp-nav">
          <button className="btn" type="button" disabled={sel === 1} onClick={() => setSel(sel - 1)}><Icon name="back"/>Этап {Math.max(1, sel - 1)}</button>
          <button className="btn" type="button" disabled={sel === 8} onClick={() => setSel(sel + 1)}>Этап {Math.min(8, sel + 1)}<Icon name="arrow"/></button>
        </div>
      </section>

      <section className="card qcard">
        <h3>Вопросы этапа {sel} <span className="count">{qs.length}</span>
          {ov.problems.length > 0 && <button className="link" type="button" onClick={onProblems}>Все вопросы по этапам</button>}</h3>
        {qs.length === 0 && <p className="ok-msg">{!started ? "Вопросы появятся после расчёта." : st.state === "confirmed" ? "Этап сверен по всем деталям." : "На этом этапе вопросов нет. Откройте деталь и подтвердите значения."}</p>}
        {qs.slice(0, 12).map((x, i) => <Problem key={i} x={x} onOpenStep={onOpenStep} onTask={() => onGo("task")}/>)}
        {qs.length > 12 && <button className="link" type="button" onClick={onProblems}>Ещё {qs.length - 12}</button>}
      </section>
    </div>
  </div>;
}

function Problem({x, onOpenStep, onTask}) {
  return <button className={"prob " + (x.kind === "recheck" ? "recheck" : "q")} type="button"
    onClick={() => x.part ? onOpenStep(x.part, x.step, x.field) : onTask()}>
    <span className="pic" aria-hidden="true"/>
    <span className="pw"><small>{x.part_title}{x.step ? ` · этап ${x.step}, ${x.step_title.toLowerCase()}` : ""}</small>
      <b>{x.label}</b><span>{x.text}</span></span>
    <Icon name="chev"/>
  </button>;
}

export function ProblemsView({ov, onOpenStep, onTask}) {
  const groups = [];
  for (const x of ov.problems) {
    const key = x.step ? `Этап ${x.step}. ${STEPS8[x.step - 1]}` : "Проект";
    let g = groups.find(y => y.key === key);
    if (!g) groups.push(g = {key, list: []});
    g.list.push(x);
  }
  groups.sort((a, b) => (a.key === "Проект" ? -1 : b.key === "Проект" ? 1 : a.key.localeCompare(b.key, "ru", {numeric: true})));
  return <div className="page">
    {ov.problems.length === 0 && <section className="card"><p className="ok-msg">{noOpenProblemsText(ov.stats)}</p></section>}
    {groups.map(g => <section className="card qcard" key={g.key}>
      <h3>{g.key} <span className="count">{g.list.length}</span></h3>
      {g.list.slice(0, 200).map((x, i) => <Problem key={i} x={x} onOpenStep={onOpenStep} onTask={onTask}/>)}
    </section>)}
  </div>;
}

export function TaskView({ov, onSaveBatch, toast, trackSave, setDirty}) {
  const onDirty = useCallback(dirty => setDirty("task:batch", dirty), [setDirty]);
  const batch = useDraftInput(ov.params.batch ?? "", onDirty);
  const [error, setError] = useState("");
  const save = () => {
    const parsed = readNumberEntry(batch.current(), {integer: true, positive: true});
    if (!parsed.ok || parsed.value > 100000) {
      setError("Партия — целое число от 1 до 100 000.");
      return;
    }
    const v = parsed.value;
    setError("");
    batch.submit(commit => trackSave(async () => {
      try {
        if (await onSaveBatch(v)) {
          commit(v ?? "");
          toast(v == null ? "Размер партии удалён. Без него Тшт-к не рассчитывается." : "Размер партии сохранён. Тшт-к пересчитан.");
        }
      } catch (e) { setError(e.message); }
    }));
  };
  return <div className="page">
    <div className="part-head"><h1>Техническое задание</h1><span className="sub">{ov.task.file}</span></div>
    <h2 className="section-title">Параметры проекта</h2>
    <dl className="kv">
      <dt>Тип производства</dt><dd>{ov.task.production || "не прочитан"} <span className="was">из ТЗ</span></dd>
      <dt>Коэффициент загрузки</dt><dd className="mono">{fmt(ov.task.load_factor) || "—"} <span className="was">из ТЗ</span></dd>
      <dt><label htmlFor="batch">Размер партии, шт</label></dt>
      <dd style={{display: "flex", gap: 8, alignItems: "center", flexWrap: "wrap"}}>
        <input id="batch" className={"inp num" + (batch.value === "" ? " empty" : "")} style={{maxWidth: 140}}
          value={batch.value} placeholder="не задан" inputMode="numeric"
          aria-invalid={error ? true : undefined} aria-describedby={error ? "batch-error" : undefined}
          onChange={e => { setError(""); batch.edit(e.target.value); }} onBlur={save}
          onKeyDown={e => {
            if (e.key === "Enter") e.currentTarget.blur();
            if (e.key === "Escape") { setError(""); batch.edit(batch.committed()); }
          }}/>
        {error && <span id="batch-error" className="reason" role="alert">{error}</span>}
        {batch.saving && <span className="reason" role="status">Сохраняю размер партии…</span>}
        {batch.dirty && !batch.saving && <button className="btn small" type="button" onClick={save}>Сохранить размер партии</button>}
        <span className="reason">В ТЗ не указан. Нужен только для Тшт-к = Тшт + Тпз / партия.</span></dd>
    </dl>
    <h2 className="section-title">Текст ТЗ</h2>
    <div className="paras">{ov.task.paragraphs.length ? ov.task.paragraphs.map((p, i) => <p key={i}>{p}</p>) : <p>Текст ТЗ не прочитан.</p>}</div>
  </div>;
}

export function ReleaseView({ov}) {
  const draft = ov.stats.release_draft ?? (ov.problems.length > 0 || ov.stats.confirmed_ops < ov.stats.ops);
  const missingRoutes = ov.parts.filter(p => p.ops === 0);
  const base = `${API}/ws/projects/${ov.project.id}`;
  return <div className="page">
    <div className="part-head"><h1>Выпуск документов</h1></div>
    {draft && <div className="note warn" style={{marginBottom: 16}}><b>Черновик.</b> Не всё сверено: вопросов в разделе «Вопросы» — {ov.problems.length}, операций с подтверждёнными Тшт и Тпз —
      {" "}{ov.stats.confirmed_ops} из {ov.stats.ops} добавленных. Этапов сверено: {ov.stats.steps_confirmed} из {ov.stats.steps_total}.
      {missingRoutes.length > 0 && <p>Детали без операций ({missingRoutes.length}): {missingRoutes.map(p => p.title).join(", ")}.</p>}
      Документы выгрузятся с пометкой «Черновик, требует проверки технологом».</div>}
    <section className="action">
      <div><h2>Сводная таблица Тшт и Тпз</h2><p className="what">Все детали и операции: То, Тв, а, Тшт, Тпз, Тшт-к и статус сверки. Прямой ответ на цель ТЗ.</p></div>
      <div className="btns"><a className="btn primary big" href={`${base}/export/summary.xlsx`} download><Icon name="out"/>Скачать сводную XLSX</a></div>
    </section>
    <h2 className="section-title">XLSX по деталям</h2>
    <div className="cards release-cards">{ov.parts.map(p => <div className="pcard" key={p.id}>
      <span className="t">{p.title}<small>сверено {p.done} из 8 · {p.ops === 0 ? "нет операций" : "с нормами " + (p.confirmed_ops ?? 0) + " из " + (p.ops ?? 0)}</small></span>
      <a className="btn export-secondary" href={`${base}/parts/${p.id}/export.xlsx`} download><Icon name="out"/>Скачать XLSX</a>
    </div>)}</div>
    <h2 className="section-title">Запланированные документы</h2>
    <div className="note">Маршрутная карта по ГОСТ 3.1118 и пояснительная записка запланированы, но в этой версии их нет.</div>
  </div>;
}

export function NormsView() {
  const [cat, setCat] = useState(null);
  useEffect(() => { get("/api/reference/turning/example").then(setCat).catch(() => setCat({})); }, []);
  return <div className="page">
    <div className="part-head"><h1>Справочные таблицы</h1></div>
    <div className="note warn"><b>Нормативные числа берутся только из внесённых таблиц.</b> Таблиц припусков, режимов резания, вспомогательного времени и Тпз
      для фрезерования, сверления, расточки, шлифования и резьбы в программе пока нет: справочник Горбацевича (djvu) не читается автоматически,
      таблицы нужно вносить вручную со ссылкой на страницу. Поэтому такие поля в шагах остаются пустыми с причиной.</div>
    <h2 className="section-title">Что уже есть</h2>
    <dl className="kv">
      <dt>Формулы</dt><dd>n = 1000·V / (π·D); То = L·i / (n·S); Тшт = (То + Тв)·(1 + а/100); Тшт-к = Тшт + Тпз / партия</dd>
      <dt>Открытые нормативы</dt><dd>Перечень Минтруда, постановление № 6 от 21.01.2000: размеченные позиции для токарной обработки и контрольный пример §1.6
        (Тшт 93,86 мин, Тпз 17 мин, Тшт-к 97,26 мин при партии 5). Это не карты конкретного завода.</dd>
      <dt>Сверка формул</dt><dd>Sandvik Coromant: формулы точения в метрических единицах.</dd>
    </dl>
    {cat && cat.result && <p className="was" style={{marginTop: 12}}>Контрольный пример загружается из программы: модуль открытых нормативов доступен.</p>}
  </div>;
}

export function DrawingView({tab, pid, warnings, onBack}) {
  const url = (pid ? `${API}/ws/projects/${pid}/files/${tab.part}` : `${API}/source/${tab.part}`) + `#page=${tab.page || 1}`;
  return <div className="pdf">
    <div className="bar">{onBack && <button className="btn small" type="button" onClick={onBack}><Icon name="back"/>Вернуться</button>}<Icon name="pdf"/><span>{tab.file}{tab.page ? ` · лист ${tab.page}` : ""}</span>{tab.excerpt && <span className="was">«{tab.excerpt}»</span>}
      <span className="spacer"/><a href={url} target="_blank" rel="noreferrer">Открыть в новой вкладке</a></div>
    <FileWarnings warnings={warningsForFile(warnings, tab.file)}/>
    <iframe title={"Чертёж " + tab.file} src={url}/>
  </div>;
}

export function Palette({items, onClose}) {
  const [q, setQ] = useState("");
  const [i, setI] = useState(0);
  const list = items.filter(x => x.label.toLowerCase().includes(q.toLowerCase())).slice(0, 40);
  useEffect(() => setI(0), [q]);
  const run = x => { onClose(); x.do(); };
  return <div className="veil" onClick={onClose} role="dialog" aria-modal="true" aria-label="Палитра команд">
    <div className="palette" onClick={e => e.stopPropagation()}>
      <input autoFocus value={q} onChange={e => setQ(e.target.value)} placeholder="Что открыть или сделать? Например: Корпус 2 режимы"
        onKeyDown={e => {
          if (e.key === "ArrowDown") { e.preventDefault(); setI(v => Math.min(v + 1, list.length - 1)); }
          if (e.key === "ArrowUp") { e.preventDefault(); setI(v => Math.max(v - 1, 0)); }
          if (e.key === "Enter" && list[i]) run(list[i]);
          if (e.key === "Escape") onClose();
        }}/>
      <ul>{list.map((x, k) => <li key={x.label}><button type="button" className={k === i ? "on" : ""} onMouseEnter={() => setI(k)} onClick={() => run(x)}>
        <Icon name={x.icon || "arrow"}/>{x.label}{x.hint && <small>{x.hint}</small>}</button></li>)}
        {list.length === 0 && <li className="was" style={{padding: 12}}>Ничего не найдено</li>}</ul>
    </div>
  </div>;
}

export {Status};
