"use client";
import {useEffect, useRef, useState} from "react";
import {DrawingEvidence,PdfView} from "./workspace-parts";
import SyntheticReview from "./synthetic-review";

const ROOT = "/project";
const CRITERIA = {balanced:"Сбалансированный", resources:"Подтверждённые ресурсы", constraints:"Ограничения",
  time:"Расчётное время", cost:"Стоимость", setups:"Количество установов"};
const GENAI = {disabled:"Модель отключена", external_project_blocked:"Передача данных запрещена",
  missing_api_key:"Нет ключа API", provider_unavailable:"Модель недоступна", local_offline_required:"Не подтверждён локальный режим",
  timeout:"Модель не ответила за отведённое время", rate_limit:"Достигнут лимит запросов"};
const labels = {
  material:"Материал", value:"Обозначение материала", source:"Источник", figure:"Номер рисунка", variant:"Исполнение",
  method:"Способ получения", dimensions:"Размеры и допуски", batch:"Размер партии", batch_source:"Основание размера партии",
  diameter_mm:"Диаметр резания, мм", length_mm:"Длина хода, мм", cutting_speed_m_min:"Скорость резания, м/мин",
  feed_mm_rev:"Подача, мм/об", passes:"Проходы", machine_min_rpm:"Мин. обороты", machine_max_rpm:"Макс. обороты",
  actual_rpm:"Рабочие обороты", input_source:"Источник исходных данных", auxiliary_min:"Вспомогательное время, мин",
  service_rest_pct:"Обслуживание и отдых, %", setup_min:"Тпз, мин", t0_min:"Основное время, мин",
  kind:"Тип поверхности", pre_min_mm:"До, мин. мм", pre_max_mm:"До, макс. мм", post_min_mm:"После, мин. мм",
  post_max_mm:"После, макс. мм"
};
const choices = {method:{rolled:"Прокат", forging:"Поковка", casting:"Отливка"},
  kind:{external:"Наружная", internal:"Внутренняя", plane:"Плоскость"}};
const numeric = new Set(["batch","passes","tool_count","incomplete_unit_min","power_kw","swing_mm","blank_mass_kg",
  "blank_length_mm","machine_min_rpm","machine_max_rpm","actual_rpm","cutting_speed_m_min","feed_mm_rev",
  "auxiliary_min","service_rest_pct","setup_min","t0_min","diameter_mm","length_mm","pre_min_mm","pre_max_mm","post_min_mm","post_max_mm"]);
const name = r => r?.name || r?.excerpt || "Нет назначения";
const fmt = n => n == null ? "—" : new Intl.NumberFormat("ru",{maximumFractionDigits:4}).format(n);
const part = r => r.drawing.title || r.drawing.file;
const configured = (p,id) => p.find(x => x.id===id);
const methodLabel = {calculation:"Режим точения",norm:"Норма времени",public:"Справочная оценка"};

function Source({data, pdf}) {
  if (!data) return null;
  if (typeof data === "string") return <small className="source notlink">{data}</small>;
  const caption = [data.file,data.page && "лист "+data.page,data.section].filter(Boolean).join(" · ");
  if (data.file_id && /^[0-9a-f]{20}$/.test(data.file_id)) {
    const href = data.file_id===pdf?.drawing && pdf.url ? pdf.url : "/backend/source/"+data.file_id;
    return <a className="source" href={href+"#page="+(data.page||1)} target="_blank" rel="noreferrer">{caption} ↗</a>;
  }
  return <small className="source notlink">{caption}</small>;
}

