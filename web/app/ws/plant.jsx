"use client";
import {useEffect, useRef, useState} from "react";
import Icon from "./icons";
import {readNumberEntry} from "./number-entry.mjs";
import {API, get, post, patch, del, fmt, upload} from "../api.mjs";

function useDebounced(value, ms = 180) {
  const [v, setV] = useState(value);
  useEffect(() => { const t = setTimeout(() => setV(value), ms); return () => clearTimeout(t); }, [value, ms]);
  return v;
}

function Qty({item, path, onDone, toast, integer}) {
  const [v, setV] = useState(item.quantity ?? "");
  useEffect(() => setV(item.quantity ?? ""), [item.quantity]);
  const step = async delta => {
    try { onDone(await post(`/api/plant/${path}/${item.key}/adjust`, {delta})); } catch (e) { toast(e.message, true); }
  };
  const save = async () => {
    const parsed = readNumberEntry(v, {integer});
    if (!parsed.ok) { toast(integer ? "Количество в штуках — неотрицательное целое число." : "Количество — неотрицательное число.", true); setV(item.quantity ?? ""); return; }
    const n = parsed.value;
    if (n === item.quantity) return;
    try { onDone(await patch(`/api/plant/${path}/${item.key}`, {quantity: n})); }
    catch (e) { toast(e.message, true); }
  };
  return <span className="qty">
    <button className="btn" type="button" aria-label={"Убавить: " + (item.model || item.name)} disabled={!item.quantity} onClick={() => step(-1)}><Icon name="minus"/></button>
    <input aria-label={"Количество: " + (item.model || item.name)} inputMode="decimal" value={v}
      onChange={e => setV(e.target.value)} onBlur={save}
      onKeyDown={e => e.key === "Enter" && e.currentTarget.blur()}/>
    <button className="btn" type="button" aria-label={"Добавить: " + (item.model || item.name)} onClick={() => step(1)}><Icon name="plus"/></button>
  </span>;
}

export function Confirm({text, yes, onYes, onClose, danger = false, disabled = false, children}) {
  return <div className="veil" role={danger ? "alertdialog" : "dialog"} aria-label={danger ? "Подтвердите удаление" : undefined}
    aria-modal="true" onClick={onClose} onKeyDown={e => { if (e.key === "Escape") onClose(); }}>
    <div className="confirm-box" onClick={e => e.stopPropagation()}>
      <p>{text}</p>
      {children}
      <div className="row"><button className="btn" type="button" onClick={onClose} autoFocus>Отмена</button>
        <button className={"btn primary" + (danger ? " strong-danger" : "")} type="button" disabled={disabled} onClick={() => { onYes(); onClose(); }}>{yes}</button></div>
    </div>
  </div>;
}

function CatalogConfirm({text, yes, onYes, onClose}) {
  const box = useRef(null);
  const cancel = useRef(null);
  const trigger = useRef(null);
  useEffect(() => {
    if (!box.current.open) {
      trigger.current = document.activeElement;
      box.current.showModal();
      cancel.current.focus();
    }
  }, []);
  const close = confirm => {
    box.current.close();
    if (trigger.current?.isConnected) trigger.current.focus({preventScroll: true});
    onClose();
    if (confirm) onYes();
  };
  return <dialog ref={box} className="card confirm-box catalog-confirm" aria-labelledby="catalog-confirm-title"
    aria-describedby="catalog-confirm-context" onCancel={e => { e.preventDefault(); close(false); }}
    onClick={e => {
      if (e.target !== e.currentTarget) return;
      const r = e.currentTarget.getBoundingClientRect();
      if (e.clientX < r.left || e.clientX > r.right || e.clientY < r.top || e.clientY > r.bottom) close(false);
    }}>
    <h2 id="catalog-confirm-title">Подтвердите действие</h2>
    <p id="catalog-confirm-context">{text}</p>
    <div className="row">
      <button className="btn" type="button" ref={cancel} onClick={() => close(false)}>Отмена</button>
      <button className="btn primary" type="button" onClick={() => close(true)}>{yes}</button>
    </div>
  </dialog>;
}

function CatalogHeader({title, source, edited, fallback}) {
  return <header className="work-section-head catalog-head part-head">
    <h1>{title}</h1>
    <p>{source ? <>Источник: <span>{source}</span></> : fallback}{edited != null && <> · Ручных изменений: <span>{edited}</span></>}</p>
  </header>;
}

