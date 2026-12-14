"use client";
import {useCallback, useEffect, useMemo, useRef, useState} from "react";
import {createSaveQueue} from "./ws/save-queue.mjs";
import {createProjectSelection} from "./ws/project-selection.mjs";
import Icon from "./ws/icons";
import StepView from "./ws/step";
import {StockView, MachinesView} from "./ws/plant";
import {StartView, Overview, TaskView, ReleaseView, NormsView, DrawingView, Palette, FilesView, ProblemsView} from "./ws/views";
import {get, patch, post, upload, setProject} from "./api.mjs";

const LAST = "technoai-project";
const THEME = "technoai-theme";
const DELETE_KEY = id => "technoai-delete:" + id;
const saveDeleteKey = o => { try { if (o.delete_key) localStorage.setItem(DELETE_KEY(o.project.id), o.delete_key); } catch {} };

function useTheme() {
  const [pref, setPref] = useState("system");
  useEffect(() => { try { setPref(localStorage.getItem(THEME) || "system"); } catch {} }, []);
  useEffect(() => {
    const mq = matchMedia("(prefers-color-scheme: dark)");
    const apply = () => { document.documentElement.dataset.theme = pref === "dark" || (pref === "system" && mq.matches) ? "dark" : "light"; };
    apply();
    try { localStorage.setItem(THEME, pref); } catch {}
    mq.addEventListener("change", apply);
    return () => mq.removeEventListener("change", apply);
  }, [pref]);
  return [pref, setPref];
}

function ThemeSwitch({pref, setPref}) {
  return <span className="theme" role="group" aria-label="Тема оформления">
    {[["light", "Светлая"], ["dark", "Тёмная"], ["system", "Авто"]].map(([k, l]) =>
      <button key={k} type="button" className={pref === k ? "on" : ""} aria-pressed={pref === k} onClick={() => setPref(k)}>{l}</button>)}
  </span>;
}

function Brand() {
  return <div className="brand">
    <span className="mark" aria-hidden="true">T</span>
    <span><b>TechnoAI</b><small>рабочее место технолога</small></span>
  </div>;
}

const TITLES = {overview: "Обзор проекта", problems: "Вопросы по проекту", task: "Техническое задание", files: "Файлы проекта",
  machines: "Оборудование", stock: "Склад инструмента", norms: "Справочные таблицы", release: "Сводная Тшт и Тпз"};

function UnsavedDialog({onCancel, onDiscard}) {
  const box = useRef(null);
  useEffect(() => { if (!box.current.open) box.current.showModal(); }, []);
  const close = action => { box.current.close(); action(); };
  return <dialog ref={box} className="card ai-consent" aria-labelledby="unsaved-title"
    onCancel={e => { e.preventDefault(); close(onCancel); }}>
    <h3 id="unsaved-title">Изменения не сохранены</h3>
    <p>Останьтесь на этапе, чтобы повторить сохранение, или перейдите без этих изменений.</p>
    <div className="line ai-consent-actions">
      <button type="button" className="btn primary" autoFocus onClick={() => close(onCancel)}>Остаться</button>
      <button type="button" className="btn" onClick={() => close(onDiscard)}>Перейти без сохранения</button>
    </div>
  </dialog>;
}