export default function Engineering({drawings, initialDrawing, initialFile, activeId, onActive, onExpert, guard, request, post}) {
  const [profiles,setProfiles]=useState([]),[saved,setSaved]=useState([]),[rec,setRec]=useState(null);
  const [drawing,setDrawing]=useState(initialDrawing||""),[file,setFile]=useState(initialFile||null),[profile,setProfile]=useState("");
  const [batch,setBatch]=useState(""),[basis,setBasis]=useState(""),[requirements,setRequirements]=useState("");
  const [criterion,setCriterion]=useState(""),[assist,setAssist]=useState(false),[error,setError]=useState("");
  const [preview,setPreview]=useState(null),[busy,setBusy]=useState(""),[section,setSection]=useState("summary");
  const [dirty,setDirty]=useState(false),[exportOpen,setExportOpen]=useState(false);
  const [evidence,setEvidence]=useState(null);
  const lock=useRef(false), alive=useRef(false);
  const current=rec?.result;
  const reviewed=evidence?.drawing===drawing&&evidence?.file===file?evidence:null;
  const canDevelop=Boolean(reviewed?.result?.has_text&&reviewed.result.operations.length);
  const refresh=async()=>{
    const [p,s]=await Promise.all([request(ROOT+"/profiles"),request(ROOT+"/work")]);
    if(!alive.current) return;
    setProfiles(p);setSaved(s);setProfile(v=>v||p[0]?.id||"");setDrawing(v=>v||drawings[0]?.id||"");
  };
  const selectRecord=(value)=>{
    setRec(value);onActive(value.id);setSection("summary");setPreview(null);setDirty(false);setExportOpen(false);
  };
  useEffect(()=>{
    alive.current=true;
    refresh().catch(e=>alive.current&&setError(e.message));
    if(activeId&&!initialDrawing&&!initialFile) request(ROOT+"/work/"+activeId).then(value=>alive.current&&selectRecord(value))
      .catch(e=>alive.current&&setError(e.message));
    return ()=>{alive.current=false;guard.current=null;};
  },[]);
  useEffect(()=>{
    if(rec||(!drawing&&!file))return;
    let active=true;
    let url;
    const body=file?new FormData():null;
    if(file)body.append("file",file);
    const read=file?request("/drawings/upload",{method:"POST",body}):request("/drawings/"+drawing);
    read.then(result=>{
      if(!active)return;
      url=file?URL.createObjectURL(file):"/backend/source/"+result.id;
      setEvidence({drawing,file,result,pdf:{title:result.file,url:url+"#page=1"}});
    }).catch(err=>{if(active)setEvidence({drawing,file,error:err.message});});
    return ()=>{active=false;if(file&&url)URL.revokeObjectURL(url);};
  },[drawing,file,rec,request]);
  useEffect(()=>{
    const unsaved = dirty || Boolean(preview);
    guard.current=()=>!lock.current&&(!unsaved||window.confirm("Выйти без применения изменений?"));
    if(!unsaved)return;
    const warn=e=>{e.preventDefault();e.returnValue="";};
    window.addEventListener("beforeunload",warn);
    return ()=>window.removeEventListener("beforeunload",warn);
  },[dirty,preview,guard]);
  async function action(label,fn) {
    if(lock.current)return;
    lock.current=true;setBusy(label);setError("");
    try {const value=await fn();return alive.current?value:null;}
    catch(e){if(alive.current)setError(e.message);}
    finally{lock.current=false;if(alive.current)setBusy("");}
  }
  async function create(e) {
    e.preventDefault();
    if(!canDevelop)return;
    const options={drawing_id:file?null:drawing,profile_id:profile,requirements,
      conditions:{assist,...(batch?{batch:Number(batch),batch_source:basis}:{} )},...(criterion?{criterion}:{})};
    const value=await action("Разрабатываю техпроцесс…",async()=>{
      if(!file)return post(ROOT+"/work",options);
      const body=new FormData();body.append("file",file);body.append("options",JSON.stringify(options));
      return request(ROOT+"/work/upload",{method:"POST",body});
    });
    if(value){selectRecord(value);refresh().catch(e=>setError(e.message));}
  }
  async function open(id,version) {
    if(!id||!guard.current?.())return;
    const value=await action("Открываю проект…",()=>request(ROOT+"/work/"+id+(version?"?version="+version:"")));
    if(value)selectRecord(value);
  }
  async function simulate(changes) {
    if(preview)return;
    const body={version:rec.version,...changes};
    const value=await action("Пересчитываю вариант…",()=>post(ROOT+"/work/"+rec.id+"/preview",body));
    if(value){setPreview({...value,body});setSection("whatif");setExportOpen(false);}
  }
  async function apply() {
    const value=await action("Сохраняю новую версию…",()=>post(ROOT+"/work/"+rec.id+"/apply",{...preview.body,token:preview.token}));
    if(value){selectRecord(value);refresh().catch(e=>setError(e.message));}
  }
  function newProject(){
    if(!guard.current?.())return;
    setRec(null);onActive(null);setFile(null);setBatch("");setBasis("");setDirty(false);setExportOpen(false);
  }
  function switchSection(next) {
    if (section===next||lock.current) return;
    if (dirty&&!preview&&!window.confirm("Сбросить несохранённый ввод?")) return;
    if (!preview)setDirty(false);
    setSection(next);
  }
  const pdf={drawing:current?.drawing.id,url:rec?"/backend/project/work/"+rec.id+"/pdf":null};
  const exportResult=()=>action("Готовлю XLSX…",async()=>{
    const res=await fetch(pdf.url.replace(/pdf$/,"export.xlsx")+"?version="+rec.version);
    if(!res.ok)throw new Error((await res.json()).detail||"Ошибка выгрузки");
    const a=document.createElement("a");a.href=URL.createObjectURL(await res.blob());a.download="TechnoAI-project.xlsx";
    a.click();setTimeout(()=>URL.revokeObjectURL(a.href),1000);
  });
  const historical=Boolean(rec?.history?.[0]&&rec.history[0].version!==rec.version);
  const blocked=Boolean(busy||preview||historical);
  return <div className="engineering">
    <div className="card-tools">
      <label>Сохранённые проекты<select value={rec?.id||""} disabled={!!busy} onChange={e=>open(e.target.value)}>
        <option value="">Выберите проект</option>{saved.map(p=><option key={p.id} value={p.id}>{p.title} · {p.profile} · v{p.version}</option>)}
      </select></label>
      {rec&&<button className="btn" disabled={!!busy} onClick={newProject}>Новый проект</button>}
      {rec?.history?.length>1&&<label>Версия<select value={rec.version} disabled={!!busy} onChange={e=>open(rec.id,e.target.value)}>
        {rec.history.map(v=><option key={v.version} value={v.version}>v{v.version} · {v.event}</option>)}</select></label>}
    </div>
    {error&&<p role="alert" className="message error">{error}</p>}
    {busy&&<p role="status" className="message">{busy}</p>}
    {!rec&&<form className="panel wide" onSubmit={create} onChange={()=>setDirty(true)}>
      <h2>Новый проект</h2>
      <div className="fields">
        <label>Чертёж из каталога<select value={drawing} disabled={!!file||!!busy} onChange={e=>setDrawing(e.target.value)}>
          <option value="">Выберите деталь</option>{drawings.map(d=><option key={d.id} value={d.id}>{d.title}</option>)}</select></label>
        <label>{file?"Заменить PDF":"Или загрузите PDF"}<input type="file" accept=".pdf,application/pdf" disabled={!!busy}
          onChange={e=>{const next=e.target.files[0];e.target.value="";if(next){setEvidence(null);setFile(next);}}}/>{file?.name}</label>
        <label>Предприятие<select required value={profile} disabled={!!busy} onChange={e=>setProfile(e.target.value)}>
          {profiles.map(p=><option key={p.id} value={p.id}>{p.name}</option>)}</select></label>
      </div>
      {file&&<button type="button" className="btn" disabled={!!busy} onClick={()=>{setEvidence(null);setFile(null);setDirty(true);}}>Выбрать чертёж из каталога</button>}
      <p className="subtle">Предприятие определяет, по каким справочникам искать оборудование и инструмент. {configured(profiles,profile)?.description}</p>
      {reviewed?.error?<p role="alert" className="message error">{reviewed.error}</p>:
        reviewed?.result?<div>
          <p>Исходный чертёж · <a href={reviewed.pdf.url} target="_blank" rel="noreferrer">{reviewed.result.file} ↗</a></p>
          <details className="packet" key={reviewed.pdf.url} open={file?true:undefined}>
            <summary>Сверить чертёж и распознанные поля</summary>
            <DrawingEvidence drawing={reviewed.result} pdf={reviewed.pdf}/>
          </details>
          {!canDevelop&&<p className="message">Данных для чернового маршрута пока недостаточно. Выберите другой чертёж или PDF.</p>}
        </div>:(drawing||file)&&<p role="status">Читаю чертёж…</p>}
      <details className="packet"><summary>Условия заказа · необязательно</summary>
        <p>Размер партии и его источник нужны для расчёта времени на деталь с учётом наладки. Для построения маршрута их можно оставить пустыми.</p>
        <div className="fields"><label>Размер партии, если известен<input type="number" min="1" step="1" value={batch} onChange={e=>setBatch(e.target.value)}/></label>
        <label>Основание партии<input required={!!batch} maxLength={400} value={basis} onChange={e=>setBasis(e.target.value)}/></label></div>
        <label>Дополнительные требования<textarea maxLength={2000} value={requirements} onChange={e=>setRequirements(e.target.value)}/></label>
      </details>
      <details className="packet"><summary>Сравнение и локальная модель · необязательно</summary>
        <label>Критерий сравнения<select value={criterion} disabled={!!busy} onChange={e=>setCriterion(e.target.value)}>
          <option value="">По профилю</option>{Object.entries(CRITERIA).map(([k,v])=><option key={k} value={k}>{v}</option>)}</select></label>
        <label className="check"><input type="checkbox" checked={assist} onChange={e=>setAssist(e.target.checked)}/>Использовать настроенную локальную модель</label>
      </details>
      <button className="btn primary" disabled={!!busy||!profile||!canDevelop}>Построить черновой маршрут</button>
    </form>}
    {current&&<>
      <section className="panel eng-summary">
        <div className="page-head"><div className="page-title"><h2>{part(current)}</h2>
          <p>{current.preset.name} · профиль v{current.preset.version} · проект v{rec.version}</p></div>
          <button className="btn" disabled={!!busy||!!preview||dirty} onClick={()=>setExportOpen(v=>!v)}>Предпросмотр XLSX</button></div>
        <div className="card-tools">
          <span className="notice">Требует проверки инженером</span>
          {historical&&<span className="notice">Историческая версия</span>}
          <span className="subtle">{current.genai.status==="completed"?"GenAI · "+current.genai.provider:
            current.genai.status==="fallback"?"Программные правила · "+(GENAI[current.genai.fallback_reason]||"ответ модели не применён"):"Программные правила"}</span>
          {!current.drawing.temporary&&<button className="btn" disabled={!!busy} onClick={()=>guard.current?.()&&onExpert(current.drawing.id)}>Настроить операции вручную</button>}
        </div>
        {exportOpen&&<div className="packet">
          <p>Проект v{rec.version}. Сверенных операций {current.operations.filter(o=>o.review_applies).length} из {current.operations.length}.
             Вопросов {current.summary.questions}. Рекомендации и доступные расчёты выгружаются со статусами проверки.</p>
          <button className="btn primary" disabled={!!busy||!!preview||dirty} onClick={exportResult}>Скачать проект XLSX</button>
        </div>}
      </section>
      <nav className="eng-tabs" aria-label="Разделы разработки">
        {Object.entries({summary:"Сводка",route:"Маршрут",questions:"Замечания",comparison:"Сравнение",whatif:"What-If",sources:"Источники"})
          .map(([k,v])=><button key={k} className="btn" aria-pressed={section===k} onClick={()=>switchSection(k)}>{v}</button>)}
      </nav>
      {section==="summary"&&<section className="panel">
        <div className="eng-stats"><p><b>{current.operations.length}</b> операций</p><p><b>{current.summary.with_unit_time}</b> с Тшт</p>
          <p><b>{current.metrics.recommendations}</b> рекомендаций</p><p><b>{current.summary.questions}</b> вопросов</p></div>
        <p>Материал — {current.material.value||"нужны данные"}. Исполнение — {current.variant?current.variant.variant+", рис. "+current.variant.figure:"не определено"}.</p>
        <p>Заготовка — {current.blank?.title||"нужны данные"}. {current.blank?.selection?.dimensions}</p>
        <p>Партия — {current.production.batch.value??"не задана"}.</p>
        {current.order_requirements&&<p>Требования заказа — {current.order_requirements}</p>}
        <details className="packet"><summary>Статусы этапов</summary><ul>
          {Object.entries(current.steps).map(([k,v])=><li key={k}>{STEP_NAMES[k]||k} — {v}</li>)}</ul></details>
      </section>}
      {section==="sources"&&<section className="panel">
        <PdfView data={{title:current.drawing.file,url:pdf.url}}/>
        <h3>Чертёж и требования</h3><ul>{current.facts.map(f=><li key={f.label}>{f.label} — {f.value} <Source data={f.source} pdf={pdf}/></li>)}</ul>
        <h3>Источники проекта</h3><ul>{current.sources.map(s=><li key={s.id}>{s.name} · {s.role} · {s.status}</li>)}</ul>
      </section>}
      {section==="route"&&<section className="panel">
        <h2>Предварительный маршрут</h2>{current.operations.map(o=><details key={o.id} className="packet">
          <summary>{o.number} · {o.title}</summary>
          <p>Станок — {name(o.machine)}{o.machine?" ("+o.machine_status+")":""}. Инструмент — {name(o.tool)}{o.tool?" ("+o.tool_status+")":""}.</p>
          <p>{o.needs} {o.invalidated}</p><p>Тшт {fmt(o.unit_min)} · Тпз {fmt(o.setup_min)} · Тшт-к {fmt(o.time?.t_unit_calc_min)} мин</p>
          {(o.previous_machine||o.previous_tool)&&<p>Прежний выбор для повторной сверки: {name(o.previous_machine)} · {name(o.previous_tool)}.</p>}
          <Source data={o.source} pdf={pdf}/><Source data={o.machine?.source||o.machine} pdf={pdf}/><Source data={o.tool?.source} pdf={pdf}/>
          <p>{o.review_applies?"Сверено в исходном экспертном решении":"Назначение требует проверки"}</p>
          {o.turning_scope&&<div className="packet">
            <p>Для 010 проверьте привязку поверхности к переходу, паспорт станка, инструмент и источники режимов. Тпз требует отдельной карты наладки или замера.</p>
            <Source data={o.turning_scope.surface_candidate?.source} pdf={pdf}/>
            <Source data={o.turning_scope.variant_source} pdf={pdf}/>
            {o.allowance_review&&<p>Проверка припуска — {fmt(o.allowance_review.min_mm_on_surface)}–{fmt(o.allowance_review.max_mm_on_surface)} мм на сторону. {o.allowance_review.note}</p>}
            {o.time?.setup_source&&<p>Основание Тпз — {o.time.setup_source}.</p>}
          </div>}
          <details><summary>Параметры расчёта</summary><ul>{Object.entries(o.parameters||{}).filter(([,v])=>v.value!==null).map(([k,v])=>
            <li key={k}>{labels[k]||k} — {String(v.value)}{v.source?" · "+v.source:""}</li>)}</ul></details>
          <ul>{current.recommendations.filter(r=>r.operation===o.id).map((r,i)=><li key={i}>
            <strong>{r.decision}</strong> · {r.origin==="genai_selection"?"GenAI":"Правила"}. {r.basis} {r.limits.join(" ")}</li>)}</ul>
          <p>Варианты станков — {o.equipment.map(name).join(", ")||"нет"}.</p>
          <p>Совпадения по типу инструмента — {o.tools.map(name).join(", ")||"нет классифицированных кандидатов"}. Снимок склада не подтверждает текущее наличие.</p>
        </details>)}
        {Object.keys(current.allowances).length>0&&<details className="packet"><summary>Расчёты припуска</summary><ul>
          {Object.entries(current.allowances).map(([k,v])=><li key={k}>{k} · {v.result?
            fmt(v.result.min_mm_on_surface)+"–"+fmt(v.result.max_mm_on_surface)+" мм":v.status}</li>)}</ul></details>}
      </section>}
      {section==="questions"&&<Questions key={rec.id+":"+rec.version} result={current} disabled={blocked}
        onEdit={setDirty} onSend={(answers)=>simulate({answers})}/>}
      {section==="comparison"&&<section className="panel">
        <h2>Варианты назначения оборудования</h2><p>Варианты сохраняют последовательность операций. Расчёт времени для другого станка требует исходных данных.</p>
        <label>Критерий<select disabled={blocked} value={current.comparison.criterion} onChange={e=>simulate({criterion:e.target.value})}>
          {Object.entries(CRITERIA).map(([k,v])=><option key={k} value={k}>{v}{current.comparison.criteria[k].available?"":" · недостаточно данных"}</option>)}</select></label>
        <p className="subtle">{current.comparison.criteria[current.comparison.criterion].note}</p>
        <Comparison a={current.comparison}/>
        {!current.alternatives.length&&<p>Альтернативных назначений в профиле нет.</p>}
        {current.alternatives.map(v=><details className="packet" key={v.operation+v.machine.key}>
          <summary>{v.number} · {name(v.machine)}</summary><p>{name(v.previous)} → {name(v.machine)}. {v.basis}</p>
          <Source data={v.machine.source||v.machine} pdf={pdf}/>
          <p>{v.invalidates_time?"Потребуется пересчитать время операции.":"Сопоставимое время отсутствует."}</p>
          <button className="btn" disabled={blocked} onClick={()=>simulate({assignments:{[v.operation]:v.machine.key}})}>Сравнить назначение</button>
        </details>)}
      </section>}
      {section==="whatif"&&<section className="panel">
        <h2>Моделирование условий</h2>
        {preview?<><p className="notice">Предварительный вариант · ещё не сохранён</p>
          <p>{preview.result.preset.name}</p><Comparison a={preview.diff.before} b={preview.diff.after} comparable={preview.diff.time_comparable}/>
          {preview.diff.operations.length?<ul>{preview.diff.operations.map(d=><li key={d.operation}>
            <b>{d.title}</b>{d.warning?" · "+d.warning:""}{d.changes.machine?" · "+d.changes.machine.map(name).join(" → "):""}
            {d.changes.tool?" · "+d.changes.tool.map(name).join(" → "):""}
            {d.changes.t_unit_calc_min?" · Тшт-к "+d.changes.t_unit_calc_min.map(fmt).join(" → "):""}
          </li>)}</ul>:<p>Назначения и времена операций не изменились.</p>}
          <ul>{preview.diff.new_questions.map(q=><li key={q.id}>{q.message}</li>)}</ul>
          <div className="actions"><button className="btn primary" disabled={!!busy} onClick={apply}>Применить как новую версию</button>
            <button className="btn" disabled={!!busy} onClick={()=>{setPreview(null);setDirty(false);}}>Отменить симуляцию</button></div>
        </>:<Scenario key={rec.version} result={current} profiles={profiles} disabled={blocked}
             onSimulate={simulate} onEdit={setDirty}/>}
      </section>}
    </>}
    <SyntheticReview post={post}/>
    <ProfileManager profiles={profiles} request={request} post={post} refresh={refresh} busy={!!busy}/>
  </div>;
}