function CatalogSearch({name, value, onChange, placeholder, inputRef}) {
  return <div className="search catalog-search">
    <Icon name="search"/>
    <input ref={inputRef} type="search" aria-label={name} value={value} onChange={e => onChange(e.target.value)} placeholder={placeholder}/>
    {value && <button className="btn small ghost" type="button" aria-label="Очистить поиск"
      onClick={() => { onChange(""); inputRef.current?.focus(); }}><Icon name="x"/></button>}
  </div>;
}

function CatalogResults({data, loading, error, retry, name, empty, emptyFiltered, clearFilters, children}) {
  const hasRows = data?.items.length > 0;
  const showResults = !error || error.offset > 0;
  return <section className="card catalog-results" aria-label={name}>
    <div className="catalog-result-head">
      <h2>Позиции каталога</h2>
      {showResults && data && <span className="count">Найдено <b>{fmt(data.found)}</b> из {fmt(data.total)}</span>}
    </div>
    {loading && <p className="catalog-result-status work-secondary" role="status">{data ? "Обновляю список…" : "Загружаю каталог…"}</p>}
    {error && <div className="catalog-result-status catalog-feedback">
      <p className="work-feedback" role="alert">{error.offset ? "Не удалось загрузить следующие позиции." : "Не удалось загрузить каталог."} {error.message}</p>
      <button className="btn" type="button" disabled={loading} onClick={() => retry(error.offset)}>Повторить</button>
    </div>}
    {!loading && showResults && data && !hasRows && <div className="catalog-result-status catalog-empty">
      <h3>{data.total ? "Ничего не найдено" : "Каталог пока пуст"}</h3>
      <p className="work-secondary">{data.total ? emptyFiltered : empty}</p>
      {data.total > 0 && <button className="btn" type="button" onClick={clearFilters}>Сбросить фильтры</button>}
    </div>}
    {showResults && hasRows && <>
      <p className="work-secondary catalog-scroll-hint">Прокрутите таблицу вправо, чтобы увидеть все столбцы.</p>
      <div className="catalog-table" role="region" aria-label={name + ": таблица"} tabIndex={0}>{children}</div>
    </>}
  </section>;
}

