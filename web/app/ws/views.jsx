"use client";
import {useCallback, useEffect, useRef, useState} from "react";
import Icon, {Status} from "./icons";
import {Confirm} from "./plant";
import {API, get, del, upload, fmt, kb, ACCEPT, STEP_HINT} from "../api.mjs";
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
export function Drop({onFiles, busy, big, label = "Перетащите сюда файлы заказа или выберите их",
  details = "Чертежи PDF, каталог оборудования PDF, склад XLSX, ТЗ DOCX. До 24 МБ на файл"}) {
  const input = useRef(null);
  const [over, setOver] = useState(false);
  const pick = list => { const files = [...(list || [])]; if (files.length) onFiles(files); };
  return <div className={"drop" + (big ? " big" : "") + (over ? " over" : "") + (busy ? " busy" : "")}
    onDragOver={e => { e.preventDefault(); setOver(true); }} onDragLeave={() => setOver(false)}
    onDrop={e => { e.preventDefault(); setOver(false); if (!busy) pick(e.dataTransfer.files); }}>
    <Icon name="up"/>
    <div><b>{label}</b><span className="was">{details}</span></div>
    <button className="btn" type="button" disabled={busy} onClick={() => input.current?.click()}>Выбрать файлы</button>
    <input ref={input} type="file" multiple accept={ACCEPT} hidden onChange={e => { pick(e.target.files); e.target.value = ""; }}/>
  </div>;
}

const STEPS8 = ["Тип заготовки", "Предварительный маршрут", "Оборудование", "Припуски на поверхности", "Режущий инструмент",
  "Режимы резания по переходам", "Окончательный маршрут", "Норма времени Тшт и Тпз"];

const FORMATS = [
  ["PDF", "Чертежи и каталог оборудования. Скан чертежа можно распознать после загрузки."],
  ["XLSX", STOCK_UPLOAD_HINT],
  ["DOCX", "Техническое задание."],
  ["DOC, DJVU", "Сохраняются в проекте как вложения."],
];

function StartArchiveDialog({project, onCancel, onConfirm}) {
  const box = useRef(null);
  const cancel = useRef(null);
  useEffect(() => {
    if (!box.current.open) box.current.showModal();
    cancel.current.focus();
  }, []);
  const close = action => { box.current.close(); action(); };
  return <dialog ref={box} className="card start-archive-dialog" role="alertdialog"
    aria-labelledby="start-archive-title" aria-describedby="start-archive-description"
    onCancel={e => { e.preventDefault(); close(onCancel); }}>
    <h2 id="start-archive-title">Убрать проект в корзину?</h2>
    <p id="start-archive-description">«{project.name}» исчезнет из списка. Файлы и расчёты сохранятся, проект можно восстановить.</p>
    <div className="start-archive-actions">
      <button className="btn" type="button" ref={cancel} onClick={() => close(onCancel)}>Отмена</button>
      <button className="btn primary" type="button" onClick={() => close(onConfirm)}>Да, убрать в корзину</button>
    </div>
  </dialog>;
}