const STEP_NAMES={drawing:"Чертёж",requirements:"Требования",blank:"Заготовка",route:"Маршрут",
  equipment:"Станки",tools:"Инструмент",allowances:"Припуски",cutting:"Режимы",time:"Время",validation:"Проверка",summary:"Сводка"};

function Comparison({a,b,comparable}) {
  const rows=[["Операции","operations"],["Операции со станком кандидатом","with_candidate"],
    ["Явно доступные станки","available_machines"],["Операции с Тшт","calculated"],["Полное время, мин/шт.","time"]];
  return <table className="eng-table"><thead><tr><th>Показатель</th><th>{b?"Исходное":"Текущее"}</th>{b&&<th>Изменённое</th>}</tr></thead>
    <tbody>{rows.map(([label,k])=><tr key={k}><th scope="row">{label}</th><td>{fmt(a[k])}</td>{b&&<td>{fmt(b[k])}</td>}</tr>)}</tbody>
    {b&&!comparable&&<caption>Полное время вариантов нельзя сопоставить по имеющимся данным.</caption>}
  </table>;
}

function Scenario({result,profiles,disabled,onSimulate,onEdit}) {
  const [kind,setKind]=useState("equipment"),[chosen,setChosen]=useState([]),[profile,setProfile]=useState("");
  const [batch,setBatch]=useState(""),[source,setSource]=useState("");
  const field=kind==="tools"?"tool":"machine";
  const resources=[...new Map(result.operations.flatMap(o=>[
    ...(o[field]?[o[field]]:[]),...(o[kind]||[]),
  ]).map(r=>[r.key,r])).values()];
  function submit(e){
    e.preventDefault();
    const change=kind==="profile"?{profile_id:profile}:kind==="batch"?{answers:{batch:Number(batch),batch_source:source}}:
      {[kind==="equipment"?"equipment_out":"tools_out"]:chosen};
    onSimulate(change);
  }
  return <form onSubmit={submit} onChange={()=>onEdit(true)}>
    <label>Ситуация<select value={kind} disabled={disabled} onChange={e=>{setKind(e.target.value);setChosen([]);}}>
      <option value="equipment">Недоступен станок</option><option value="tools">Недоступен инструмент</option>
      <option value="batch">Изменилась партия</option><option value="profile">Смена предприятия</option></select></label>
    {["equipment","tools"].includes(kind)&&<fieldset disabled={disabled}>
      <legend>Исключить из проекта</legend>{resources.map(r=><label key={r.key} className="check"><input type="checkbox"
        checked={chosen.includes(r.key)} onChange={e=>setChosen(xs=>e.target.checked?[...xs,r.key]:xs.filter(x=>x!==r.key))}/>{name(r)}</label>)}
      {!resources.length&&<p>В текущем варианте нет ресурсов этого вида.</p>}
    </fieldset>}
    {kind==="batch"&&<div className="fields"><label>Новая партия<input type="number" min="1" step="1" required value={batch}
      onChange={e=>setBatch(e.target.value)}/></label><label>Основание<input required value={source} maxLength={400} onChange={e=>setSource(e.target.value)}/></label></div>}
    {kind==="profile"&&<label>Другой профиль<select required value={profile} onChange={e=>setProfile(e.target.value)}>
      <option value="">Выберите предприятие</option>{profiles.filter(p=>p.id!==result.preset.id).map(p=>
        <option value={p.id} key={p.id}>{p.name}</option>)}</select></label>}
    <div className="actions"><button className="btn primary" disabled={disabled||(["equipment","tools"].includes(kind)&&!chosen.length)}>
      Рассчитать симуляцию</button><button type="button" className="btn" onClick={()=>{setChosen([]);setProfile("");setBatch("");setSource("");onEdit(false);}}>Очистить ввод</button></div>
    <button type="button" className="btn" disabled={disabled} onClick={()=>onSimulate({})}>Пересчитать по текущим источникам</button>
  </form>;
}

