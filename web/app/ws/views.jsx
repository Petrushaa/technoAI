"use client";
import {useCallback, useEffect, useRef, useState} from "react";
import Icon, {Status} from "./icons";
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

function ProjectFileConfirm({file, onCancel, onConfirm}) {
  const box = useRef(null);
  const cancel = useRef(null);
  useEffect(() => {
    if (!box.current.open) box.current.showModal();
    cancel.current.focus();
  }, []);
  const close = action => { box.current.close(); action(); };
  const effect = file.role === "Чертёж" ? "Деталь по этому чертежу и все её шаги будут удалены."
    : file.role === "Каталог оборудования" ? "Справочник будет перечитан без этого файла; ручные правки в нём пропадут."
    : "Файл больше не будет учитываться в проекте.";
  return <dialog ref={box} className="card work-file-dialog" role="alertdialog"
    aria-labelledby="work-file-dialog-title" aria-describedby="work-file-dialog-description"
    onCancel={e => { e.preventDefault(); close(onCancel); }}
    onClick={e => {
      if (e.target !== e.currentTarget) return;
      const r = e.currentTarget.getBoundingClientRect();
      if (e.clientX < r.left || e.clientX > r.right || e.clientY < r.top || e.clientY > r.bottom) close(onCancel);
    }}>
    <h2 id="work-file-dialog-title">Убрать файл?</h2>
    <p id="work-file-dialog-description">«{file.name}». {effect}</p>
    <div className="work-file-dialog-actions">
      <button className="btn" type="button" ref={cancel} onClick={() => close(onCancel)}>Отмена</button>
      <button className="btn primary" type="button" onClick={() => close(onConfirm)}>Убрать</button>
    </div>
  </dialog>;
}