export function StartView({projects, projectsStatus, onReloadProjects, onCreate, onCreateFromFiles, onOpen, onArchive, onRestore, toast}) {
  const [name, setName] = useState("Новый заказ");
  const [files, setFiles] = useState([]);
  const [kit, setKit] = useState(null);
  const [deleteTarget, setDeleteTarget] = useState(null);
  const [trash, setTrash] = useState(null);
  const [allProjects, setAllProjects] = useState(false);
  const [busy, setBusy] = useState("");
  const [uploadError, setUploadError] = useState("");
  const active = useRef(false);
  const projectsPanel = useRef(null);
  const archiveTrigger = useRef(null);
  const loadTrash = async () => setTrash(await get("/api/ws/project-trash"));
  useEffect(() => { get("/api/project").then(setKit).catch(() => setKit({files: []})); }, []);
  const kitDrawings = (kit?.files || []).filter(f => f.role === "Чертёж").length;
  const add = list => {
    if (active.current) return;
    setUploadError("");
    const next = new Map(list.map(f => [f.name, f]));
    setFiles(old => [...old.filter(o => !next.has(o.name)), ...next.values()]);
  };
  const remove = file => {
    if (active.current) return;
    setUploadError("");
    setFiles(old => old.filter(f => f !== file));
  };
  const run = async (label, fn) => {
    if (active.current) return;
    active.current = true;
    setBusy(label);
    if (label === "upload") setUploadError("");
    try { await fn(); }
    catch (e) { if (label === "upload") setUploadError(e.message); else toast(e.message, true); }
    finally { active.current = false; setBusy(""); }
  };
  const pdfs = files.filter(f => /\.pdf$/i.test(f.name)).length;
  const shownProjects = allProjects ? projects : projects.slice(0, 5);
  return <main className="start">
    <div className="start-grid">
      <section className="card start-order" aria-labelledby="start-order-title">
        <header className="start-order-head">
          <h1 id="start-order-title">Новый заказ</h1>
          <p>Добавьте документы. TechnoAI определит типы файлов, а расчёт этапов можно запустить в проекте.</p>
          <button className="btn ghost start-jump" type="button" aria-controls="start-projects" onClick={() => projectsPanel.current?.focus()}>
            К проектам<Icon name="down"/>
          </button>
        </header>
        <div className="start-upload">
          <Drop onFiles={add} busy={!!busy} big label="Перетащите файлы сюда" details="PDF, XLSX, DOCX, DOC, DJVU · до 24 МиБ на файл · до 40 файлов"/>
          {files.length > 0 && <ul className="start-picked" aria-label="Выбранные файлы">
            {files.map(f => <li key={f.name}>
              <Icon name={/\.pdf$/i.test(f.name) ? "pdf" : /\.xlsx$/i.test(f.name) ? "box" : "file"}/>
              <span className="start-file-name" title={f.name}>{f.name}</span><small>{kb(f.size)}</small>
              <button className="btn icon ghost" type="button" disabled={!!busy} aria-label={"Убрать " + f.name}
                onClick={() => remove(f)}><Icon name="x"/></button>
            </li>)}
          </ul>}
          {files.length > 0 && pdfs === 0 && <p className="note warn start-feedback">Среди файлов нет PDF. Чертежи можно добавить позже в разделе «Файлы проекта».</p>}
        </div>
        <div className="start-submit">
          <label htmlFor="pname">Название проекта</label>
          <div className="start-create">
            <input id="pname" className="inp" value={name} maxLength={120} disabled={!!busy} onChange={e => setName(e.target.value)}/>
            <button className="btn primary big" type="button" disabled={!!busy || files.length === 0}
              onClick={() => files.length > 0 && run("upload", () => onCreateFromFiles(name, files))}>
              {busy === "upload" ? <span className="spin" aria-hidden="true"/> : <Icon name="arrow"/>}
              {busy === "upload" ? "Создаю проект…" : "Создать проект"}
            </button>
          </div>
          {busy === "upload" && <p className="muted" role="status">Загружаю и распознаю файлы…</p>}
          {uploadError && <p className="note warn start-feedback" role="alert">{uploadError}</p>}
        </div>
        <div className="start-help">
          <details className="start-formats">
            <summary>Какие файлы подходят</summary>
            <dl>{FORMATS.map(([ext, text]) => <div key={ext}><dt>{ext}</dt><dd>{text}</dd></div>)}</dl>
          </details>
          {kitDrawings > 0 && <div className="start-kit">
            <span className="muted">Нет своих файлов?</span>
            <button className="link" type="button" disabled={!!busy} onClick={() => run("kit", () => onCreate("Комплект задания хакатона"))}>
              {busy === "kit" ? "Открываю комплект…" : "Открыть комплект задания"}
            </button>
          </div>}
        </div>
      </section>

      <section className="card start-projects" id="start-projects" aria-labelledby="start-projects-title" tabIndex={-1} ref={projectsPanel}>
        <header className="start-projects-head">
          <h2 id="start-projects-title">{allProjects ? "Все проекты" : "Недавние проекты"}</h2>
          {projects.length > 5 && <button className="link" type="button" aria-controls="start-project-list" aria-expanded={allProjects}
            onClick={() => setAllProjects(v => !v)}>{allProjects ? "Свернуть список" : "Все проекты"}</button>}
        </header>
        {projectsStatus === "loading" && <p className="muted" role="status">Загружаю проекты…</p>}
        {projectsStatus === "error" && <div className="start-list-feedback">
          <p className="muted" role="alert">Не удалось загрузить список проектов.</p>
          <button className="btn" type="button" disabled={!!busy} onClick={onReloadProjects}>Повторить</button>
        </div>}
        {projectsStatus === "ready" && projects.length === 0 && <p className="muted">Сохранённых проектов пока нет.</p>}
        <ul className="start-order-list" id="start-project-list">
          {shownProjects.map(p => <li className="project-list-row" key={p.id}>
            <button className="row-btn" type="button" disabled={!!busy} onClick={() => run("open", () => onOpen(p.id))}>
              <span className="tile"><Icon name="box"/></span>
              <span className="rt"><b title={p.name}>{p.name}</b><small>{new Date(p.updated).toLocaleString("ru", {dateStyle: "long", timeStyle: "short"})}</small></span>
              <Icon name="chev"/>
            </button>
            <button className="btn icon ghost danger project-delete" type="button" disabled={!!busy}
              aria-label={`Убрать в корзину проект «${p.name}»`} title="Убрать в корзину"
              onClick={e => { archiveTrigger.current = e.currentTarget; setDeleteTarget(p); }}>
              <Icon name="trash"/>
            </button>
          </li>)}
        </ul>
        <div className="start-trash">
          <button className="btn ghost" type="button" disabled={!!busy} aria-controls="start-trash-list" aria-expanded={trash !== null}
            onClick={() => trash === null ? run("trash", loadTrash) : setTrash(null)}>
            <Icon name="trash"/>{trash === null ? "Открыть корзину" : "Скрыть корзину"}
          </button>
          <div id="start-trash-list" hidden={trash === null}>
            {trash?.length === 0 && <p className="muted">Корзина пуста.</p>}
            {trash?.map(p => <div key={p.id} className="project-list-row">
              <span className="rt"><b title={p.name}>{p.name}</b></span>
              <button type="button" className="btn" disabled={!!busy} onClick={() => run("restore", async () => {
                await onRestore(p.id);
                await loadTrash();
              })}>Восстановить</button>
            </div>)}
          </div>
        </div>
      </section>
    </div>

    {deleteTarget && <StartArchiveDialog project={deleteTarget}
      onCancel={() => { setDeleteTarget(null); archiveTrigger.current?.focus(); }}
      onConfirm={() => {
        setDeleteTarget(null);
        void run("archive", async () => {
          await onArchive(deleteTarget.id);
          projectsPanel.current?.focus();
          if (trash !== null) await loadTrash();
        });
      }}/>}
  </main>;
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

function overviewStageStatus(step) {
  if (!step.total) return "Нет деталей";
  return `Сверено ${step.ok} из ${step.total}` + (step.state !== "confirmed" ? " · " + step.label : "") +
    (step.questions ? ` · вопросов: ${step.questions}` : "");
}

function OverviewStages({stages, n, onSelect}) {
  const [open, setOpen] = useState(false);
  const toggle = useRef(null);
  const close = () => {
    setOpen(false);
    if (toggle.current?.getClientRects().length) toggle.current.focus();
  };
  return <section className="card ov-stages" aria-labelledby="ov-stages-title"
    onKeyDown={e => { if (e.key === "Escape" && open && toggle.current?.getClientRects().length) { e.preventDefault(); close(); } }}>
    <h2 id="ov-stages-title">Этапы расчёта</h2>
    <button className="btn ov-stage-toggle" type="button" ref={toggle} aria-expanded={open} aria-controls="ov-stage-list"
      onClick={() => setOpen(v => !v)}>
      <span><strong>{n}/8 · {stages[n - 1].title}</strong><small>{overviewStageStatus(stages[n - 1])}</small></span><Icon name="down"/>
    </button>
    <ol className="ov-stage-list" id="ov-stage-list" data-open={open} aria-label="Этапы проекта">
      {stages.map(step => <li key={step.n}><button type="button" className={"ov-stage-choice " + step.state}
        aria-current={step.n === n ? "step" : undefined} data-overview-stage={step.n}
        onClick={() => { onSelect(step.n); close(); }}>
        <span className="ov-stage-no">{step.n}</span><strong>{step.title}</strong>
        <small>{overviewStageStatus(step)}</small>
      </button></li>)}
    </ol>
  </section>;
}

export function Overview({ov, onOpenStep, onRunAll, running, onProblems, onGo}) {
  const s = ov.stats;
  const hasParts = ov.parts.length > 0;
  const started = ov.parts.some(p => p.started);
  const stages = [1, 2, 3, 4, 5, 6, 7, 8].map(n => stageOf(ov, n));
  const [sel, setSel] = useState(() => (stages.find(x => x.state !== "confirmed") || stages[7]).n);
  const [questionLimit, setQuestionLimit] = useState(12);
  const st = stages[sel - 1];
  const qs = ov.problems.filter(x => x.step === sel);
  const attention = [...ov.problems.filter(x => !x.part), ...ov.problems.filter(x => x.part)].slice(0, 3);
  const openProblem = x => x.part ? onOpenStep(x.part, x.step, x.field)
    : x.field === "files" ? onGo("files") : onGo("task", x.field === "batch" ? "batch" : null);
  return <div className="overview">
    <section className="card ov-hero" aria-labelledby="ov-title">
      <div className="ov-identity">
        <p className="ov-eyebrow">Обзор проекта</p>
        <h1 id="ov-title">{ov.project.name}</h1>
        <dl className="ov-params">
          <div><dt>Тип производства</dt><dd>{ov.params.production || "Не указан"}</dd></div>
          <div><dt>Коэффициент загрузки</dt><dd>{fmt(ov.params.load_factor) || "Не указан"}</dd></div>
          <div><dt>Размер партии</dt><dd>{ov.params.batch || "Не задан"}</dd></div>
        </dl>
      </div>
      <div className="ov-run">
        {hasParts ? <>
          <div className="ov-progress">
            <span>Сверено этапов</span>
            <strong>{s.steps_confirmed} <small>из {s.steps_total}</small></strong>
            <progress value={s.steps_confirmed} max={s.steps_total} aria-label="Доля сверенных этапов"/>
          </div>
          <button className="btn primary ov-main-action" type="button" disabled={running} onClick={onRunAll}>
            {running ? <span className="spin" aria-hidden="true"/> : <Icon name={started ? "refresh" : "play"}/>}
            {running ? "Рассчитываю черновики…" : started ? "Пересчитать черновики" : "Рассчитать черновики по всем деталям"}
          </button>
          {running && <span className="sr" role="status">Идёт расчёт черновиков</span>}
        </> : <>
          <p>Пока нет деталей для расчёта.</p>
          <button className="btn primary ov-main-action" type="button" onClick={() => onGo("files")}><Icon name="up"/>Добавить чертежи</button>
        </>}
      </div>
    </section>
    {attention.length > 0 && <section className="card ov-attention" aria-labelledby="ov-attention-title">
      <div className="ov-section-head">
        <h2 id="ov-attention-title">Требует внимания</h2>
        <button className="link" type="button" onClick={onProblems}>Все вопросы</button>
      </div>
      <ul className="ov-attention-list">
        {attention.map((x, i) => <li key={i}>
          <div>
            <strong>{x.label}</strong>
            {x.part && <small>{x.part_title} · этап {x.step}</small>}
            <p>{x.field === "batch" && !x.part ? "Без размера партии не считается Тшт-к. Черновики можно рассчитать." : x.text}</p>
          </div>
          <button className="btn ghost" type="button" aria-label={x.part ? "К вопросу: " + x.label + " · " + x.part_title : undefined}
            onClick={() => openProblem(x)}>
            {x.part ? "К вопросу" : x.field === "files" ? "К файлам" : x.field === "batch" ? "Задать партию" : "Открыть ТЗ"}<Icon name="chev"/>
          </button>
        </li>)}
      </ul>
    </section>}
    <FileWarnings warnings={ov.warnings} onMore={() => onGo("files")}/>
    <OverviewStages stages={stages} n={sel} onSelect={n => { setSel(n); setQuestionLimit(12); }}/>
    <div className="ov-stage-body" aria-label="Детали и вопросы выбранного этапа">
      <section className="card ov-parts" aria-labelledby="ov-parts-title">
        <p className="ov-eyebrow">Этап {sel} из 8</p><h2 id="ov-parts-title">{st.title}</h2>
        <p className="ov-secondary">{STEP_HINT[sel]}</p>
        {!hasParts && <p className="ov-secondary">Чертежей пока нет.</p>}
        {hasParts && <ul className="ov-part-list" aria-label="Детали этапа">{ov.parts.map(p => {
          const x = p.steps.find(y => y.n === sel) || {state: "new"};
          const q = qs.filter(y => y.part === p.id).length || (x.state === "questions" ? x.questions : 0);
          return <li key={p.id}><button className="ov-part" type="button" onClick={() => onOpenStep(p.id, sel)}>
            <span className="tile"><Icon name={x.state === "confirmed" ? "check" : p.type === "casting" ? "box" : "s1"}/></span>
            <span className="ov-part-name"><strong>{p.title}</strong><small>{p.type_label} · сверено {p.done} из 8</small></span>
            <span className={"ov-part-state " + x.state}>{STATE_WORD[x.state]}{q ? ` · вопросов: ${q}` : ""}</span><Icon name="chev"/>
          </button></li>;
        })}</ul>}
      </section>
      <section className="card ov-questions" aria-labelledby="ov-questions-title">
        <div className="ov-section-head">
          <h2 id="ov-questions-title">Вопросы этапа {sel} <span className="count">{qs.length}</span></h2>
          {ov.problems.length > 0 && <button className="link" type="button" onClick={onProblems}>Все вопросы</button>}
        </div>
        {qs.length === 0 && <p className="ov-secondary">{!started ? "Вопросы появятся после расчёта." : st.state === "confirmed" ? "Этап сверен по всем деталям." : "По этому этапу вопросов нет. Откройте деталь для сверки."}</p>}
        <div className="ov-question-list">{qs.slice(0, questionLimit).map((x, i) => <Problem key={i} x={x} onOpenStep={onOpenStep} onTask={() => openProblem(x)}/>)}</div>
        {qs.length > questionLimit && <button className="link ov-show-more" type="button" onClick={() => setQuestionLimit(w => w + 12)}>Показать ещё</button>}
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

export function TaskView({ov, onSaveBatch, toast, trackSave, setDirty, focusBatch}) {
  const batchControl = useRef(null);
  useEffect(() => {
    if (!focusBatch) return;
    batchControl.current?.focus({preventScroll: true});
    batchControl.current?.scrollIntoView({block: "center"});
  }, [focusBatch]);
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
        <input id="batch" ref={batchControl} className={"inp num" + (batch.value === "" ? " empty" : "")} style={{maxWidth: 140}}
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