function Questions({result,disabled,onEdit,onSend}) {
  const [fields,setFields]=useState({}),[surface,setSurface]=useState("");
  const [opened,setOpened]=useState("");
  function edit(q,key,value) {setFields(v=>({...v,[q]:{...v[q],[key]:value}}));onEdit(true);}
  function submit(e,q){
    e.preventDefault();
    const values=Object.fromEntries(Object.entries(fields[q.id]||{}).filter(([,v])=>v!=="").map(([k,v])=>[k,numeric.has(k)?Number(v):v]));
    if(q.id==="batch")onSend(values);
    else if(q.id==="allowances")onSend({allowances:{[surface]:values}});
    else if(["variant","blank","material"].includes(q.id))onSend({[q.id]:values});
    else {
      const [,operation,method]=q.id.split(".");
      onSend({operations:{[operation]:{[method]:values}}});
    }
  }
  return <section className="panel"><h2>Центр замечаний</h2>
    {result.issues.map((v,i)=><p key={i} className="message">{v}</p>)}
    {result.profile_limits.map((v,i)=><p key={i} className="message">{v}</p>)}
    {result.questions.map(q=>{
      const method=q.id.split(".")[2];
      const supported=["batch","material","variant","blank","allowances"].includes(q.id)||
        (q.fields.length>0&&q.id.startsWith("operations.")&&["calculation","norm"].includes(method));
      const expected=q.id==="blank"?["method","dimensions","source"]:
        q.id==="allowances"?["kind","pre_min_mm","pre_max_mm","post_min_mm","post_max_mm","input_source"]:q.fields;
      const renderFields=methodLabel[method]&&!expected.includes("input_source")?[...expected,"input_source"]:expected;
      return <div key={q.id} className="packet"><p><strong>{q.status}</strong> · {q.message}</p>
        {q.fields.length>0&&<small>{q.fields.map(k=>labels[k]||k).join(" · ")}</small>}
        {supported&&opened!==q.id&&<div className="actions"><button className="btn" disabled={disabled}
          onClick={()=>{if(Object.keys(fields[opened]||{}).length&&!window.confirm("Сбросить текущий ввод?"))return;
            setFields({});setSurface("");setOpened(q.id);onEdit(false);}}>Уточнить</button></div>}
        {supported&&opened===q.id&&<form onSubmit={e=>submit(e,q)}>
          <div className="fields">
            {q.id==="allowances"&&<label>Поверхность или переход<input required value={surface} maxLength={100}
              onChange={e=>{setSurface(e.target.value);onEdit(true);}}/></label>}
            {renderFields.map(k=><label key={k}>{labels[k]||k}
              {choices[k]?<select required value={fields[q.id]?.[k]||""} onChange={e=>edit(q.id,k,e.target.value)}>
                <option value="">Укажите вариант</option>{Object.entries(choices[k]).map(([v,label])=><option key={v} value={v}>{label}</option>)}</select>:
                <input required={["batch","batch_source","source","figure","variant","value","dimensions","input_source"].includes(k)}
                  type={numeric.has(k)?"number":"text"} step={["batch","passes"].includes(k)?"1":"any"}
                  maxLength={400} value={fields[q.id]?.[k]||""} onChange={e=>edit(q.id,k,e.target.value)}/>}
            </label>)}
          </div>
          <div className="actions"><button className="btn primary" disabled={disabled}>Пересчитать с уточнением</button>
            <button type="button" className="btn" onClick={()=>{setOpened("");setFields({});onEdit(false);}}>Отмена</button></div>
        </form>}
      </div>;
    })}
  </section>;
}