/* ---------------- склад ---------------- */
export function StockView({toast, onChanged}) {
  const [q, setQ] = useState("");
  const [kind, setKind] = useState("");
  const [inStock, setInStock] = useState(false);
  const [edited, setEdited] = useState(false);
  const [data, setData] = useState(null);
  const [adding, setAdding] = useState(false);
  const [ask, setAsk] = useState(null);
  const [busy, setBusy] = useState(false);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState(null);
  const dq = useDebounced(q);
  const searchRef = useRef(null);
  const fileRef = useRef(null);
  const pending = useRef(0);
  const load = async (offset = 0) => {
    const request = ++pending.current;
    setLoading(true);
    setError(null);
    const p = new URLSearchParams({q: dq, kind, limit: "100", offset: String(offset)});
    if (inStock) p.set("in_stock", "true");
    if (edited) p.set("edited", "true");
    try {
      const next = await get("/api/plant/stock?" + p);
      if (request === pending.current) setData(old => offset && old ? {...next, items: [...old.items, ...next.items]} : next);
    } catch (e) {
      if (request === pending.current) setError({message: e.message, offset});
    } finally {
      if (request === pending.current) setLoading(false);
    }
  };
  useEffect(() => { load(); return () => { ++pending.current; }; }, [dq, kind, inStock, edited]);
  useEffect(() => { searchRef.current?.focus(); }, []);
  const changed = () => { load(); onChanged(); };
  const replace = item => {
    setData(d => d && {...d, items: d.items.map(x => x.key === item.key ? item : x)});
    if (inStock || edited) load();
    else get("/api/plant/stock?limit=1").then(r => setData(d => d && {...d, meta: r.meta})).catch(() => {});
    onChanged();
  };
  const undo = async () => { try { await post("/api/plant/stock/undo"); toast("Последнее изменение отменено."); changed(); } catch (e) { toast(e.message, true); } };
  const importFile = (file, replace = false) => async () => {
    setBusy(true);
    try {
      const result = await upload("/api/plant/stock/import", [file], {replace: String(replace)});
      toast(`Загружено позиций: ${fmt(result.rows)}. ${result.date ? "Остатки на " + result.date + "." : "Дата остатков не указана."}`);
      changed();
    } catch (e) { toast(e.message, true); }
    finally { setBusy(false); }
  };
  const selectFile = e => {
    const file = e.target.files?.[0];
    e.target.value = "";
    if (!file) return;
    if (data?.total || data?.meta?.edited) setAsk({
      text: `Заменить общий склад файлом «${file.name}»? Изменение затронет все проекты. Предыдущий снимок можно вернуть.`,
      yes: "Заменить склад", go: importFile(file, true),
    });
    else importFile(file)();
  };

  const clearFilters = () => { setQ(""); setKind(""); setInStock(false); setEdited(false); };
  return <div className="work-section work-catalog">
    <CatalogHeader title="Общий склад инструмента" source={data?.meta?.source} edited={data?.meta?.edited}
      fallback={data ? "Файл склада не загружен" : "Остатки инструмента для всех проектов"}/>
    <section className="card work-panel catalog-controls" aria-label="Поиск и управление складом">
      <div className="catalog-controls-top">
        <CatalogSearch name="Поиск по складу" value={q} onChange={setQ} inputRef={searchRef} placeholder="Метчик M12, сверло 10, Т15К6"/>
        <button className="btn primary" type="button" onClick={() => setAdding(true)}><Icon name="plus"/>Добавить позицию</button>
      </div>
      <div className="catalog-filters">
        <div className="chips" role="group" aria-label="Вид инструмента">
          <button type="button" className={"chip" + (!kind ? " on" : "")} aria-pressed={!kind} onClick={() => setKind("")}>Все</button>
          {data && Object.entries(data.kinds).map(([k, l]) => <button key={k} type="button" className={"chip" + (kind === k ? " on" : "")}
            aria-pressed={kind === k} onClick={() => setKind(kind === k ? "" : k)}>{l}</button>)}
        </div>
        <div className="chips" role="group" aria-label="Остатки и изменения">
          <button type="button" className={"chip" + (inStock ? " on" : "")} aria-pressed={inStock} onClick={() => setInStock(v => !v)}>Только в наличии</button>
          <button type="button" className={"chip" + (edited ? " on" : "")} aria-pressed={edited} onClick={() => setEdited(v => !v)}>Только изменённые</button>
        </div>
      </div>
      <details className="catalog-management">
        <summary>Управление складом</summary>
        <p className="work-secondary">Изменения общего склада применяются ко всем проектам.</p>
        <div className="catalog-actions">
          <input ref={fileRef} type="file" accept=".xlsx" hidden onChange={selectFile}/>
          <button className="btn" type="button" disabled={busy || loading || !data} onClick={() => fileRef.current?.click()}>{busy ? "Загрузка…" : "Заменить общий склад из XLSX"}</button>
          <button className="btn" type="button" onClick={undo}><Icon name="undo"/>Отменить последнее</button>
          <button className="btn" type="button" onClick={() => setAsk({
            text: "Восстановить предыдущий снимок склада для всех проектов?", yes: "Восстановить",
            go: async () => {
              try { await post("/api/plant/stock/restore-snapshot"); toast("Предыдущий склад восстановлен."); changed(); }
              catch (e) { toast(e.message, true); }
            }
          })}>Восстановить предыдущий склад</button>
          <button className="btn" type="button" onClick={() => setAsk({text: "Вернуть общий склад как в файле? Все правки, добавленные и удалённые позиции будут отменены.", yes: "Вернуть как в файле",
            go: async () => { await post("/api/plant/stock/reset"); toast("Склад возвращён к файлу."); changed(); }})}>Вернуть всё как в файле</button>
        </div>
      </details>
    </section>
    {adding && <AddStock onClose={() => setAdding(false)} kinds={data?.kinds || {}} onAdded={() => { setAdding(false); changed(); toast("Позиция добавлена."); }} toast={toast}/>}
    <CatalogResults data={data} loading={loading} error={error} retry={load} name="Склад инструмента"
      empty="Загрузите файл «Перечень инструмента на складе.xlsx» или добавьте позицию вручную."
      emptyFiltered="Попробуйте часть названия или размер." clearFilters={clearFilters}>
    {data && <table className="tbl catalog-stock">
      <thead><tr><th>Наименование</th><th>Вид</th><th className="numc">Остаток</th><th>Ед.</th><th/></tr></thead>
      <tbody>{data.items.map(s => <tr key={s.key} className={s.edited || s.added ? "edited" : ""}>
        <td>{s.name}{s.added ? <span className="flag">добавлено</span> : s.edited ? <span className="flag">изменено{s.was?.quantity != null ? `, было ${fmt(s.was.quantity)}` : ""}</span> : null}
          {!(s.quantity > 0) && <span className="flag" style={{color: "var(--neg)"}}>нет на складе</span>}</td>
        <td className="tag">{data.kinds[s.kind] || s.kind}</td>
        <td className="numc"><Qty item={s} path="stock" onDone={replace} toast={toast} integer={s.unit === "шт"}/></td>
        <td className="tag">{s.unit}</td>
        <td><div className="rowbtns">
          {s.edited && !s.added && <button className="btn small ghost" type="button" onClick={async () => replace(await post(`/api/plant/stock/${s.key}/reset`))}>Вернуть</button>}
          <button className="btn small ghost danger" type="button" aria-label={"Удалить " + s.name}
            onClick={() => setAsk({text: `Удалить «${s.name}» со склада? Действие можно отменить кнопкой «Отменить последнее».`, yes: "Удалить",
              go: async () => { await del(`/api/plant/stock/${s.key}`); changed(); }})}><Icon name="trash"/></button>
        </div></td>
      </tr>)}</tbody>
    </table>}
    </CatalogResults>
    {!error && data && data.found > data.items.length && <div className="more"><button className="btn" type="button" disabled={loading} onClick={() => load(data.items.length)}>
      Показать ещё ({fmt(data.found - data.items.length)})</button></div>}
    {ask && <CatalogConfirm text={ask.text} yes={ask.yes} onYes={() => ask.go().catch(e => toast(e.message, true))} onClose={() => setAsk(null)}/>}
  </div>;
}

