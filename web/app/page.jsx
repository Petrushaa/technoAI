"use client";
import {useCallback, useEffect, useMemo, useRef, useState} from "react";
import Icon, {Status} from "./ws/icons";
import StepView from "./ws/step";
import {StockView, MachinesView} from "./ws/plant";
import {StartView, Overview, TaskView, ReleaseView, NormsView, DrawingView, Palette, FilesView} from "./ws/views";
import {get, post, upload, setProject} from "./api.mjs";

const LAST = "technoai-project";
const THEME = "technoai-theme";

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
    {[["light", "Светлая"], ["dark", "Тёмная"], ["system", "Как в системе"]].map(([k, l]) =>
      <button key={k} type="button" className={pref === k ? "on" : ""} aria-pressed={pref === k} onClick={() => setPref(k)}>{l}</button>)}
  </span>;
}

const tabId = t => [t.type, t.part, t.n].filter(x => x != null).join(":");

export default function Page() {
  const [pref, setPref] = useTheme();
  const [projects, setProjects] = useState([]);
  const [pid, setPid] = useState(null);
  const [ov, setOv] = useState(null);
  const [agentInfo, setAgentInfo] = useState(null);
  useEffect(() => { get("/api/ws/agent").then(setAgentInfo).catch(() => setAgentInfo({configured: false})); }, []);
  const [tabs, setTabs] = useState([]);
  const [active, setActive] = useState(null);
  const [open, setOpen] = useState({});
  const [problemsOpen, setProblemsOpen] = useState(false);
  const [palette, setPalette] = useState(false);
  const [toastMsg, setToast] = useState(null);
  const [running, setRunning] = useState(false);
  const [focus, setFocus] = useState(null);
  const [sideOpen, setSideOpen] = useState(false);
  const [ready, setReady] = useState(false);
  const dirty = useRef(new Set());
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

  const refresh = useCallback(async (id = pid) => {
    if (!id) return;
    try { setOv(await get(`/api/ws/projects/${id}`)); }
    catch (e) { toast(e.message, true); }
  }, [pid]);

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
  }, []);

  const openProject = async id => {
    setProject(id);
    setPid(id);
    try { localStorage.setItem(LAST, id); } catch {}
    const o = await get(`/api/ws/projects/${id}`);
    setOv(o);
    setOpen(Object.fromEntries(o.parts.map((p, i) => [p.id, i === 0])));
    const first = {type: "overview", title: "Обзор проекта"};
    setTabs([first]);
    setActive(tabId(first));
  };
  const createProject = async name => {
    const o = await post("/api/ws/projects", {name});
    setProjects(await get("/api/ws/projects"));
    await openProject(o.project.id);
    toast("Проект создан. Нажмите «Посчитать все детали».");
  };
  const createFromFiles = async (name, files) => {
    const o = await upload("/api/ws/projects/upload", files, {name});
    setProjects(await get("/api/ws/projects"));
    await openProject(o.project.id);
    const refused = o.upload.refused.map(x => `${x.name}: ${x.why}`).join(" ");
    toast(o.parts.length ? `Распознано деталей: ${o.parts.length}. Нажмите «Посчитать все детали».${refused ? " Не взяты: " + refused : ""}`
      : "Чертежей среди файлов не нашлось. Добавьте PDF во вкладке «Файлы проекта». " + refused, !o.parts.length || !!refused);
    if (!o.parts.length) openTab({type: "files", title: "Файлы проекта"});
  };

  const openTab = useCallback(t => {
    const id = tabId(t);
    setTabs(list => list.some(x => tabId(x) === id) ? list.map(x => tabId(x) === id ? {...x, ...t} : x) : [...list, t]);
    setActive(id);
    setSideOpen(false);
  }, []);
  const closeTab = id => {
    if (dirty.current.size && id === active && !confirm("На этой вкладке есть несохранённые изменения. Закрыть без сохранения?")) return;
    setTabs(list => {
      const i = list.findIndex(x => tabId(x) === id);
      const next = list.filter(x => tabId(x) !== id);
      if (id === active) setActive(next.length ? tabId(next[Math.max(0, i - 1)]) : null);
      return next;
    });
  };
  const partTitle = part => ov?.parts.find(p => p.id === part)?.title || "Деталь";
  const openStep = (part, n, field = null) => {
    setFocus(field);
    openTab({type: "step", part, n, title: `${partTitle(part)} · ${n}`});
  };
  const openSource = s => {
    const f = ov?.files.find(x => x.name === s.file);
    const id = s.file_id || f?.id;
    if (!id) { toast("Файл источника не найден в комплекте.", true); return; }
    openTab({type: "drawing", part: id, title: s.file, file: s.file, page: s.page || 1, excerpt: s.excerpt});
  };
  const runAll = async () => {
    setRunning(true);
    try { setOv(await post(`/api/ws/projects/${pid}/run`)); toast("Все детали посчитаны. Проверьте вопросы в панели «Проверить».");
      setProblemsOpen(true); }
    catch (e) { toast(e.message, true); }
    finally { setRunning(false); }
  };

  useEffect(() => {
    const h = e => {
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "k") { e.preventDefault(); if (ov) setPalette(v => !v); }
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "s") { e.preventDefault(); document.activeElement?.blur?.(); toast("Сохранено. Значения сохраняются сразу после ввода."); }
    };
    addEventListener("keydown", h);
    return () => removeEventListener("keydown", h);
  }, [ov]);

  const commands = useMemo(() => {
    if (!ov) return [];
    const c = [
      {label: "Посчитать все детали", icon: "play", do: runAll},
      {label: "Обзор проекта", icon: "box", do: () => openTab({type: "overview", title: "Обзор проекта"})},
      {label: "Техническое задание и параметры", icon: "task", do: () => openTab({type: "task", title: "ТЗ"})},
      {label: "Файлы проекта: загрузить и распознать", icon: "up", do: () => openTab({type: "files", title: "Файлы проекта"})},
      {label: "Склад инструмента", icon: "tool", do: () => openTab({type: "stock", title: "Склад инструмента"})},
      {label: "Оборудование", icon: "machine", do: () => openTab({type: "machines", title: "Оборудование"})},
      {label: "Выпуск документов", icon: "out", do: () => openTab({type: "release", title: "Выпуск"})},
      {label: "Открыть панель «Проверить»", icon: "check", do: () => setProblemsOpen(true)},
    ];
    for (const p of ov.parts) {
      c.push({label: `${p.title}: чертёж`, icon: "pdf", do: () => openSource({file: p.file, file_id: p.id})});
      for (const s of p.steps) c.push({label: `${p.title}: ${s.n} ${s.title}`, hint: s.label, icon: "part", do: () => openStep(p.id, s.n)});
    }
    return c;
  }, [ov]);

  const tab = tabs.find(x => tabId(x) === active);
  const body = () => {
    if (!tab) return <div className="empty-state"><p>Откройте файл в дереве проекта слева или нажмите Ctrl K.</p></div>;
    switch (tab.type) {
      case "overview": return <Overview ov={ov} running={running} onRunAll={runAll} onOpenStep={openStep} onOpen={t => openSource({file: t.file, file_id: t.part})}/>;
      case "step": return <StepView pid={pid} part={tab.part} n={tab.n} focus={focus} setDirty={setDirty} toast={toast}
        onGo={n => n === "release" ? openTab({type: "release", title: "Выпуск"}) : openStep(tab.part, n)}
        onOpenSource={openSource} refreshOverview={() => refresh()}/>;
      case "stock": return <StockView toast={toast} onChanged={() => refresh()}/>;
      case "machines": return <MachinesView toast={toast} onChanged={() => refresh()} onOpenSource={openSource}/>;
      case "task": return <TaskView ov={ov} toast={toast} onChanged={() => refresh()}/>;
      case "files": return <FilesView ov={ov} toast={toast} onChanged={() => refresh()}
        onOpen={f => openSource({file: f.name, file_id: f.id})}/>;
      case "release": return <ReleaseView ov={ov}/>;
      case "norms": return <NormsView/>;
      case "drawing": return <DrawingView tab={tab} pid={pid}/>;
      default: return null;
    }
  };

  if (!ready) return null;
  if (!ov) return <div className="app" style={{gridTemplateColumns: "minmax(0,1fr)", gridTemplateRows: "48px minmax(0,1fr) 28px"}}>
    <header className="top"><span className="brand"><b>T</b>TechnoAI</span><span className="spacer"/><ThemeSwitch pref={pref} setPref={setPref}/></header>
    <StartView projects={projects} onCreate={createProject} onCreateFromFiles={createFromFiles} onOpen={openProject} toast={toast}/>
    <footer className="status"><span>Локальная программа · данные остаются на этом компьютере</span></footer>
    {toastMsg && <div className={"toast" + (toastMsg.err ? " err" : "")} role="status">{toastMsg.text}</div>}
  </div>;

  const probs = ov.problems;
  const isOn = t => tabId(t) === active;
  return <div className={"app" + (sideOpen ? " side-open" : "")}>
    <header className="top">
      <button className="btn small ghost only-narrow" type="button" aria-label="Дерево проекта" onClick={() => setSideOpen(v => !v)}><Icon name="menu"/></button>
      <span className="brand"><b>T</b>TechnoAI</span>
      <span className="crumbs"><span>/</span><strong>{ov.project.name}</strong>{tab && <><span>/</span><span>{tab.title}</span></>}</span>
      <span className="spacer"/>
      <button className="cmdk" type="button" onClick={() => setPalette(true)}><Icon name="search"/><span className="lbl">Найти и открыть</span><kbd>Ctrl K</kbd></button>
      <ThemeSwitch pref={pref} setPref={setPref}/>
      <button className="btn small ghost" type="button" onClick={() => { setOv(null); setPid(null); setProject(null); setTabs([]); try { localStorage.removeItem(LAST); } catch {} get("/api/ws/projects").then(setProjects); }}>Все проекты</button>
    </header>

    <aside className="side" aria-label="Проект">
      <div className="side-head">
        <div className="pname"><Icon name="box"/>{ov.project.name}<small>{ov.stats.steps_confirmed}/{ov.stats.steps_total}</small></div>
        <button className="btn primary" type="button" disabled={running} onClick={runAll}>
          {running ? <span className="spin" aria-hidden="true"/> : <Icon name="play"/>}Посчитать все детали</button>
      </div>
      <nav className="tree">
        <button type="button" className={"ti" + (tab?.type === "overview" ? " on" : "")} onClick={() => openTab({type: "overview", title: "Обзор проекта"})}><Icon name="box"/><span className="lbl">Обзор проекта</span></button>
        <button type="button" className={"ti" + (tab?.type === "task" ? " on" : "")} onClick={() => openTab({type: "task", title: "ТЗ"})}><Icon name="task"/><span className="lbl">Техническое задание</span>
          {!ov.params.batch && <span className="st questions" title="Не задан размер партии"><i aria-hidden="true"/></span>}</button>
        <button type="button" className={"ti" + (tab?.type === "files" ? " on" : "")} onClick={() => openTab({type: "files", title: "Файлы проекта"})}><Icon name="file"/><span className="lbl">Файлы проекта</span>
          <span className="meta">{ov.files.length}</span></button>
        <div className="tg"><div className="th">Детали</div>
          {ov.parts.map(p => <div key={p.id}>
            <button type="button" className="ti part" aria-expanded={!!open[p.id]} onClick={() => setOpen(o => ({...o, [p.id]: !o[p.id]}))}>
              <span className={"chev" + (open[p.id] ? " open" : "")}><Icon name="chev"/></span><span className="lbl">{p.title}</span><span className="meta">{p.done}/8</span></button>
            {open[p.id] && <div className="subtree">
              <button type="button" className={"ti step" + (tab?.type === "drawing" && tab.part === p.id ? " on" : "")} onClick={() => openSource({file: p.file, file_id: p.id})}>
                <Icon name="pdf"/><span className="lbl">{p.file}</span></button>
              {p.steps.map(s => <button type="button" key={s.n} className={"ti step" + (isOn({type: "step", part: p.id, n: s.n}) ? " on" : "")}
                onClick={() => openStep(p.id, s.n)} title={s.label}>
                <span className="no">{s.n}</span><span className="lbl">{s.title}</span><span className="dotonly"><Status s={s}/></span></button>)}
            </div>}
          </div>)}
        </div>
        <div className="tg"><div className="th">Данные завода</div>
          <button type="button" className={"ti" + (tab?.type === "machines" ? " on" : "")} onClick={() => openTab({type: "machines", title: "Оборудование"})}><Icon name="machine"/><span className="lbl">Оборудование</span></button>
          <button type="button" className={"ti" + (tab?.type === "stock" ? " on" : "")} onClick={() => openTab({type: "stock", title: "Склад инструмента"})}><Icon name="tool"/><span className="lbl">Склад инструмента</span></button>
          <button type="button" className={"ti" + (tab?.type === "norms" ? " on" : "")} onClick={() => openTab({type: "norms", title: "Справочные таблицы"})}><Icon name="book"/><span className="lbl">Справочные таблицы</span></button>
        </div>
        <div className="tg"><div className="th">Выпуск</div>
          <button type="button" className={"ti" + (tab?.type === "release" ? " on" : "")} onClick={() => openTab({type: "release", title: "Выпуск"})}><Icon name="out"/><span className="lbl">Сводная Тшт/Тпз и XLSX</span></button>
        </div>
      </nav>
    </aside>

    <main className="main">
      <div className="tabs" role="tablist" aria-label="Открытые вкладки">
        {tabs.map(t => { const id = tabId(t); return <div key={id} className={"tab" + (id === active ? " on" : "")} role="presentation">
          <button type="button" className="t" role="tab" aria-selected={id === active} onClick={() => setActive(id)}>{t.title}</button>
          {id === active && dirtyCount > 0 && <span className="dirty" title="Есть несохранённые изменения"/>}
          <button type="button" className="x" aria-label={"Закрыть " + t.title} onClick={() => closeTab(id)}><Icon name="x"/></button>
        </div>; })}
      </div>
      <div className="split"><div className="pane">{body()}</div></div>
    </main>

    <section className={"problems" + (problemsOpen ? " open" : "")} aria-label="Проверить">
      <button type="button" className="ph" aria-expanded={problemsOpen} onClick={() => setProblemsOpen(v => !v)}>
        <span className={"chev" + (problemsOpen ? " open" : "")} style={{transform: problemsOpen ? "rotate(90deg)" : "none", display: "inline-flex"}}><Icon name="chev"/></span>
        Проверить <span className="n">{probs.length}</span>
        <span className="hint">пустые поля, вопросы и изменения после сверки по всему проекту</span><span className="spacer"/>
      </button>
      {problemsOpen && <div className="plist">{probs.slice(0, 300).map((x, i) =>
        <div className="pi" key={i}>
          <span className={"ic " + (x.kind === "recheck" ? "recheck" : "")} aria-hidden="true"/>
          <span className="where">{x.part_title}{x.step ? ` · ${x.step} ${x.step_title}` : ""}</span>
          <span className="what"><b>{x.label}</b><span>{x.text}</span></span>
          <button className="btn small" type="button" onClick={() => x.part ? openStep(x.part, x.step, x.field) : openTab({type: "task", title: "ТЗ"})}>Перейти</button>
        </div>)}
        {probs.length > 300 && <p className="was" style={{padding: 8}}>Показаны первые 300 из {probs.length}.</p>}
        {probs.length === 0 && <p className="ok-msg" style={{padding: 8}}>Вопросов нет.</p>}
      </div>}
    </section>

    <footer className="status">
      <span>Сверено операций: <b>{ov.stats.confirmed_ops} из {ov.stats.ops}</b></span>
      <span>Шагов: <b>{ov.stats.steps_confirmed}/{ov.stats.steps_total}</b></span>
      {dirtyCount > 0 ? <span className="unsaved">Есть несохранённые изменения: {dirtyCount}</span> : <span>Все изменения сохранены</span>}
      <span className="spacer"/>
      <span>{agentInfo == null ? "ChatGPT: проверяю…" : agentInfo.configured ? `ChatGPT: ${agentInfo.model}` : "ChatGPT: ключ не задан (.env)"}</span>
      <ThemeSwitch pref={pref} setPref={setPref}/>
    </footer>

    {palette && <Palette items={commands} onClose={() => setPalette(false)}/>}
    {toastMsg && <div className={"toast" + (toastMsg.err ? " err" : "")} role="status">{toastMsg.text}</div>}
  </div>;
}