function ProfileManager({profiles,request,post,refresh,busy}) {
  const [profile,setProfile]=useState(""),[shown,setShown]=useState(null),[json,setJson]=useState("");
  const [error,setError]=useState(""),[pending,setPending]=useState(false),[editing,setEditing]=useState(false);
  const run=async fn=>{setPending(true);setError("");try{await fn();}catch(e){setError(e.message);}finally{setPending(false);}};
  const load=(id)=>run(async()=>{setProfile(id);setShown(null);setJson("");setEditing(false);
    if(id){const data=await request(ROOT+"/profiles/"+id);setShown(data);setJson(JSON.stringify(data.config,null,2));}});
  const save=()=>run(async()=>{
    const config=JSON.parse(json);
    const base=editing&&shown&&!shown.profile.builtin?ROOT+"/profiles/"+profile+"?version="+shown.profile.version:ROOT+"/profiles";
    const value=await post(base,config);
    await refresh();const data=await request(ROOT+"/profiles/"+value.id);
    setProfile(value.id);setShown(data);setJson(JSON.stringify(data.config,null,2));setEditing(false);
  });
  const copy=()=>run(async()=>{
    const value=await post(ROOT+"/profiles/"+profile+"/copy",{});await refresh();
    const data=await request(ROOT+"/profiles/"+value.id);setProfile(value.id);setShown(data);setEditing(false);
    setJson(JSON.stringify(data.config,null,2));
  });
  function download() {
    const blob=new Blob([JSON.stringify(shown.config,null,2)],{type:"application/json"});
    const a=document.createElement("a");a.href=URL.createObjectURL(blob);a.download=profile+".json";a.click();
    setTimeout(()=>URL.revokeObjectURL(a.href),1000);
  }
  return <details className="panel eng-profiles"><summary>Профили предприятий</summary>
    <div className="fields"><label>Состав профиля<select value={profile} disabled={busy||pending} onChange={e=>load(e.target.value)}>
      <option value="">Выберите профиль</option>{profiles.map(p=><option value={p.id} key={p.id}>{p.name} · v{p.version}</option>)}</select></label></div>
    {shown&&<><p>{shown.profile.description} Строк оборудования: {shown.profile.counts.equipment}. Позиций инструмента: {shown.profile.counts.tools}.</p>
      <p>Участки — {shown.config.sections.join(", ")||"нет данных"}. Технологии — {shown.config.technologies.join(", ")||"нет данных"}.</p>
      <p>Ограничения — {shown.config.limits.join(" ")||"не заданы"}.</p>
      <div className="actions"><button type="button" className="btn" disabled={busy||pending} onClick={copy}>Копировать профиль</button>
        <button type="button" className="btn" onClick={download}>Экспорт JSON</button>
        {!shown.profile.builtin&&<button type="button" className="btn" onClick={()=>setEditing(true)}>Редактировать</button>}</div></>}
    <div className="actions"><button className="btn" disabled={busy||pending} onClick={()=>{setShown(null);setProfile("");setJson(JSON.stringify({
      name:"",production:"",equipment:[],tools:[]},null,2));setEditing(true);}}>Создать профиль</button>
      <label className="upload btn">Импорт JSON<input type="file" accept=".json,application/json" aria-label="Импорт профиля JSON"
        disabled={busy||pending} onChange={async e=>{const f=e.target.files[0];if(!f)return;
          e.target.value="";await run(async()=>{setJson(await f.text());setShown(null);setProfile("");setEditing(true);});}}/></label></div>
    {editing&&<><label>Конфигурация JSON<textarea value={json} rows={10} onChange={e=>setJson(e.target.value)}/></label>
      <div className="actions"><button className="btn primary" disabled={busy||pending} onClick={save}>Проверить и сохранить</button>
        <button className="btn" onClick={()=>setEditing(false)}>Отмена</button></div></>}
    {pending&&<p role="status">Обрабатываю профиль…</p>}{error&&<p role="alert" className="message error">{error}</p>}
  </details>;
}
