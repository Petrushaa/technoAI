"use client";
import {useEffect, useState} from "react";
import Icon, {Status} from "./icons";
import {API, get, post, patch, fmt} from "../api.mjs";

const ROLE = {"Чертёж": "pdf", "Техническое задание": "task", "Каталог оборудования": "machine", "Склад инструмента": "box", "Методика": "book"};

export function StartView({projects, onCreate, onOpen, toast}) {
  const [name, setName] = useState("Хакатон Сбер — комплект задания");
  const [kit, setKit] = useState(null);
  const [busy, setBusy] = useState(false);
  const loadKit = () => { setKit(null); get("/api/project").then(setKit).catch(e => setKit({files: [], error: e.message})); };
  useEffect(loadKit, []);
  const files = kit?.files || [];
  const drawings = files.filter(f => f.role === "Чертёж").length;
  return <div className="pane"><div className="hero">
    <h1>Проект — это заказ: все детали комплекта и данные завода</h1>
    <p>Программа разложит комплект задания по проекту, посчитает по каждой детали восемь шагов ТЗ — от заготовки до Тшт и Тпз —
      и покажет, что нужно проверить. Вы сверяете и подтверждаете; ничего не становится окончательным без вас.</p>
    <div className="kit" aria-label="Файлы комплекта">
      {!kit && <div className="f">Читаю файлы комплекта…</div>}
      {kit?.error && <div className="f">Не удалось прочитать комплект: {kit.error} <button className="btn small" type="button" onClick={loadKit}>Повторить</button></div>}
      {kit && !kit.error && files.length === 0 && <div className="f">Комплект не найден. Положите файлы задания в папку «Приложение к заданию» рядом с программой и обновите страницу.</div>}
      {files.map(f => <div className="f" key={f.id}><Icon name={ROLE[f.role] || "file"}/><b>{f.name}</b><small>{f.role || "прочее"}</small></div>)}
    </div>
    <div className="create">
      <input className="inp" aria-label="Название проекта" value={name} onChange={e => setName(e.target.value)}/>
      <button className="btn primary big" type="button" disabled={busy || drawings === 0}
        onClick={async () => { setBusy(true); try { await onCreate(name); } catch (e) { toast(e.message, true); } finally { setBusy(false); } }}>
        {busy ? <span className="spin" aria-hidden="true"/> : <Icon name="plus"/>}Создать проект из комплекта</button>
    </div>
    {drawings > 0 && <p className="was">Найдено чертежей: {drawings}. Каждый станет деталью проекта.</p>}
    {projects.length > 0 && <>
      <h2 className="section-title">Открыть проект</h2>
      <div className="cards">{projects.map(p => <button className="pcard" type="button" key={p.id} onClick={() => onOpen(p.id)}>
        <span className="t">{p.name}</span>
        <span className="was">изменён {new Date(p.updated).toLocaleString("ru")}</span>
      </button>)}</div>
    </>}
  </div></div>;
}

export function Overview({ov, onOpenStep, onRunAll, running, onOpen}) {
  const s = ov.stats;
  return <div className="page">
    <div className="part-head"><h1>{ov.project.name}</h1><span className="sub">{ov.params.production || "тип производства не прочитан"} · Кз {fmt(ov.params.load_factor) || "—"} · партия {ov.params.batch || "не задана"}</span></div>
    <div className="lead">
      <span className="big">{s.steps_confirmed}<small> из {s.steps_total}</small></span>
      <p>шагов сверено по {ov.parts.length} деталям · операций с подтверждёнными Тшт и Тпз: {s.confirmed_ops} из {s.ops}</p>
    </div>
    {!ov.parts.some(p => p.started) && <section className="action">
      <div><h2>Посчитать все детали</h2><p className="what">Программа пройдёт восемь шагов по всем {ov.parts.length} деталям: заготовка, маршрут, станки, припуски,
        инструмент, режимы, окончательный маршрут, нормы. Потом останется сверить.</p></div>
      <div className="btns"><button className="btn primary big" type="button" disabled={running} onClick={onRunAll}>
        {running ? <span className="spin" aria-hidden="true"/> : <Icon name="play"/>}Посчитать все детали</button></div>
    </section>}
    <h2 className="section-title">Детали</h2>
    <div className="cards">{ov.parts.map(p => {
      const next = p.steps.find(x => x.state !== "confirmed") || p.steps[7];
      return <div className="pcard" key={p.id}>
        <span className="t"><Icon name="part"/>{p.title}<small>{p.type_label}</small></span>
        <div className="track" aria-label={`Сверено шагов: ${p.done} из 8`}>{p.steps.map(x => <i key={x.n} className={x.state} title={`${x.n} ${x.title}: ${x.label}`}/>)}</div>
        <span className="was">Сверено {p.done} из 8 · следующий: {next.n} {next.title}</span>
        <div className="rowbtns" style={{justifyContent: "flex-start"}}>
          <button className="btn small primary" type="button" onClick={() => onOpenStep(p.id, next.n)}>Открыть шаг {next.n}</button>
          <button className="btn small ghost" type="button" onClick={() => onOpen({type: "drawing", part: p.id, title: p.file, file: p.file, page: 1})}><Icon name="pdf"/>Чертёж</button>
        </div>
      </div>;
    })}</div>
    <h2 className="section-title">Что дальше</h2>
    <div className="note">Внизу — панель «Проверить»: все пустые поля и вопросы по проекту, с переходом к месту. Склад и оборудование можно править в разделе
      «Данные завода»: подбор сразу учитывает изменения, а уже сверенные шаги помечаются «Требует повторной сверки».</div>
  </div>;
}

