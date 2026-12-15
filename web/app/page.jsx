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
const SIDEBAR = "technoai-sidebar-compact";
const DELETE_KEY = id => "technoai-delete:" + id;
const saveDeleteKey = o => { try { if (o.delete_key) localStorage.setItem(DELETE_KEY(o.project.id), o.delete_key); } catch {} };

function useTheme() {
  const [pref, setPref] = useState("system");
  const [theme, setTheme] = useState("light");
  useEffect(() => {
    try {
      const saved = localStorage.getItem(THEME);
      if (saved === "light" || saved === "dark") setPref(saved);
    } catch {}
  }, []);
  useEffect(() => {
    const mq = matchMedia("(prefers-color-scheme: dark)");
    const apply = () => {
      const theme = pref === "dark" || (pref === "system" && mq.matches) ? "dark" : "light";
      document.documentElement.dataset.theme = theme;
      setTheme(theme);
    };
    apply();
    mq.addEventListener("change", apply);
    return () => mq.removeEventListener("change", apply);
  }, [pref]);
  return [theme, next => {
    setPref(next);
    try { localStorage.setItem(THEME, next); } catch {}
  }];
}

function ThemeSwitch({pref, setPref}) {
  return <span className="theme" role="group" aria-label="Тема оформления">
    {[["light", "sun", "Светлая тема"], ["dark", "moon", "Тёмная тема"]].map(([key, icon, label]) =>
      <button key={key} type="button" className={pref === key ? "on" : ""} aria-pressed={pref === key}
        aria-label={label} title={label} onClick={() => setPref(key)}><Icon name={icon}/></button>)}
  </span>;
}

function BrandMark() {
  return <img className="brand-mark" src="/technoai-mark.svg" width={34} height={34} alt="" aria-hidden="true"/>;
}