export default function Page() {
  const [pref, setPref] = useTheme();
  const [projects, setProjects] = useState([]);
  const [ov, setOv] = useState(null);
  const pid = ov?.project.id;
  const selection = useRef(null);
  if (!selection.current) selection.current = createProjectSelection();
  const [agentInfo, setAgentInfo] = useState(null);
  useEffect(() => { get("/api/ws/agent").then(setAgentInfo).catch(() => setAgentInfo({configured: false})); }, []);
  const [view, setView] = useState(null);
  const [palette, setPalette] = useState(false);
  const [toastMsg, setToast] = useState(null);
  const [running, setRunning] = useState(false);
  const batchRunning = useRef(false);
  const [calculationVersion, setCalculationVersion] = useState(0);
  const [focus, setFocus] = useState(null);
  const [sideOpen, setSideOpen] = useState(false);
  const [ready, setReady] = useState(false);
  const dirty = useRef(new Set());
  const saveQueue = useRef(null);
  if (!saveQueue.current) saveQueue.current = createSaveQueue();
  const [pendingNav, setPendingNav] = useState(null);
  const [draftEpoch, setDraftEpoch] = useState(0);
  const transitionId = useRef(0);
  const trackSave = useCallback(fn => saveQueue.current.add(fn), []);
  const hasDirty = useCallback(() => dirty.current.size > 0, []);
  const [dirtyCount, setDirtyCount] = useState(0);

  const toast = useCallback((text, err = false) => {
    setToast({text, err});
    clearTimeout(toast.t);
    toast.t = setTimeout(() => setToast(null), err ? 6000 : 3200);
  }, []);
  const setDirty = useCallback((id, on) => {
    if (on) dirty.current.add(id); else dirty.current.delete(id);
    setDirtyCount(dirty.current.size);
  }, []);
  useEffect(() => {
    const h = e => { if (dirty.current.size) { e.preventDefault(); e.returnValue = ""; } };
    addEventListener("beforeunload", h);
    return () => removeEventListener("beforeunload", h);
  }, []);

  const refresh = useCallback(async () => {
    try { return await selection.current.update(pid, id => get(`/api/ws/projects/${id}`), setOv); }
    catch (e) { toast(e.message, true); return false; }
  }, [pid, toast]);

  const openProject = useCallback(async id => {
    try {
      return await selection.current.open(id, key => get(`/api/ws/projects/${key}`), snapshot => {
        setProject(snapshot.project.id);
        try { localStorage.setItem(LAST, snapshot.project.id); } catch {}
        setOv(snapshot);
        setView({type: "overview"});
      });
    } catch (e) { toast(e.message, true); return false; }
  }, [toast]);

  useEffect(() => {
    const waitApi = async () => {
      for (let i = 0; i < 60; i++) {
        try { await get("/api/health"); return; } catch { await new Promise(r => setTimeout(r, 1000)); }
      }
    };
    waitApi().then(() => get("/api/ws/projects")).then(list => {
      setProjects(list);
      let last = null;
      try { last = localStorage.getItem(LAST); } catch {}
      if (last && list.some(p => p.id === last)) return openProject(last);
    }).catch(e => toast(e.message, true)).finally(() => setReady(true));
  }, [openProject, toast]);

  /** Переход между экранами. Несохранённые правки не теряем молча. */
  const go = useCallback(async (v, then) => {
    const id = ++transitionId.current;
    await saveQueue.current.idle();
    if (id !== transitionId.current) return;
    const commit = (discard = false) => {
      if (id !== transitionId.current) return;
      if (discard) {
        dirty.current.clear(); setDirtyCount(0);
        // Selecting an already open section otherwise reuses its local draft.
        setDraftEpoch(epoch => epoch + 1);
      }
      setView(v); setSideOpen(false); then?.();
    };
    if (dirty.current.size) setPendingNav(() => () => commit(true));
    else commit();
  }, []);

  const leaveProject = () => go(null, () => {
    selection.current.clear();
    setOv(null); setProject(null);
    try { localStorage.removeItem(LAST); } catch {}
    get("/api/ws/projects").then(setProjects).catch(e => toast(e.message, true));
  });
  const archiveProject = async id => {
    await post(`/api/ws/projects/${encodeURIComponent(id)}/archive`, {confirmed: true});
    setProjects(list => list.filter(p => p.id !== id));
    try { if (localStorage.getItem(LAST) === id) localStorage.removeItem(LAST); } catch {}
    toast("Проект в корзине. Его можно восстановить.");
  };
  const restoreProject = async id => {
    await post(`/api/ws/projects/${encodeURIComponent(id)}/restore`, {confirmed: true});
    setProjects(await get("/api/ws/projects"));
    toast("Проект восстановлен.");
  };
  const createProject = async name => {
    const o = await post("/api/ws/projects", {name});
    saveDeleteKey(o);
    setProjects(await get("/api/ws/projects"));
    if (!await openProject(o.project.id)) return;
    toast("Проект создан. Нажмите «Рассчитать черновики по всем деталям».");
  };
  const createFromFiles = async (name, files) => {
    const o = await upload("/api/ws/projects/upload", files, {name});
    saveDeleteKey(o);
    setProjects(await get("/api/ws/projects"));
    if (!await openProject(o.project.id)) return;
    const refused = o.upload.refused.map(x => `${x.name}: ${x.why}`).join(" ");
    toast(o.parts.length ? `Распознано деталей: ${o.parts.length}. Нажмите «Рассчитать черновики по всем деталям».${refused ? " Не взяты: " + refused : ""}`
      : "Чертежей среди файлов не нашлось. Добавьте PDF в разделе «Файлы проекта». " + refused, !o.parts.length || !!refused);
    if (!o.parts.length) setView({type: "files"});
  };

  const openStep = (part, n, field = null) => go({type: "step", part, n}, () => setFocus(field));
  const openPart = p => openStep(p.id, (p.steps.find(x => x.state !== "confirmed") || p.steps[7]).n);
  const openSource = s => {
    if (s.shared_catalog) {
      window.open("/backend/plant/shared-equipment.pdf#page=" + (Number(s.page) || 1), "_blank", "noopener");
      return;
    }
    const f = ov?.files.find(x => x.name === s.file);
    const id = s.file_id || f?.id;
    if (!id) { toast("Файл источника не найден в проекте.", true); return; }
    go({type: "drawing", part: id, file: s.file, page: s.page || 1, excerpt: s.excerpt, warnings: s.warnings, back: view});
  };
  const runAll = async () => {
    if (batchRunning.current || !pid) return;
    batchRunning.current = true;
    setRunning(true);
    try {
      await trackSave(async () => {
        if (hasDirty()) {
          toast("Сначала сохраните или исправьте изменения на открытом этапе.", true);
          return;
        }
        const updated = await selection.current.update(pid, id => post(`/api/ws/projects/${id}/run`), setOv, {mutation: true});
        if (!updated) return;
        setCalculationVersion(v => v + 1);
        toast("Черновики обновлены. Сверьте этапы и ответьте на вопросы.");
      });
    } catch (e) { toast(e.message, true); }
    finally { batchRunning.current = false; setRunning(false); }
  };

  useEffect(() => {
    const h = e => {
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "k") { e.preventDefault(); if (ov) setPalette(v => !v); }
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "s") { e.preventDefault(); document.activeElement?.blur?.(); toast("Значения сохраняются сразу после ввода."); }
    };
    addEventListener("keydown", h);
    return () => removeEventListener("keydown", h);
  }, [ov]);

  const commands = useMemo(() => {
    if (!ov) return [];
    const c = [
      {label: "Рассчитать черновики по всем деталям", icon: "play", do: runAll},
      {label: "Обзор проекта", icon: "home", do: () => go({type: "overview"})},
      {label: "Вопросы по проекту", icon: "warn", do: () => go({type: "problems"})},
      {label: "Техническое задание и параметры", icon: "task", do: () => go({type: "task"})},
      {label: "Файлы проекта: загрузить и распознать", icon: "up", do: () => go({type: "files"})},
      {label: "Склад инструмента", icon: "tool", do: () => go({type: "stock"})},
      {label: "Оборудование", icon: "machine", do: () => go({type: "machines"})},
      {label: "Сводная Тшт и Тпз, выгрузка XLSX", icon: "out", do: () => go({type: "release"})},
    ];
    for (const p of ov.parts) {
      c.push({label: `${p.title}: чертёж`, icon: "pdf", do: () => openSource({file: p.file, file_id: p.id})});
      for (const s of p.steps) c.push({label: `${p.title}: ${s.n} ${s.title}`, hint: s.label, icon: "s" + s.n, do: () => openStep(p.id, s.n)});
    }
    return c;
  }, [ov, view]);

  if (!ready) return null;
  if (!ov) return <div className="start-shell">
    <header className="start-top"><Brand/><span className="spacer"/><ThemeSwitch pref={pref} setPref={setPref}/></header>
    <StartView projects={projects} onCreate={createProject} onCreateFromFiles={createFromFiles} onOpen={openProject} onArchive={archiveProject} onRestore={restoreProject} toast={toast}/>
    {toastMsg && <div className={"toast" + (toastMsg.err ? " err" : "")} role="status">{toastMsg.text}</div>}
  </div>;

  const probs = ov.problems;
  const part = view?.part && ov.parts.find(p => p.id === view.part);
  const title = view?.type === "step" ? "Расчёт детали по этапам ТЗ" : view?.type === "drawing" ? view.file : TITLES[view?.type] || ov.project.name;
  const nav = (type, icon, label, extra) => <button type="button" className={"nav" + (view?.type === type ? " on" : "")}
    aria-current={view?.type === type ? "page" : undefined} onClick={() => go({type})}><Icon name={icon}/><span className="lbl">{label}</span>{extra}</button>;

  const body = () => {
    switch (view?.type) {
      case "overview": return <Overview ov={ov} running={running} onRunAll={runAll} onOpenPart={openPart} onOpenStep={openStep}
        onProblems={() => go({type: "problems"})} onGo={type => go({type})}/>;
      case "problems": return <ProblemsView ov={ov} onOpenStep={openStep} onTask={() => go({type: "task"})}/>;
      case "step": return <StepView key={[pid, view.part, view.n, draftEpoch].join(":")} pid={pid} part={view.part} n={view.n} focus={focus} setDirty={setDirty} hasDirty={hasDirty} trackSave={trackSave} toast={toast}
        parts={ov.parts} onPart={openPart} calculationVersion={calculationVersion} batchRunning={running}
        onGo={(n, field) => n === "release" ? go({type: "release"}) : openStep(view.part, n, field)}
        captureAdvance={() => {
          const from = transitionId.current;
          return n => {
            // A navigation requested while confirmation was pending takes priority.
            if (from !== transitionId.current) return;
            return n === "release" ? go({type: "release"}) : openStep(view.part, n);
          };
        }}
        onOpenSource={openSource} onEquipment={() => go({type: "machines"})}
        onCatalogFiles={() => go({type: "files"})} refreshOverview={() => refresh()}/>;
      case "stock": return <StockView toast={toast} onChanged={() => refresh()}/>;
      case "machines": return <MachinesView toast={toast} onChanged={() => refresh()} onOpenSource={openSource}/>;
      case "task": return <TaskView key={`${pid}:${draftEpoch}`} ov={ov} toast={toast} trackSave={trackSave} setDirty={setDirty}
        onSaveBatch={batch => selection.current.update(pid, id => patch(`/api/ws/projects/${id}`, {batch}), setOv, {mutation: true})}/>;
      case "files": return <FilesView ov={ov} toast={toast} onChanged={() => refresh()}
        onOpen={(f, warnings) => openSource({file: f.name, file_id: f.id, warnings})}/>;
      case "release": return <ReleaseView ov={ov}/>;
      case "norms": return <NormsView/>;
      case "drawing": return <DrawingView tab={view} pid={pid} warnings={view.warnings ?? ov.warnings} onBack={view.back ? () => go(view.back) : null}/>;
      default: return null;
    }
  };

  return <div className={"app" + (sideOpen ? " side-open" : "")}>
    <aside className="side" aria-label="Проект">
      <Brand/>
      <div className="side-project">
        <button type="button" className="pswitch" onClick={leaveProject} title="Все проекты">
          <span className="lbl"><small>Проект</small>{ov.project.name}</span><Icon name="menu"/></button>
        <button className="btn run" type="button" disabled={running || !ov.parts.length} onClick={runAll}
          title="Рассчитать черновики по всем деталям" aria-label={running ? "Считаю…" : "Рассчитать черновики по всем деталям"}>
          {running ? <span className="spin" aria-hidden="true"/> : <Icon name="play"/>}<span>{running ? "Считаю…" : "Рассчитать все черновики"}</span></button>
      </div>
      <nav className="side-nav">
        {nav("overview", "home", "Обзор проекта")}
        {nav("problems", "warn", "Вопросы", <span className="count">{probs.length}</span>)}
        {nav("task", "task", "Техническое задание", !ov.params.batch ? <span className="dot" title="Не задан размер партии"/> : null)}
        {nav("files", "file", "Файлы проекта", <span className="count">{ov.files.length}</span>)}
        <div className="side-h">Детали</div>
        {ov.parts.length === 0 && <p className="side-empty">Добавьте чертежи PDF в файлы проекта</p>}
        {ov.parts.map(p => <button type="button" key={p.id} className={"nav partnav" + (view?.part === p.id && view?.type === "step" ? " on" : "")}
          onClick={() => openPart(p)}>
          <span className="pt"><span className="lbl">{p.title}</span><span className="count">{p.done} из 8</span></span>
          <span className="mini" aria-hidden="true">{p.steps.map(s => <i key={s.n} className={s.state}/>)}</span>
        </button>)}
        <div className="side-h">Данные завода</div>
        {nav("machines", "machine", "Оборудование")}
        {nav("stock", "tool", "Склад инструмента")}
        {nav("norms", "book", "Справочные таблицы")}
        <div className="side-h">Результат</div>
        {nav("release", "out", "Сводная Тшт и Тпз")}
      </nav>
      <div className="side-foot">
        <span className={"ai" + (agentInfo?.configured ? " on" : "")}><i aria-hidden="true"/>
          {agentInfo == null ? "ChatGPT: проверяю" : agentInfo.configured ? `ChatGPT подключён · ${agentInfo.model}` : "ChatGPT: нет ключа в .env"}</span>
      </div>
    </aside>
    {sideOpen && <button className="side-veil" type="button" aria-label="Закрыть меню" onClick={() => setSideOpen(false)}/>}

    <div className="main">
      <header className="top">
        <button className="btn icon only-narrow" type="button" aria-label="Меню проекта" onClick={() => setSideOpen(v => !v)}><Icon name="menu"/></button>
        <div className="top-title">
          <h1>{title}</h1>
          <span className="sub">{ov.project.name}{dirtyCount > 0 ? " · есть несохранённые изменения" : ""}</span>
        </div>
        <span className="spacer"/>
        <button className="cmdk" type="button" onClick={() => setPalette(true)}><Icon name="search"/><span className="lbl">Найти шаг или раздел</span><kbd>Ctrl K</kbd></button>
        <ThemeSwitch pref={pref} setPref={setPref}/>
      </header>
      <main className="view">{body()}
        {pendingNav && <UnsavedDialog onCancel={() => setPendingNav(null)}
          onDiscard={() => { setPendingNav(null); pendingNav(); }}/>}</main>
    </div>

    {palette && <Palette items={commands} onClose={() => setPalette(false)}/>}
    {toastMsg && <div className={"toast" + (toastMsg.err ? " err" : "")} role="status">{toastMsg.text}</div>}
  </div>;
}