export function TaskView({ov, onChanged, toast}) {
  const [batch, setBatch] = useState(ov.params.batch ?? "");
  useEffect(() => setBatch(ov.params.batch ?? ""), [ov.params.batch]);
  const save = async () => {
    const v = batch === "" ? null : Math.round(Number(batch));
    if (v === (ov.params.batch ?? null)) return;
    if (v != null && !(v >= 1)) { toast("Партия — целое число от 1.", true); return; }
    try { await patch(`/api/ws/projects/${ov.project.id}`, {batch: v}); onChanged(); toast("Размер партии сохранён. Тшт-к пересчитан."); } catch (e) { toast(e.message, true); }
  };
  return <div className="page">
    <div className="part-head"><h1>Техническое задание</h1><span className="sub">{ov.task.file}</span></div>
    <h2 className="section-title">Параметры проекта</h2>
    <dl className="kv">
      <dt>Тип производства</dt><dd>{ov.task.production || "не прочитан"} <span className="was">из ТЗ</span></dd>
      <dt>Коэффициент загрузки</dt><dd className="mono">{fmt(ov.task.load_factor) || "—"} <span className="was">из ТЗ</span></dd>
      <dt><label htmlFor="batch">Размер партии, шт</label></dt>
      <dd style={{display: "flex", gap: 8, alignItems: "center", flexWrap: "wrap"}}>
        <input id="batch" className={"inp num" + (batch === "" ? " empty" : "")} style={{maxWidth: 140}} value={batch} placeholder="не задан"
          onChange={e => setBatch(e.target.value.replace(/\D/g, ""))} onBlur={save} onKeyDown={e => e.key === "Enter" && e.currentTarget.blur()}/>
        <span className="reason">В ТЗ не указан. Нужен только для Тшт-к = Тшт + Тпз / партия.</span></dd>
    </dl>
    <h2 className="section-title">Текст ТЗ</h2>
    <div className="paras">{ov.task.paragraphs.length ? ov.task.paragraphs.map((p, i) => <p key={i}>{p}</p>) : <p>Текст ТЗ не прочитан.</p>}</div>
  </div>;
}

export function ReleaseView({ov}) {
  const draft = ov.problems.length > 0 || ov.stats.confirmed_ops < ov.stats.ops;
  const base = `${API}/ws/projects/${ov.project.id}`;
  return <div className="page">
    <div className="part-head"><h1>Выпуск документов</h1></div>
    {draft && <div className="note warn" style={{marginBottom: 16}}><b>Черновик.</b> Не всё сверено: вопросов в панели «Проверить» — {ov.problems.length}, операций с подтверждёнными Тшт и Тпз —
      {" "}{ov.stats.confirmed_ops} из {ov.stats.ops}. Документы выгрузятся с пометкой «Черновик, требует проверки технологом».</div>}
    <section className="action">
      <div><h2>Сводная таблица Тшт и Тпз</h2><p className="what">Все детали и операции: То, Тв, а, Тшт, Тпз, Тшт-к и статус сверки. Прямой ответ на цель ТЗ.</p></div>
      <div className="btns"><a className="btn primary big" href={`${base}/export/summary.xlsx`} download><Icon name="out"/>Скачать сводную XLSX</a></div>
    </section>
    <h2 className="section-title">XLSX по деталям</h2>
    <div className="cards">{ov.parts.map(p => <div className="pcard" key={p.id}>
      <span className="t">{p.title}<small>сверено {p.done} из 8</small></span>
      <a className="btn" href={`${base}/parts/${p.id}/export.xlsx`} download><Icon name="out"/>Скачать XLSX</a>
    </div>)}</div>
    <h2 className="section-title">Ещё не готово</h2>
    <div className="note">Маршрутная карта по ГОСТ 3.1118 и пояснительная записка через агента GigaCowork запланированы, но в этой версии их нет.</div>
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

export function DrawingView({tab}) {
  const url = `${API}/source/${tab.part}#page=${tab.page || 1}`;
  return <div className="pdf">
    <div className="bar"><Icon name="pdf"/><span>{tab.file}{tab.page ? ` · лист ${tab.page}` : ""}</span>{tab.excerpt && <span className="was">«{tab.excerpt}»</span>}
      <span className="spacer"/><a href={url} target="_blank" rel="noreferrer">Открыть в новой вкладке ↗</a></div>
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