/** Файлы проекта: что программа распознала, добавить и убрать файлы. */
export function FilesView({ov, onChanged, onOpen, toast}) {
  const pid = ov.project.id;
  const path = `/api/ws/projects/${pid}/files`;
  const [data, setData] = useState(null);
  const [loadError, setLoadError] = useState("");
  const [actionError, setActionError] = useState("");
  const [loading, setLoading] = useState(true);
  const [ask, setAsk] = useState(null);
  const [busy, setBusy] = useState("");
  const request = useRef(0);
  const active = useRef(false);
  const removeTrigger = useRef(null);
  const actionAlert = useRef(null);
  const fileList = useRef(null);
  const load = useCallback(async () => {
    const version = ++request.current;
    setLoading(true);
    setLoadError("");
    try {
      const result = await get(path);
      if (version === request.current) setData(result);
    } catch (e) {
      if (version === request.current) setLoadError(e.message);
    } finally {
      if (version === request.current) setLoading(false);
    }
  }, [path]);
  useEffect(() => { void load(); return () => { request.current++; }; }, [load, ov.project.updated]);
  const run = async (label, fn) => {
    if (active.current || !data?.own) return;
    active.current = true;
    setBusy(label);
    setActionError("");
    try { await fn(); }
    catch (e) {
      setActionError(e.message);
      if (label === "remove") requestAnimationFrame(() => actionAlert.current?.focus());
    }
    finally { active.current = false; setBusy(""); }
  };
  const apply = result => {
    request.current++;
    setData(result);
    setLoading(false);
    setLoadError("");
    onChanged();
  };
  const add = files => run("upload", async () => {
    const r = await upload(path, files);
    apply(r);
    if (r.refused.length) setActionError(r.refused.map(x => `${x.name}: ${x.why}`).join(" "));
    if (r.saved.length) toast(`Загружено файлов: ${r.saved.length}. Черновики можно рассчитать на обзоре проекта.`);
  });
  const remove = file => run("remove", async () => {
    apply(await del(`${path}/${file.id}`));
    fileList.current?.focus();
  });
  const library = data?.files || [];
  return <div className="work-section work-files">
    <header className="work-section-head"><h1>Файлы проекта</h1>
      <p>TechnoAI предлагает роль файла. Проверьте, как он распознан.</p>
    </header>
    {data?.own && <section className="card work-panel" aria-labelledby="work-upload-title">
      <h2 id="work-upload-title">Добавить файлы</h2>
      <Drop onFiles={add} busy={!!busy} label="Перетащите файлы сюда" details="PDF, XLSX, DOCX, DOC, DJVU · до 24 МиБ на файл · до 40 файлов"/>
      {busy === "upload" && <p className="work-secondary" role="status">Загружаю и распознаю файлы…</p>}
      <p className="work-secondary">Чтобы заменить файл, загрузите файл с тем же именем.</p>
      <p className="work-secondary">{STOCK_UPLOAD_HINT}</p>
    </section>}
    {data && !data.own && <p className="note work-file-readonly"><b>Только чтение.</b> Этот проект использует общий комплект. Чтобы добавить или заменить файлы, создайте новый проект.</p>}
    {actionError && <p className="note warn work-feedback" role="alert" ref={actionAlert} tabIndex={-1}>{actionError}</p>}
    {loadError && <section className="card work-panel" aria-label="Ошибка загрузки списка">
      <p role="alert">Не удалось загрузить список файлов. {loadError}</p>
      <button className="btn work-secondary-button" type="button" disabled={!!busy} onClick={load}>Повторить</button>
    </section>}
    <FileWarnings warnings={data?.warnings}/>
    <section className="card work-panel work-file-index" aria-labelledby="work-file-count">
      <h2 id="work-file-count" tabIndex={-1} ref={fileList}>Файлы {data && <span className="count">{library.length}</span>}</h2>
      {loading && <p className="work-secondary" role="status">Читаю список файлов…</p>}
      {data && !loading && !loadError && library.length === 0 && <p className="work-secondary">Файлов пока нет.</p>}
      {library.length > 0 && <ul className="work-file-list" aria-label="Документы проекта">
        {library.map(f => <li key={f.id}>
          <div className="work-file-name">
            <Icon name={ROLE[f.role] || "file"}/>
            {/\.pdf$/i.test(f.name) ? <button className="link" type="button" data-pdf-return={f.id} onClick={e => onOpen(f, data.warnings, e.currentTarget)}>{f.name}</button> : <strong>{f.name}</strong>}
          </div>
          <div className="work-file-role">
            <strong>{f.role && !/^[a-z]+$/.test(f.role) ? f.role : "Вложение"}</strong>
            <small>{ROLE_HINT[f.role] || "Хранится справочно"}</small>
            {f.status && f.status !== "прочитан" && <span className="work-file-issue">{f.status}</span>}
          </div>
          <span className="work-file-size">{kb(f.size)}</span>
          {data.own && <button className="btn icon ghost work-file-remove" type="button" disabled={!!busy}
            aria-label={"Убрать " + f.name} onClick={e => { removeTrigger.current = e.currentTarget; setAsk(f); }}>
            <Icon name="trash"/></button>}
        </li>)}
      </ul>}
    </section>
    {ask && <ProjectFileConfirm file={ask}
      onCancel={() => { setAsk(null); removeTrigger.current?.focus(); }}
      onConfirm={() => { setAsk(null); void remove(ask); }}/>}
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

export function ProblemsView({ov, onOpenStep, onGo}) {
  const [visibleCounts, setVisibleCounts] = useState({});
  const groups = new Map();
  for (const q of ov.problems) {
    const key = q.step || 0;
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push(q);
  }
  const started = ov.parts.some(p => p.started);
  const done = ov.stats.steps_total > 0 && ov.stats.steps_confirmed === ov.stats.steps_total;
  const emptyText = !started && ov.parts.length ? "Черновики ещё не посчитаны. Вопросы по деталям появятся после расчёта."
    : done && ov.problems.length === 0 ? "Все этапы сверены. Открытых вопросов нет."
    : noOpenProblemsText(ov.stats);
  const open = q => q.part ? onOpenStep(q.part, q.step, q.field)
    : q.field === "files" ? onGo("files") : onGo("task", q.field === "batch" ? "batch" : null);
  const action = q => q.part ? q.field ? "К полю" : q.step === 2 ? "К маршруту" : "Открыть этап"
    : q.field === "files" ? "К файлам" : q.field === "batch" ? "Задать партию" : "Открыть ТЗ";
  return <div className="work-section work-questions">
    <header className="work-section-head"><h1>Вопросы по проекту</h1>
      <p>{ov.problems.length ? `${ov.problems.length} ${plural(ov.problems.length, "открытый вопрос", "открытых вопроса", "открытых вопросов")}. Откройте нужное поле, чтобы проверить данные.` : emptyText}</p>
    </header>
    {!started && ov.parts.length > 0 && ov.problems.length > 0 && <div className="note work-before-calc">
      <span>{emptyText}</span><button className="link" type="button" onClick={() => onGo("overview")}>К обзору проекта</button>
    </div>}
    {[...groups.keys()].sort((a, b) => a - b).map(n => {
      const list = groups.get(n);
      const limit = visibleCounts[n] || 12;
      return <section className="card work-panel" key={n} aria-labelledby={"work-question-group-" + n}>
        <h2 id={"work-question-group-" + n}>{n ? `Этап ${n}. ${STEPS8[n - 1]}` : "Параметры проекта"} <span className="count">{list.length}</span></h2>
        <ul className="work-question-list">
          {list.slice(0, limit).map((q, i) => <li key={i}>
            <div className="work-question-context">
              <small className={"work-issue-kind " + q.kind}>{q.kind === "recheck" ? "Повторная сверка" : q.part ? "Нужны данные" : "Проект"}
                {q.part && <span> · {q.part_title}</span>}</small>
              <strong>{q.label || "Проверьте данные операции"}</strong>
              <p>{q.field === "batch" && !q.part ? "Без размера партии не считается Тшт-к. Черновики можно рассчитать." : q.text}</p>
            </div>
            <button type="button" className="btn work-secondary-button"
              aria-label={q.part ? action(q) + ": " + (q.label || q.step_title) + " · " + q.part_title : undefined} onClick={() => open(q)}>
              {action(q)}<Icon name="chev"/>
            </button>
          </li>)}
        </ul>
        {list.length > limit && <button className="link work-more" type="button"
          onClick={() => setVisibleCounts(prev => ({...prev, [n]: limit + 12}))}>Показать ещё</button>}
      </section>;
    })}
    {ov.problems.length === 0 && <section className="card work-panel">
      <h2>{done ? "Сверка завершена" : started ? "Нет открытых вопросов" : ov.parts.length ? "Расчёт ещё не запускали" : "Нужны чертежи"}</h2>
      <button className="btn work-secondary-button" type="button" onClick={() => onGo(ov.parts.length ? "overview" : "files")}>
        {ov.parts.length ? "К обзору проекта" : "К файлам проекта"}
      </button>
    </section>}
  </div>;
}

export function TaskView({ov, onSaveBatch, toast, trackSave, setDirty, focusBatch, onFiles}) {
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
  return <div className="work-section work-task">
    <header className="work-section-head"><h1>Техническое задание</h1>
      <p>{ov.task.file ? <>Источник: <span>{ov.task.file}</span> <button className="link" type="button" onClick={onFiles}>Файлы проекта</button></>
        : "Файл технического задания не распознан. Параметры, которых нет в ТЗ, остаются незаполненными."}</p>
    </header>
    <section className="card work-panel" aria-labelledby="work-task-params">
      <h2 id="work-task-params">Параметры проекта</h2>
      <dl className="work-task-params">
        <div><dt>Тип производства</dt><dd>{ov.task.production || "Не указан в ТЗ"}</dd></div>
        <div><dt>Коэффициент загрузки</dt><dd className="mono">{fmt(ov.task.load_factor) || "Не указан в ТЗ"}</dd></div>
      </dl>
      <div className="work-batch">
        <label htmlFor="batch">Размер партии</label>
        <div className="work-batch-controls">
          <input id="batch" ref={batchControl} className={"inp num" + (batch.value === "" ? " empty" : "")}
            value={batch.value} placeholder="Не задан" inputMode="numeric"
            aria-invalid={error ? true : undefined} aria-describedby={error ? "batch-unit batch-hint batch-error" : "batch-unit batch-hint"}
            onChange={e => { setError(""); batch.edit(e.target.value); }} onBlur={save}
            onKeyDown={e => {
              if (e.key === "Enter") e.currentTarget.blur();
              if (e.key === "Escape") { setError(""); batch.edit(batch.committed()); }
            }}/>
          <span id="batch-unit">шт.</span>
          {batch.saving && <span className="work-secondary" role="status">Сохраняю размер партии…</span>}
          {batch.dirty && !batch.saving && <button className="btn work-secondary-button" type="button" onClick={save}>Сохранить размер партии</button>}
        </div>
        <p id="batch-hint" className="work-secondary">Партия нужна для Тшт-к = Тшт + Тпз / партия. Тшт и Тпз считаются и без неё.</p>
        {error && <p id="batch-error" className="work-feedback" role="alert">{error}</p>}
      </div>
    </section>
    <section className="card work-panel" aria-labelledby="work-task-text">
      <h2 id="work-task-text">Текст ТЗ</h2>
      {ov.task.paragraphs.length ? <div className="work-task-text">{ov.task.paragraphs.map((p, i) => <p key={i}>{p}</p>)}</div>
        : <p className="work-secondary">Текст ТЗ не прочитан.</p>}
    </section>
  </div>;
}

export function ReleaseView({ov, onProblems}) {
  const draft = ov.stats.release_draft ?? (ov.problems.length > 0 || ov.stats.confirmed_ops < ov.stats.ops);
  const missingRoutes = ov.parts.filter(p => p.ops === 0);
  const base = `${API}/ws/projects/${ov.project.id}`;
  return <div className="work-section work-release">
    <header className="work-section-head">
      <h1>Выпуск документов</h1>
      <p>Проверьте готовность проекта и скачайте сводную или отдельную деталь.</p>
    </header>
    <section className="card work-panel release-main" aria-labelledby="release-summary">
      <div className="release-status">
        <h2 id="release-summary">Сводная таблица Тшт и Тпз</h2>
        <span className={"st " + (draft ? "questions" : "confirmed")}><i aria-hidden="true"/>{draft ? "Черновик" : "Сверено технологом"}</span>
      </div>
      <p className="work-secondary">Все детали и операции: То, Тв, а, Тшт, Тпз, Тшт-к и статус сверки.</p>
      <dl className="release-stats">
        <div><dt>Этапы сверены</dt><dd>{ov.stats.steps_confirmed} из {ov.stats.steps_total}</dd></div>
        <div><dt>Операции с подтверждёнными Тшт и Тпз</dt><dd>{ov.stats.confirmed_ops} из {ov.stats.ops}</dd></div>
        <div><dt>Вопросы по проекту</dt><dd>{ov.problems.length}</dd></div>
      </dl>
      {draft && <div className="release-draft">
        <p><strong>Документы требуют проверки технологом.</strong> В XLSX будет пометка «Черновик».</p>
        {missingRoutes.length > 0 && <p>Детали без операций ({missingRoutes.length}): {missingRoutes.map(p => p.title).join(", ")}.</p>}
        {ov.problems.length > 0 && <button className="btn work-secondary-button" type="button" onClick={onProblems}>Открыть вопросы</button>}
      </div>}
      <a className="btn primary big" href={`${base}/export/summary.xlsx`} download><Icon name="out"/>Скачать сводную XLSX</a>
    </section>
    <section className="card work-panel" aria-labelledby="release-parts">
      <h2 id="release-parts">XLSX по деталям</h2>
      {ov.parts.length ? <ul className="release-part-list">{ov.parts.map(p => <li key={p.id}>
        <div><strong>{p.title}</strong><p className="work-secondary">Сверено {p.done} из 8 · {p.ops === 0 ? "нет операций" : "с нормами " + (p.confirmed_ops ?? 0) + " из " + (p.ops ?? 0)}</p></div>
        <a className="btn work-secondary-button" aria-label={"Скачать XLSX: " + p.title} href={`${base}/parts/${p.id}/export.xlsx`} download><Icon name="out"/>Скачать XLSX</a>
      </li>)}</ul> : <p className="work-secondary">Пока нет деталей для отдельной выгрузки.</p>}
    </section>
    <p className="work-secondary">Маршрутная карта по ГОСТ 3.1118 и пояснительная записка пока недоступны.</p>
  </div>;
}

export function NormsView() {
  const [check, setCheck] = useState({loading: true});
  const pending = useRef(0);
  const load = async () => {
    const request = ++pending.current;
    setCheck({loading: true});
    try {
      const cat = await get("/api/reference/turning/example");
      if (request === pending.current) setCheck({available: Number.isFinite(cat?.t_unit_min) && Number.isFinite(cat?.t_unit_calc_min)});
    } catch (e) {
      if (request === pending.current) setCheck({error: e.message});
    }
  };
  useEffect(() => { load(); return () => { ++pending.current; }; }, []);
  return <div className="work-section work-reference">
    <header className="work-section-head">
      <h1>Справочные таблицы</h1>
      <p>Какие нормативы используются в расчёте и где цифры нужно сверять с источником.</p>
    </header>
    <section className="card work-panel" aria-labelledby="reference-coverage">
      <h2 id="reference-coverage">Покрытие нормативов</h2>
      <p>TechnoAI берёт числа только из внесённых таблиц. Для точения доступна часть открытых нормативов.</p>
      <div className="reference-note">Таблиц припусков, режимов резания, вспомогательного времени и Тпз для фрезерования, сверления, расточки, шлифования и резьбы пока нет. Справочник Горбацевича (DJVU) не читается автоматически. Таблицы нужно внести вручную со ссылкой на страницу, а пока соответствующие поля остаются пустыми с объяснением причины.</div>
    </section>
    <section className="card work-panel" aria-labelledby="reference-formulas">
      <h2 id="reference-formulas">Формулы</h2>
      <dl className="reference-formulas">
        <div><dt>Частота вращения</dt><dd>n = 1000·V / (π·D)</dd></div>
        <div><dt>Основное время</dt><dd>То = L·i / (n·S)</dd></div>
        <div><dt>Штучное время</dt><dd>Тшт = (То + Тв)·(1 + а/100)</dd></div>
        <div><dt>Штучно-калькуляционное время</dt><dd>Тшт-к = Тшт + Тпз / партия</dd></div>
      </dl>
    </section>
    <section className="card work-panel" aria-labelledby="reference-sources">
      <h2 id="reference-sources">Источники и проверка</h2>
      <ul className="reference-sources">
        <li><strong>Минтруд, постановление № 6 от 21.01.2000</strong><p className="work-secondary">Размеченные позиции для точения и контрольный пример §1.6: Тшт 93,86 мин, Тпз 17 мин, Тшт-к 97,26 мин при партии 5. Это не карты конкретного завода.</p></li>
        <li><strong>Sandvik Coromant</strong><p className="work-secondary">Формулы точения в метрических единицах.</p></li>
      </ul>
      {check.loading ? <p className="work-secondary" role="status">Загружаю контрольный пример…</p>
        : check.error ? <div className="reference-check-error"><p className="work-feedback" role="alert">Не удалось загрузить контрольный пример. {check.error}</p>
          <button className="btn work-secondary-button" type="button" onClick={load}>Повторить</button></div>
        : <p className="work-secondary" role="status">{check.available ? "Контрольный пример доступен в программе." : "В программе нет контрольного примера."}</p>}
    </section>
  </div>;
}

export function DrawingView({tab, pid, warnings, onBack}) {
  const page = tab.page || 1;
  const url = (pid ? `${API}/ws/projects/${pid}/files/${tab.part}` : `${API}/source/${tab.part}`) + `#page=${page}`;
  const title = useRef(null);
  useEffect(() => { title.current?.focus({preventScroll: true}); }, [tab.part, page]);
  return <div className="pdf work-pdf">
    <header className="pdf-toolbar">
      {onBack && <button className="btn pdf-back" type="button" onClick={onBack}><Icon name="back"/>Вернуться</button>}
      <div className="pdf-title">
        <div><Icon name="pdf"/><h1 ref={title} tabIndex={-1}>{tab.file}</h1></div>
        <span className="work-secondary">Лист {page}</span>
      </div>
      <a className="btn pdf-open" href={url} target="_blank" rel="noreferrer"><Icon name="out"/>Открыть в новой вкладке</a>
      {tab.excerpt && <p className="work-secondary pdf-excerpt">«{tab.excerpt}»</p>}
    </header>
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