function AddStock({onClose, onAdded, kinds, toast}) {
  const [f, setF] = useState({name: "", unit: "шт", quantity: "1", kind: ""});
  const save = async () => {
    const quantity = Number(f.quantity.replace(",", "."));
    if (!f.quantity.trim() || !Number.isFinite(quantity) || quantity < 0 || (f.unit === "шт" && !Number.isInteger(quantity))) {
      toast("Укажите неотрицательное количество. Для штук используйте целое число.", true);
      return;
    }
    try { await post("/api/plant/stock", {...f, name: f.name.trim(), quantity, kind: f.kind || null}); onAdded(); }
    catch (e) { toast(e.message, true); }
  };
  return <section className="drawer"><h3>Новая позиция склада</h3>
    <div className="form">
      <label>Наименование<input className="inp" value={f.name} autoFocus onChange={e => setF({...f, name: e.target.value})} placeholder="МЕТЧИК М12-6Н"/></label>
      <label>Единица<select className="inp" value={f.unit} onChange={e => setF({...f, unit: e.target.value})}>{["шт", "м", "кг", "компл"].map(u => <option key={u}>{u}</option>)}</select></label>
      <label>Количество<input className="inp num" value={f.quantity} onChange={e => setF({...f, quantity: e.target.value})}/></label>
      <label>Вид<select className="inp" value={f.kind} onChange={e => setF({...f, kind: e.target.value})}><option value="">Определить по названию</option>
        {Object.entries(kinds).map(([k, l]) => <option key={k} value={k}>{l}</option>)}</select></label>
    </div>
    <div className="rowbtns" style={{justifyContent: "flex-start"}}><button className="btn primary" type="button" disabled={!f.name.trim()} onClick={save}>Добавить</button>
      <button className="btn" type="button" onClick={onClose}>Отмена</button></div>
  </section>;
}

/* ---------------- оборудование ---------------- */
const ENV = [["max_diameter_mm", "Наибольший Ø, мм"], ["max_length_mm", "Наибольшая длина, мм"], ["table_mm", "Стол, мм"],
  ["max_part_mm", "Наибольшая деталь Д×Ш×В, мм"], ["max_mass_kg", "Наибольшая масса, кг"], ["range", "Диапазон обработки"]];