function Brand() {
  return <div className="brand">
    <BrandMark/>
    <b>TechnoAI</b>
  </div>;
}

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
  const [projectsStatus, setProjectsStatus] = useState("loading");
  const projectsRequest = useRef(0);
  const [ov, setOv] = useState(null);
  const pid = ov?.project.id;
  const selection = useRef(null);
  if (!selection.current) selection.current = createProjectSelection();
  const [view, setView] = useState(null);
  const [palette, setPalette] = useState(false);
  const [toastMsg, setToast] = useState(null);
  const [running, setRunning] = useState(false);
  const batchRunning = useRef(false);
  const [calculationVersion, setCalculationVersion] = useState(0);
  const [focus, setFocus] = useState(null);
  const mainScroll = useRef(null);
  const [pdfReturn, setPdfReturn] = useState(null);
  const [sideOpen, setSideOpen] = useState(false);
  const [compact, setCompact] = useState(false);
  const mobileMenu = useRef(null);
  const mobileClose = useRef(null);
  useEffect(() => {
    try { setCompact(localStorage.getItem(SIDEBAR) === "1"); } catch {}
  }, []);
  const toggleSidebar = () => {
    const next = !compact;
    setCompact(next);
    try { localStorage.setItem(SIDEBAR, next ? "1" : "0"); } catch {}
  };
  const closeMobileMenu = useCallback(() => {
    setSideOpen(false);
    if (matchMedia("(max-width: 900px)").matches) mobileMenu.current?.focus();
  }, []);
  useEffect(() => {
    if (!sideOpen || !matchMedia("(max-width: 900px)").matches) return;
    mobileClose.current?.focus();
    const onKey = e => { if (e.key === "Escape" && !e.defaultPrevented) closeMobileMenu(); };
    addEventListener("keydown", onKey);
    return () => removeEventListener("keydown", onKey);
  }, [sideOpen, closeMobileMenu]);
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

  const reloadProjects = useCallback(async (waitForApi = false) => {
    const request = ++projectsRequest.current;
    setProjectsStatus("loading");
    try {
      if (waitForApi) {
        for (let i = 0; i < 60; i++) {
          try { await get("/api/health"); break; } catch { await new Promise(r => setTimeout(r, 1000)); }
        }
      }
      const list = await get("/api/ws/projects");
      if (request !== projectsRequest.current) return null;
      setProjects(list);
      setProjectsStatus("ready");
      return list;
    } catch {
      if (request === projectsRequest.current) setProjectsStatus("error");
      return null;
    }
  }, []);

  useEffect(() => {
    let active = true;
    let last = null;
    try { last = localStorage.getItem(LAST); } catch {}
    if (!last) setReady(true);
    reloadProjects(true).then(async list => {
      if (!active) return;
      if (last && list?.some(p => p.id === last)) await openProject(last);
      if (active) setReady(true);
    });
    return () => { active = false; };
  }, [openProject, reloadProjects]);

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
    void reloadProjects();
  });
  const archiveProject = async id => {
    await post(`/api/ws/projects/${encodeURIComponent(id)}/archive`, {confirmed: true});
    setProjects(list => list.filter(p => p.id !== id));
    try { if (localStorage.getItem(LAST) === id) localStorage.removeItem(LAST); } catch {}
    toast("Проект в корзине. Его можно восстановить.");
  };
  const restoreProject = async id => {
    await post(`/api/ws/projects/${encodeURIComponent(id)}/restore`, {confirmed: true});
    await reloadProjects();
    toast("Проект восстановлен.");
  };
  const createProject = async name => {
    const o = await post("/api/ws/projects", {name});
    saveDeleteKey(o);
    await reloadProjects();
    if (!await openProject(o.project.id)) return;
    toast("Проект создан. Нажмите «Рассчитать черновики по всем деталям».");
  };
  const createFromFiles = async (name, files) => {
    const o = await upload("/api/ws/projects/upload", files, {name});
    saveDeleteKey(o);
    await reloadProjects();
    if (!await openProject(o.project.id)) return;
    const refused = o.upload.refused.map(x => `${x.name}: ${x.why}`).join(" ");
    toast(o.parts.length ? `Распознано деталей: ${o.parts.length}. Нажмите «Рассчитать черновики по всем деталям».${refused ? " Не взяты: " + refused : ""}`
      : "Чертежей среди файлов не нашлось. Добавьте PDF в разделе «Файлы проекта». " + refused, !o.parts.length || !!refused);
    if (!o.parts.length) setView({type: "files"});
  };

  const openStep = (part, n, field = null) => go({type: "step", part, n}, () => {
    if (!field && mainScroll.current) mainScroll.current.scrollTop = 0;
    setFocus(field);
  });
  const openPart = p => openStep(p.id, (p.steps.find(x => x.state !== "confirmed") || p.steps[7]).n);
  const openSource = (s, trigger) => {
    if (s.shared_catalog) {
      window.open("/backend/plant/shared-equipment.pdf#page=" + (Number(s.page) || 1), "_blank", "noopener");
      return;
    }
    const f = ov?.files.find(x => x.name === s.file);
    const id = s.file_id || f?.id;
    if (!id) { toast("Файл источника не найден в проекте.", true); return; }
    const returnTo = {top: mainScroll.current?.scrollTop ?? 0, field: trigger?.closest("[id^='f-']")?.id,
      target: trigger?.dataset.pdfReturn, type: view?.type};
    go({type: "drawing", part: id, file: s.file, page: s.page || 1, excerpt: s.excerpt, warnings: s.warnings, back: view, returnTo});
  };
  const returnFromPdf = () => go(view.back, () => setPdfReturn({...view.returnTo, transition: transitionId.current}));
  useEffect(() => {
    const host = mainScroll.current;
    if (!pdfReturn || !host || view?.type !== pdfReturn.type) return;
    let frame = 0, timer;
    const finish = () => {
      observer.disconnect();
      cancelAnimationFrame(frame);
      clearTimeout(timer);
      host.removeEventListener("pointerdown", finish, true);
      host.removeEventListener("wheel", finish, true);
      host.removeEventListener("keydown", finish, true);
    };
    const restore = () => {
      if (pdfReturn.transition !== transitionId.current) { finish(); return; }
      const root = pdfReturn.field ? host.querySelector("#" + CSS.escape(pdfReturn.field)) : host;
      const target = pdfReturn.target && root && [...root.querySelectorAll("[data-pdf-return]")].find(el => el.dataset.pdfReturn === pdfReturn.target);
      const ready = pdfReturn.target ? target
        : pdfReturn.type === "step" ? host.querySelector(".wiz")
        : pdfReturn.type === "files" ? host.querySelector(".work-file-list") : host.firstElementChild;
      if (!ready) return;
      observer.disconnect();
      // Wait until the detail's responsive disclosure and layout are mounted.
      frame = requestAnimationFrame(() => {
        if (pdfReturn.transition === transitionId.current && (!target || target.isConnected)) {
          const disclosure = target?.closest("details");
          if (disclosure) disclosure.open = true;
          target?.focus({preventScroll: true});
          host.scrollTop = pdfReturn.top;
        }
        finish();
      });
    };
    const schedule = () => { if (!frame) frame = requestAnimationFrame(() => { frame = 0; restore(); }); };
    const observer = new MutationObserver(schedule);
    observer.observe(host, {childList: true, subtree: true});
    for (const event of ["pointerdown", "wheel", "keydown"]) host.addEventListener(event, finish, true);
    timer = setTimeout(finish, 4000);
    schedule();
    return finish;
  }, [pdfReturn, view]);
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

  if (!ov) return <div className="start-shell">
    <header className="start-top"><div className="start-bar"><Brand/><ThemeSwitch pref={pref} setPref={setPref}/></div></header>
    {ready ? <StartView projects={projects} projectsStatus={projectsStatus} onReloadProjects={() => reloadProjects()}
      onCreate={createProject} onCreateFromFiles={createFromFiles} onOpen={openProject} onArchive={archiveProject} onRestore={restoreProject} toast={toast}/>
      : <p className="start muted" role="status">Открываю рабочий стол…</p>}
    {toastMsg && <div className={"toast" + (toastMsg.err ? " err" : "")} role="status">{toastMsg.text}</div>}
  </div>;

  const probs = ov.problems;
  const nav = (type, icon, label, extra, description) => <button type="button" className={"nav" + (view?.type === type ? " on" : "")}
    aria-current={view?.type === type ? "page" : undefined} aria-label={description || label} title={description || label}
    onClick={() => go({type})}><Icon name={icon}/><span className="lbl">{label}</span>{extra}</button>;

  const body = () => {
    switch (view?.type) {
      case "overview": return <Overview ov={ov} running={running} onRunAll={runAll} onOpenStep={openStep}
        onProblems={() => go({type: "problems"})} onGo={(type, field) => go({type, field})}/>;
      case "problems": return <ProblemsView ov={ov} onOpenStep={openStep} onGo={(type, field) => go({type, field})}/>;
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
      case "task": return <TaskView key={`${pid}:${draftEpoch}`} ov={ov} toast={toast} trackSave={trackSave} setDirty={setDirty} focusBatch={view.field === "batch"} onFiles={() => go({type: "files"})}
        onSaveBatch={batch => selection.current.update(pid, id => patch(`/api/ws/projects/${id}`, {batch}), setOv, {mutation: true})}/>;
      case "files": return <FilesView key={pid} ov={ov} toast={toast} onChanged={() => refresh()}
        onOpen={(f, warnings, trigger) => openSource({file: f.name, file_id: f.id, warnings}, trigger)}/>;
      case "release": return <ReleaseView ov={ov} onProblems={() => go({type: "problems"})}/>;
      case "norms": return <NormsView/>;
      case "drawing": return <DrawingView tab={view} pid={pid} warnings={view.warnings ?? ov.warnings} onBack={view.back ? returnFromPdf : null}/>;
      default: return null;
    }
  };

  return <div className={"app" + (sideOpen ? " side-open" : "") + (compact ? " side-compact" : "")}>
    <aside className="side" id="project-sidebar" aria-label="Проект">
      <div className="side-head">
        <div className="side-brand-theme">
          <BrandMark/>
          <ThemeSwitch pref={pref} setPref={setPref}/>
        </div>
        <button type="button" className="side-control side-toggle" aria-controls="project-menu" aria-expanded={!compact}
          aria-label={compact ? "Развернуть боковое меню" : "Свернуть боковое меню"}
          title={compact ? "Развернуть боковое меню" : "Свернуть боковое меню"} onClick={toggleSidebar}>
          <Icon name={compact ? "panelOpen" : "panelClose"}/>
        </button>
        <button type="button" className="side-control only-narrow" aria-label="Закрыть боковое меню"
          ref={mobileClose} onClick={closeMobileMenu}><Icon name="x"/></button>
      </div>
      <div className="side-project">
        <button type="button" className="pswitch" onClick={leaveProject} aria-label="Все проекты" title="Все проекты">
          <span className="lbl"><small>Проект</small>{ov.project.name}</span><Icon name="menu"/></button>
      </div>
      <nav className="side-nav" id="project-menu" aria-label="Разделы проекта">
        {nav("overview", "home", "Обзор проекта")}
        {nav("problems", "warn", "Вопросы", <span className="count">{probs.length}</span>, "Вопросы: " + probs.length)}
        {nav("task", "task", "Техническое задание", !ov.params.batch ? <span className="dot" title="Не задан размер партии"/> : null)}
        {nav("files", "file", "Файлы проекта", <span className="count">{ov.files.length}</span>, "Файлы проекта: " + ov.files.length)}
        <div className="side-h">Детали</div>
        {ov.parts.length === 0 && <p className="side-empty">Добавьте чертежи PDF в файлы проекта</p>}
        {ov.parts.map(p => <button type="button" key={p.id} className={"nav partnav" + (view?.part === p.id && view?.type === "step" ? " on" : "")}
          aria-label={p.title + ": " + p.done + " из 8"} title={p.title} onClick={() => openPart(p)}>
          <span className="part-icon"><Icon name="part"/></span>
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
    </aside>
    {sideOpen && <button className="side-veil" type="button" aria-label="Закрыть меню" tabIndex={-1} onClick={closeMobileMenu}/>}

    <div className="main">
      <button className="btn icon only-narrow mobile-menu" type="button" ref={mobileMenu} aria-label="Меню проекта"
        aria-controls="project-sidebar" aria-expanded={sideOpen} onClick={() => setSideOpen(true)}><Icon name="menu"/></button>
      {dirtyCount > 0 && <span className="unsaved-note" role="status">Есть несохранённые изменения</span>}
      <main className="view" ref={mainScroll}>{body()}
        {pendingNav && <UnsavedDialog onCancel={() => setPendingNav(null)}
          onDiscard={() => { setPendingNav(null); pendingNav(); }}/>}</main>
    </div>

    {palette && <Palette items={commands} onClose={() => setPalette(false)}/>}
    {toastMsg && <div className={"toast" + (toastMsg.err ? " err" : "")} role="status">{toastMsg.text}</div>}
  </div>;
}