function envText(m) {
  const p = [];
  if (m.max_diameter_mm) p.push("Ø" + fmt(m.max_diameter_mm));
  if (m.max_length_mm) p.push("L " + fmt(m.max_length_mm));
  if (m.max_part_mm) p.push(m.max_part_mm);
  if (m.table_mm) p.push("стол " + m.table_mm);
  if (m.range) p.push(m.range);
  if (m.max_mass_kg) p.push("до " + fmt(m.max_mass_kg) + " кг");
  return p.join(" · ");
}

export function MachinesView({toast, onChanged, onOpenSource}) {
  const [q, setQ] = useState("");
  const [section, setSection] = useState("");
  const [kind, setKind] = useState("");
  const [cnc, setCnc] = useState(false);
  const [working, setWorking] = useState(false);
  const [dia, setDia] = useState("");
  const [len, setLen] = useState("");
  const [data, setData] = useState(null);
  const [edit, setEdit] = useState(null);
  const [ask, setAsk] = useState(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState(null);
  const dq = useDebounced(q), dd = useDebounced(dia, 300), dl = useDebounced(len, 300);
  const searchRef = useRef(null);
  const pending = useRef(0);
  const load = async () => {
    const request = ++pending.current;
    const p = new URLSearchParams({q: dq, section, kind});
    if (cnc) p.set("cnc", "true");
    if (working) p.set("working", "true");
    const diameter = readNumberEntry(dd, {positive: true}), length = readNumberEntry(dl, {positive: true});
    if (!diameter.ok || !length.ok) { setLoading(false); return; }
    setLoading(true);
    setError(null);
    if (diameter.value != null) p.set("diameter", diameter.value);
    if (length.value != null) p.set("length", length.value);
    try {
      const next = await get("/api/plant/machines?" + p);
      if (request === pending.current) setData(next);
    } catch (e) {
      if (request === pending.current) setError({message: e.message, offset: 0});
    } finally {
      if (request === pending.current) setLoading(false);
    }
  };
  useEffect(() => { load(); return () => { ++pending.current; }; }, [dq, section, kind, cnc, working, dd, dl]);
  useEffect(() => { searchRef.current?.focus(); }, []);
  const changed = () => { load(); onChanged(); };
  const meta = () => get("/api/plant/machines?limit=1").then(r => setData(x => x && {...x, meta: r.meta})).catch(() => {});
  const replace = m => { setData(d => ({...d, items: d.items.map(x => x.key === m.key ? {...m, fit: x.fit} : x)})); meta(); onChanged(); };
  const undo = async () => { try { await post("/api/plant/machines/undo"); toast("Последнее изменение отменено."); changed(); } catch (e) { toast(e.message, true); } };
  const toggle = async m => { try { replace(await patch(`/api/plant/machines/${m.key}`, {available: !m.available})); } catch (e) { toast(e.message, true); } };

  const clearFilters = () => { setQ(""); setSection(""); setKind(""); setCnc(false); setWorking(false); setDia(""); setLen(""); };
  return <div className="work-section work-catalog">
    <CatalogHeader title="Оборудование предприятия" source={data?.meta?.source} edited={data?.meta?.edited}
      fallback="Параметры, наличие и рабочее пространство станков"/>
    <section className="card work-panel catalog-controls" aria-label="Поиск и управление оборудованием">
      <div className="catalog-controls-top">
        <CatalogSearch name="Поиск станка" value={q} onChange={setQ} inputRef={searchRef} placeholder="Модель или название: 16К20, шлиф, OKUMA"/>
        <button className="btn primary" type="button" onClick={() => setEdit({})}><Icon name="plus"/>Добавить станок</button>
      </div>
      <div className="catalog-filters">
        <div className="catalog-actions" role="group" aria-label="Участок и обработка">
          <select className="inp" aria-label="Участок" value={section} onChange={e => setSection(e.target.value)}>
            <option value="">Все участки</option>{data?.sections.map(s => <option key={s}>{s}</option>)}</select>
          <select className="inp" aria-label="Вид обработки" value={kind} onChange={e => setKind(e.target.value)}>
            <option value="">Любой вид обработки</option>{data && Object.entries(data.kinds).map(([k, l]) => <option key={k} value={k}>{l}</option>)}</select>
        </div>
        <div className="chips" role="group" aria-label="Дополнительные фильтры">
          <button type="button" className={"chip" + (cnc ? " on" : "")} aria-pressed={cnc} onClick={() => setCnc(v => !v)}>Только ЧПУ</button>
          <button type="button" className={"chip" + (working ? " on" : "")} aria-pressed={working} onClick={() => setWorking(v => !v)}>Только в работе</button>
        </div>
        <div className="catalog-fit" role="group" aria-label="Фильтр по габаритам детали">
          <span className="work-secondary">Габариты детали</span>
          <input className="inp num" inputMode="decimal" aria-label="Диаметр детали, мм" placeholder="Ø, мм" value={dia} onChange={e => setDia(e.target.value)}/>
          <input className="inp num" inputMode="decimal" aria-label="Длина детали, мм" placeholder="Длина, мм" value={len} onChange={e => setLen(e.target.value)}/>
        </div>
      </div>
      {(!readNumberEntry(dia, {positive: true}).ok || !readNumberEntry(len, {positive: true}).ok) &&
        <p className="work-feedback" role="alert">Введите положительные габариты. Новый фильтр не применён.</p>}
      <details className="catalog-management">
        <summary>Управление оборудованием</summary>
        <div className="catalog-actions">
          <button className="btn" type="button" onClick={undo}><Icon name="undo"/>Отменить последнее</button>
          <button className="btn" type="button" onClick={() => setAsk({text: "Вернуть весь справочник оборудования как в файле? Все правки будут отменены.", yes: "Вернуть как в файле",
            go: async () => { await post("/api/plant/machines/reset"); toast("Справочник возвращён к файлу."); changed(); }})}>Вернуть всё как в файле</button>
        </div>
      </details>
      {data?.shared_catalog && <a className="btn catalog-source" href={API + "/plant/shared-equipment.pdf"} target="_blank" rel="noreferrer">
        <Icon name="pdf"/>Общий каталог PDF</a>}
    </section>
    {edit && <MachineForm m={edit} kinds={data?.kinds || {}} sections={data?.sections || []} toast={toast}
      onClose={() => setEdit(null)} onSaved={m => { setEdit(null); m ? replace(m) : changed(); }}/>}
    <CatalogResults data={data} loading={loading} error={error} retry={load} name="Оборудование"
      empty="Добавьте станок вручную или загрузите каталог в файлы проекта."
      emptyFiltered="Станков с такими условиями нет. Попробуйте другую модель или уберите часть фильтров." clearFilters={clearFilters}>
    {data && <table className="tbl catalog-machines">
      <thead><tr><th>Модель</th><th>Наименование</th><th>Участок</th><th>Рабочее пространство</th><th className="numc">Кол-во</th><th>Состояние</th><th/></tr></thead>
      <tbody>{data.items.map(m => <tr key={m.key} className={(m.edited || m.added ? "edited " : "") + (!m.available ? "off" : "")}>
        <td className="mono">{m.model}{m.cnc && <div className="tag">ЧПУ {m.cnc}</div>}</td>
        <td>{m.name}{m.added ? <span className="flag">добавлен</span> : m.edited ? <span className="flag">изменён</span> : null}
          <div className="tag">{data.kinds[m.kind] || m.kind}{m.note ? " · " + m.note : ""}</div></td>
        <td className="tag">{m.section}{m.table ? `, табл. ${m.table}` : ""}</td>
        <td>{envText(m) || <span className="tag">не указано</span>}
          {m.fit === null && <div className="tag" style={{color: "var(--warn)"}}>габарит не проверен</div>}
          {m.fit === true && <div className="tag" style={{color: "var(--pos)"}}>помещается</div>}</td>
        <td className="numc"><Qty item={m} path="machines" onDone={replace} toast={toast} integer/></td>
        <td><span className={"st " + (m.available && m.quantity ? "confirmed" : "recheck")}><i aria-hidden="true"/>
          <span>{!m.available ? "Выведен из работы" : m.quantity ? "В работе" : "Нет в наличии"}</span></span>
          <div><button className="btn small ghost" style={{paddingLeft: 0}} type="button" onClick={() => toggle(m)}>{m.available ? "Вывести из работы" : "Вернуть в работу"}</button></div></td>
        <td><div className="rowbtns" style={{flexWrap: "nowrap"}}>
          <button className="btn small" type="button" onClick={() => setEdit(m)}><Icon name="edit"/>Изменить</button>
          {m.source?.file && <button className="btn small ghost" type="button" aria-label="Открыть источник" title={m.source.section}
            data-pdf-return={"machine:" + m.key} onClick={e => onOpenSource({file: m.source.file, page: m.source.page || 1}, e.currentTarget)}><Icon name="pdf"/></button>}
          <button className="btn small ghost danger" type="button" aria-label={"Удалить " + m.model}
            onClick={() => setAsk({text: `Удалить станок ${m.model} из справочника? Отменить можно кнопкой «Отменить последнее».`, yes: "Удалить",
              go: async () => { await del(`/api/plant/machines/${m.key}`); changed(); }})}><Icon name="trash"/></button>
        </div></td>
      </tr>)}</tbody>
    </table>}
    </CatalogResults>
    {ask && <CatalogConfirm text={ask.text} yes={ask.yes} onYes={() => ask.go().catch(e => toast(e.message, true))} onClose={() => setAsk(null)}/>}
  </div>;
}

function MachineForm({m, kinds, sections, onClose, onSaved, toast}) {
  const isNew = !m.key;
  const [f, setF] = useState({section: m.section || sections[0] || "", group: m.group || "", name: m.name || "", model: m.model || "",
    quantity: m.quantity ?? 1, cnc: m.cnc || "", kind: m.kind || "turning", note: m.note || "",
    ...Object.fromEntries(ENV.map(([k]) => [k, m[k] ?? ""]))});
  const set = (k, v) => setF(x => ({...x, [k]: v}));
  const save = async () => {
    const body = {...f, quantity: f.quantity === "" ? null : Math.max(0, Math.round(Number(f.quantity)))};
    for (const k of ["max_diameter_mm", "max_length_mm", "max_mass_kg"]) body[k] = f[k] === "" ? null : Number(String(f[k]).replace(",", "."));
    for (const k of ["table_mm", "max_part_mm", "range", "cnc"]) body[k] = f[k] === "" ? null : f[k];
    try { onSaved(isNew ? (await post("/api/plant/machines", body), null) : await patch(`/api/plant/machines/${m.key}`, body)); }
    catch (e) { toast(e.message, true); }
  };
  return <section className="drawer"><h3>{isNew ? "Новый станок" : `Станок ${m.model}`}</h3>
    <div className="form">
      <label>Модель<input className="inp" value={f.model} onChange={e => set("model", e.target.value)} autoFocus/></label>
      <label>Наименование<input className="inp" value={f.name} onChange={e => set("name", e.target.value)}/></label>
      <label>Вид обработки<select className="inp" value={f.kind} onChange={e => set("kind", e.target.value)}>
        {Object.entries(kinds).map(([k, l]) => <option key={k} value={k}>{l}</option>)}</select></label>
      <label>Участок<input className="inp" list="sections" value={f.section} onChange={e => set("section", e.target.value)}/>
        <datalist id="sections">{sections.map(s => <option key={s} value={s}/>)}</datalist></label>
      <label>Количество, шт<input className="inp num" value={f.quantity} onChange={e => set("quantity", e.target.value.replace(/\D/g, ""))}/></label>
      <label>Система ЧПУ (пусто — универсальный)<input className="inp" value={f.cnc} onChange={e => set("cnc", e.target.value)}/></label>
      {ENV.map(([k, l]) => <label key={k}>{l}<input className={"inp" + (/_mm$|_kg$/.test(k) ? " num" : "")} value={f[k]} placeholder="не указано"
        onChange={e => set(k, e.target.value)}/></label>)}
      <label style={{gridColumn: "1/-1"}}>Примечание<input className="inp" value={f.note} onChange={e => set("note", e.target.value)}/></label>
    </div>
    <p className="was">Пустое поле габарита остаётся пустым: станок попадёт в подбор с пометкой «габарит не проверен».</p>
    <div className="rowbtns" style={{justifyContent: "flex-start"}}>
      <button className="btn primary" type="button" disabled={!(f.model || f.name)} onClick={save}>{isNew ? "Добавить станок" : "Сохранить"}</button>
      {!isNew && m.edited && !m.added && <button className="btn" type="button" onClick={async () => onSaved(await post(`/api/plant/machines/${m.key}/reset`))}>Вернуть как в файле</button>}
      <button className="btn" type="button" onClick={onClose}>Отмена</button>
    </div>
  </section>;
}
