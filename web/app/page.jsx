"use client";
import {useEffect,useRef,useState} from "react";
import ReferenceCalc from "./reference-calc";
import {Icon,Badge,PartCatalog,PdfView,SourceDrawer} from "./workspace-parts";

const API="/backend";
const nf=new Intl.NumberFormat("ru",{maximumFractionDigits:4});
const num=v=>v==null?"—":nf.format(v);
const turnFields=[
 ["diameter_mm","Диаметр, мм"],["length_mm","Длина хода с врезанием/перебегом, мм"],
 ["cutting_speed_m_min","Заданная скорость, м/мин"],["feed_mm_rev","Подача, мм/об"],["passes","Число проходов"],
 ["machine_min_rpm","Мин. станка, об/мин"],["machine_max_rpm","Макс. станка, об/мин"],["actual_rpm","Выбранные обороты, об/мин"],
 ["auxiliary_min","Вспомогательное время, мин"],["service_rest_pct","Обслуживание и отдых, %"],
 ["setup_min","Тпз на партию, мин"],["batch","Деталей в партии"]
];
const normFields=[["t0_min","Основное время, мин"], ...turnFields.slice(8)];
const allowFields=[["pre_min_mm","До: минимум, мм"],["pre_max_mm","До: максимум, мм"],["post_min_mm","После: минимум, мм"],["post_max_mm","После: максимум, мм"]];
async function req(path, options) {
  const r=await fetch(API+path,options);
  if(!r.ok){
    let d;try {d=await r.json()}catch{}
    throw new Error(typeof d?.detail==="string"?d.detail:"Проверьте заполнение полей или доступность локального FastAPI ("+r.status+").");
  }
  return r.json();
}
const post=(path,value)=>req(path,{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify(value)});

function Source({data,onOpen}) {
  if(!data)return null;
  const tag=[data.file,data.page&&"лист "+data.page,data.section].filter(Boolean).join(" · ");
  if(data.file_id) return <button className="source" title={data.excerpt||tag} onClick={()=>onOpen(data)}>{tag} ↗</button>;
  return <small className="source notlink" title={data.excerpt||tag}>{tag}</small>;
}
function Inputs({fields,form,setForm}) {
  return <div className="fields">{fields.map(([id,label])=><label key={id}>{label}<input type="number" step={["passes","batch"].includes(id)?1:"any"} min="0" value={form[id]??""} onChange={e=>setForm(v=>({...v,[id]:e.target.value}))}/></label>)}</div>;
}

export default function Home() {
  const [project,setProject]=useState(null), [route,setRoute]=useState(null), [loading,setLoading]=useState(true);
  const [err,setErr]=useState(""), [status,setStatus]=useState("");
  const [catalogQuery,setCatalogQuery]=useState(""),[catalogPhase,setCatalogPhase]=useState("all");
  const [cardTab,setCardTab]=useState("route"),[sourceOpen,setSourceOpen]=useState(false),[pendingCalc,setPendingCalc]=useState(false);
  const [opId,setOpId]=useState(""), [preview,setPreview]=useState(null), [tab,setTab]=useState("catalog");
  const [form,setForm]=useState({passes:1}), [turn,setTurn]=useState(null);
  const [normForm,setNormForm]=useState({}), [normResult,setNormResult]=useState(null);
  const [allowForm,setAllowForm]=useState({kind:"external"}), [allow,setAllow]=useState(null);
  const [note,setNote]=useState(""),[checked,setChecked]=useState(false),[stockQuery,setStockQuery]=useState(""),[stock,setStock]=useState(null);
  const [dirty,setDirty]=useState(false),[publicDraft,setPublicDraft]=useState(null);
  const [machineKey,setMachineKey]=useState(""), [toolKey,setToolKey]=useState(""), [transitions,setTransitions]=useState("");
  const requestId=useRef(0), operationEpoch=useRef(0), uploadedURL=useRef(null);
  const renderEpoch=operationEpoch.current;
  const ops=route?.operations||[], op=ops.find(x=>x.id===opId);
  const start=function(){
    setLoading(true); setErr("");
    req("/project").then(p=>{
      setProject(p);
      setLoading(false);
    }).catch(e=>{setErr(e.message);setLoading(false)});
  };
  useEffect(()=>{start();return ()=>{if(uploadedURL.current)URL.revokeObjectURL(uploadedURL.current)}},[]);
  useEffect(()=>{
    const older=route?.reviews?.[opId]||{};
    const d=older.stale?{}:older;
    setDirty(false);setPendingCalc(false);setPublicDraft(null);
    setNote(d.note||"");setChecked(Boolean(d.checked));
    setMachineKey(d.machine_key||"");setToolKey(d.tool_key||"");setTransitions(d.transitions||"");
    setTurn(null);setForm(d.calculation||{passes:1});setNormForm(d.norm||{});setNormResult(null);setStatus("");
  },[route?.id,route?.source_revision,opId]);
  const currentReview=route?.reviews?.[opId]?.stale?{}:route?.reviews?.[opId]||{};
  const unsaved=Boolean(tab==="route"&&op&&(dirty||pendingCalc||note!==(currentReview.note||"")||
    checked!==Boolean(currentReview.checked)||transitions!==(currentReview.transitions||"")||
    machineKey!==(currentReview.machine_key||"")||toolKey!==(currentReview.tool_key||"")));
  useEffect(()=>{
    if(!unsaved)return;
    const warn=e=>{e.preventDefault();e.returnValue="";};
    window.addEventListener("beforeunload",warn);
    return ()=>window.removeEventListener("beforeunload",warn);
  },[unsaved]);
  function canLeave(){return !unsaved||window.confirm("В операции есть несохранённые изменения. Выйти без сохранения?");}
  function navigate(key){
    if(key===tab||!canLeave())return;
    if(loading&&project){requestId.current++;setLoading(false);}
    if(tab==="route"){operationEpoch.current++;setRoute(null);setOpId("");setCardTab("route");setPendingCalc(false);}
    setTab(key);setErr("");setStatus("");setSourceOpen(false);
  }
  function selectOperation(id){
    if(id===opId||!canLeave())return;
    operationEpoch.current++;setOpId(id);
    if(window.matchMedia("(max-width: 760px)").matches)requestAnimationFrame(()=>{
      const detail=document.getElementById("operation-detail");
      detail?.focus({preventScroll:true});detail?.scrollIntoView({block:"start"});
    });
  }
  function openSource(s) {
    const src=route?.temporary&&s.file_id===route.id?uploadedURL.current:API+"/source/"+s.file_id;
    setPreview({title:s.file,url:src+"#page="+(s.page||1),excerpt:s.excerpt});setSourceOpen(true);
  }
  function display(d,url){
    operationEpoch.current++;setRoute(d);setOpId(d.operations[0]?.id||"");setTab("route");setCardTab("route");setSourceOpen(false);
    setPreview({title:d.file,url:url+"#page=1",excerpt:null});
  }
  async function choose(id) {
    const mine=++requestId.current;
    setLoading(true);setErr("");setStatus("");
    try{const d=await req("/drawings/"+id);if(mine!==requestId.current)return;display(d,API+"/source/"+id);}
    catch(e){if(mine===requestId.current)setErr(e.message);}
    finally{if(mine===requestId.current)setLoading(false);}
  }
  async function upload(e) {
    const f=e.target.files[0];e.target.value="";if(!f||!canLeave())return;
    const mine=++requestId.current;setLoading(true);setErr("");
    try{
      const data=new FormData();data.append("file",f);
      const d=await req("/drawings/upload",{method:"POST",body:data});
      if(mine!==requestId.current)return;
      if(uploadedURL.current)URL.revokeObjectURL(uploadedURL.current);
      uploadedURL.current=URL.createObjectURL(f);display(d,uploadedURL.current);
    }catch(e){if(mine===requestId.current)setErr(e.message);}
    finally{if(mine===requestId.current)setLoading(false);}
  }
  function fieldObject(form,fields){return Object.fromEntries(fields.filter(([k])=>form[k]!==null&&form[k]!==undefined&&form[k]!=="").map(([k])=>[k,Number(form[k])]));}
  async function action(run){
    setErr("");setStatus("");
    try{await run()}catch(e){setErr(e.message)}
  }
  const calculate=()=>action(async ()=>{
    const epoch=operationEpoch.current;
    const params={...fieldObject(form,turnFields),input_source:form.input_source||""};
    const computed=await post("/calc/turn",params);
    if(epoch!==operationEpoch.current)return;
    setNormResult(null);setPublicDraft(null);setTurn(computed);setDirty(false);setPendingCalc(true);
  });
  const computeNorm=()=>action(async()=>{
    const epoch=operationEpoch.current;
    const computed=await post("/calc/norm",{...fieldObject(normForm,normFields),input_source:normForm.input_source||""});
    if(epoch!==operationEpoch.current)return;
    setNormResult(computed);setTurn(null);setPublicDraft(null);setDirty(false);setPendingCalc(true);
  });
  const checkAllowance=()=>action(async ()=>setAllow(await post("/calc/allowance",{...fieldObject(allowForm,allowFields),kind:allowForm.kind,input_source:allowForm.input_source||""})));
  const saveReview=()=>action(async ()=>{
    if(dirty)throw new Error("Параметры изменились. Сначала пересчитайте время, чтобы не сохранить старый результат.");
    if(loading)throw new Error("Дождитесь загрузки выбранного чертежа.");
    const id=route.id, operation=opId, epoch=operationEpoch.current;
    const old=route.reviews?.[operation];
    const current=old?.stale?{}:old||{};
    const payload={operation,note,checked,transitions,machine_key:machineKey||null,tool_key:toolKey||null,source_revision:route.source_revision};
    if(publicDraft)payload.public=publicDraft.inputs;
    else if(normResult)payload.norm=normResult.inputs;
    else if(turn&&!turn.inputs.demo)payload.calculation=turn.inputs;
    else if(current.public)payload.public=current.public;
    else if(current.norm)payload.norm=current.norm;
    else if(current.calculation)payload.calculation=current.calculation;
    const saved=await post("/drawings/"+id+"/review",payload);
    const updated={...route.reviews,[operation]:saved};
    const valid=ops.map(o=>updated[o.id]).filter(v=>v&&!v.stale);
    const total=valid.filter(v=>v.checked).length;
    const phase=Object.values(updated).some(v=>v.stale)?"stale":ops.length&&total===ops.length?"reviewed":valid.length?"working":"fresh";
    setProject(p=>p?{...p,drawings:p.drawings.map(d=>d.id===id?{...d,checked:total,progress:phase}:d)}:p);
    setRoute(d=>d?.id===id?{...d,reviews:{...d.reviews,[operation]:saved}}:d);
    if(epoch!==operationEpoch.current)return;
    setPendingCalc(false);
    setStatus((payload.calculation||payload.norm||payload.public)?"Проверка операции и расчёт сохранены.":"Проверка операции сохранена. Учебные числа не добавлены в маршрут.");
  });
  function search(e){e.preventDefault();action(async ()=>setStock(await req("/stock?q="+encodeURIComponent(stockQuery.trim()))));}
  const nav=[["catalog","Детали"],["inputs","ТЗ и источники"],["stock","Склад"],["allow","Припуск"],["norms","Справочные нормы"]];
  const activeSection=tab==="route"?"catalog":tab;
  const heading=tab==="route"?route?.title||"Карточка детали":nav.find(([id])=>id===tab)?.[1];
  const subtitle={catalog:"Выберите деталь, чтобы открыть чертёж и маршрут обработки.",
    inputs:"Техническое задание и комплект материалов проекта.",stock:"Поиск по снимку склада инструмента.",
    allow:"Сравнение предельных размеров до и после перехода.",norms:"Справочная оценка с указанием карт и условий применения."};
  const item=project?.drawings?.find(d=>d.id===route?.id);
  const ownPdf=route?{title:route.file,url:(route.temporary?uploadedURL.current:API+"/source/"+route.id)+"#page=1",excerpt:null}:null;

  return <>
    <a className="skip" href="#workspace">Перейти к инструментам</a>
    <div className="application" id="top">
      <aside className="sidebar">
        <button type="button" className="brand" onClick={()=>navigate("catalog")} aria-label="TechnoAI, каталог деталей"><span className="brand-mark">T</span><span>TechnoAI<small>Рабочее место технолога</small></span></button>
        <nav className="side-nav" aria-label="Разделы проекта">
          <span className="side-label">ПРОЕКТ</span>
          {nav.slice(0,2).map(([key,label])=><button type="button" key={key} aria-current={activeSection===key?"page":undefined} onClick={()=>navigate(key)}><Icon name={key}/>{label}{key==="catalog"&&project&&<small>{project.drawings.length}</small>}</button>)}
          <span className="side-label">ИНСТРУМЕНТЫ</span>
          {nav.slice(2).map(([key,label])=><button type="button" key={key} aria-current={activeSection===key?"page":undefined} onClick={()=>navigate(key)}><Icon name={key}/>{label}</button>)}
        </nav>
        <div className="side-footer"><i aria-hidden="true"/>Локальный проект</div>
      </aside>

      <main id="workspace" className="working-main" tabIndex={-1}>
        <header className="context-bar">
          <div className="breadcrumbs">
            <span>Рабочий проект</span><span aria-hidden="true">/</span>
            {tab==="route"?<><button type="button" onClick={()=>navigate("catalog")}>Детали</button><span aria-hidden="true">/</span><strong>{heading}</strong></>:<strong>{heading}</strong>}
          </div>
          <span className="local"><i aria-hidden="true"/>Локально</span>
        </header>

        <div className="workspace">
          <header className="page-head">
            <div className="page-title"><h1>{heading}</h1>
              {tab==="route"?<p>{route?.file} {route?.variant&&<span className="metadata"> · Исполнение {route.variant.variant}, рис. {route.variant.figure}</span>}</p>:<p>{subtitle[tab]}</p>}
            </div>
            {tab==="catalog"&&<label className="upload btn primary"><Icon name="upload" /> Открыть PDF<input type="file" accept=".pdf,application/pdf" aria-label="Открыть другой PDF" onChange={upload}/></label>}
            {tab==="route"&&route&&!route.temporary&&!loading&&<a data-testid="export" className="btn primary export" href={API+"/drawings/"+route.id+"/export.xlsx"}><Icon name="download"/>Скачать XLSX</a>}
          </header>
          {err&&<div role="alert" className="message error">{err} {!project&&<button className="btn" onClick={start}>Повторить</button>}</div>}
          {status&&<div role="status" className="message success">{status}</div>}
          {tab==="catalog"&&<PartCatalog drawings={project?.drawings} query={catalogQuery} setQuery={setCatalogQuery} phase={catalogPhase} setPhase={setCatalogPhase} open={choose} loading={loading} error={err}/>}
          {loading&&project&&<p role="status" className="message">Открываю чертёж…</p>}
      {tab==="inputs"&&<section className="panel wide"><h2>Что требует техническое задание</h2>
        <p><strong>{project?.task?.production||"Тип производства не распознан"}</strong> · коэффициент загрузки {num(project?.task?.load_factor)}. Не применяется как множитель времени резания.</p>
        <ol>{project?.task?.paragraphs?.map((t,i)=><li key={i}>{t}</li>)}</ol>
        <h3>Файлы комплекта</h3><div className="files">{project?.files?.map(f=><div key={f.id}><strong>{f.name}</strong><small>{f.role} · {f.status}</small></div>)}</div>
        {project?.warnings?.map(w=><p key={w} className="message error">{w}</p>)}
        {project?.method&&<p className="subtle">{project.method.verified_scope}</p>}
      </section>}
      {tab==="norms"&&<section className="panel wide"><h2>Открытые нормативы</h2>
        <ReferenceCalc catalog={project?.public_sources} request={req} post={post} standalone/>
        {project?.public_sources&&<p><a href={project.public_sources.formula} target="_blank" rel="noreferrer">Формулы Sandvik Coromant ↗</a>{" · "}<a href={project.public_sources.standard} target="_blank" rel="noreferrer">Термины ЕСТД (Росстандарт) ↗</a></p>}
      </section>}
      {tab==="stock"&&<section className="panel wide"><h2>Склад инструмента</h2><p>Снимок на {project?.stock?.date||"неизвестную дату"} • {num(project?.stock?.rows)} строк. Количество не является подтверждением наличия сегодня.</p>
        <form className="search" onSubmit={search}><input aria-label="Поиск по наименованию" placeholder="Например: шлиц, метчик, сверло" value={stockQuery} minLength={3} onChange={e=>setStockQuery(e.target.value)}/><button className="btn primary">Поиск</button></form>
        {stock&&<div className="files">{stock.matches.length?stock.matches.map(x=><div key={x.sheet+x.row}><strong>{x.name}</strong><small>Остаток: {num(x.quantity)} · {x.source.section}</small></div>):<p>Совпадений нет.</p>}</div>}
      </section>}
      {tab==="allow"&&<section className="panel wide"><h2>Проверка межоперационного припуска</h2>
        <p>Проверяет снимаемый слой по заданным предельным размерам. Не определяет нормативный минимум из справочника.</p>
        <label>Поверхность<select value={allowForm.kind} onChange={e=>setAllowForm(v=>({...v,kind:e.target.value}))}><option value="external">Наружный диаметр</option><option value="internal">Отверстие</option><option value="plane">Плоскость</option></select></label>
        <Inputs fields={allowFields} form={allowForm} setForm={setAllowForm}/>
        <label>Источник промежуточных размеров<input value={allowForm.input_source||""} onChange={e=>setAllowForm(v=>({...v,input_source:e.target.value}))}/></label>
        <button className="btn primary" onClick={checkAllowance}>Проверить</button>
        {allow&&<div className="message"><b>Слой на сторону: {num(allow.min_mm_on_surface)}–{num(allow.max_mm_on_surface)} мм</b><p>{allow.note}</p><small>{allow.method}</small></div>}
      </section>}
      {tab==="route"&&route&&<>
        <div className="card-tools">
          <button type="button" className="btn back" onClick={()=>navigate("catalog")}><Icon name="back"/>К деталям</button>
          <Badge phase={item?.progress}/>
          <span className="notice">Черновик · не для производства</span>
        </div>
        {route.temporary&&<p className="message">PDF открыт временно. Для сохранения замечаний добавьте чертёж в папку комплекта и обновите страницу.</p>}
        <nav className="part-tabs" aria-label="Вкладки детали">
          <button type="button" aria-pressed={cardTab==="route"} onClick={()=>setCardTab("route")}>Маршрут</button>
          <button type="button" aria-pressed={cardTab==="drawing"} onClick={()=>setCardTab("drawing")}>Чертёж и факты</button>
        </nav>
        {cardTab==="drawing"&&<div className="drawing-layout">
          <section className="panel preview"><h2>Чертёж</h2><PdfView data={ownPdf} large/></section>
          <section className="panel"><h2>Что извлечено</h2>
            <div className="facts">{route.facts.map(f=><div key={f.label}><span>{f.label}</span><strong>{f.value}</strong><Source data={f.source} onOpen={openSource}/>{f.review&&<small>{f.review}</small>}</div>)}</div>
            {route.blank&&<div className="packet"><h3>{route.blank.title}</h3><p>{route.blank.source?.excerpt||"Подтверждённое ограничение по заготовке не найдено."}</p><Source data={route.blank.source} onOpen={openSource}/></div>}
            {route.issues.map(i=><p key={i} className="subtle">• {i}</p>)}
          </section>
        </div>}
        <div className="route-grid" hidden={cardTab!=="route"}>
          <section className="panel operations-panel"><div className="operations-head"><h2>Операции</h2><span className="count-chip">{ops.length}</span></div>
            <div className="operations">{ops.map(o=><button type="button" aria-pressed={opId===o.id} className={opId===o.id?"picked":""} key={o.id} data-operation={o.id} onClick={()=>selectOperation(o.id)}>
              <span>{o.number}</span><b>{o.title}</b><small>{route.reviews?.[o.id]?.stale?"Сверить заново":route.reviews?.[o.id]?.checked?"Сверено инженером":o.status}</small>
            </button>)}</div>
            {!ops.length&&<p>Операции не предложены. Откройте чертёж и проверьте исходные данные.</p>}
          </section>
          {op&&<section className="panel operation-detail" id="operation-detail" tabIndex={-1}>
            <div className="operation-head"><div><span className="eyebrow">ОПЕРАЦИЯ {op.number}</span><h2>{op.title}</h2></div>
              {unsaved&&<span className="notice unsaved">Не сохранено</span>}</div>
            <div className="operation-actions"><button type="button" className="btn" onClick={()=>{setPreview(ownPdf);setSourceOpen(true)}}><Icon name="inputs"/>Показать чертёж</button>
              {!route.temporary&&<a className="btn" href="#review">К проверке</a>}</div>
            <p className="subtle">{op.needs}</p>
            {route.reviews?.[opId]?.stale&&<div className="message">Изменились источники или методика. Прежняя отметка и расчёт не используются в выгрузке.
              {route.reviews[opId].note&&<p>Прежняя заметка: {route.reviews[opId].note}</p>}</div>}
            <Source data={op.source} onOpen={openSource}/>
            <details className="candidates"><summary>Оборудование: кандидаты <span>{op.equipment.length}</span></summary>
            {op.equipment.length?<ul>{op.equipment.map((s,i)=><li key={i}>{s.excerpt}<br/><Source data={s} onOpen={openSource}/></li>)}</ul>:<p>Недостаточно данных для подбора.</p>}
            </details><details className="candidates"><summary>Инструмент: совпадения по типу <span>{op.tools.length}</span></summary>
            {op.tools.length?<ul>{op.tools.map(t=><li key={t.sheet+t.row}>{t.name} · осталось {num(t.quantity)}<br/><Source data={t.source} onOpen={openSource}/></li>)}</ul>:<p>Совпадений для предварительного подбора нет.</p>}
            </details>{opId==="turn"&&<div className="packet"><h3>Режим и время продольного точения</h3><p className="subtle">Заполняйте подтверждёнными входами; скорости и нормы не берутся из воздуха.</p>
              <Inputs fields={turnFields} form={form} setForm={v=>{setTurn(null);setDirty(true);setForm(v)}}/>
              <label>Источник исходных данных<input value={form.input_source||""} onChange={e=>{setTurn(null);setDirty(true);setForm(v=>({...v,input_source:e.target.value}))}}/></label>
              <div className="actions"><button className="btn primary" onClick={calculate}>Рассчитать</button><button className="btn" onClick={()=>action(async()=>{const epoch=operationEpoch.current;const demo=await req("/calc/demo");if(epoch===operationEpoch.current)setTurn(demo);})}>Учебный пример</button></div>
              {turn&&<div className="message"><b>{turn.label}</b><dl className="times">
                {[["Расчётные обороты, об/мин","rpm_theoretical"],["Т₀, мин","t0_min"],["Тшт, мин","t_unit_min"],["Тпз, мин / партия","t_setup_min"],["Тшт-к, мин","t_unit_calc_min"]].map(([l,k])=><div key={k}><dt>{l}</dt><dd>{num(turn[k])}</dd></div>)}</dl>
                <small>{turn.method}</small>{turn.notes.map(n=><p key={n} className="subtle">{n}</p>)}</div>}
            </div>}
            <details className="packet"><summary>Время операции по подтверждённым нормативам</summary>
              <p className="subtle">Для операций без расчёта режима: укажите основное/вспомогательное время и заводские данные. Используйте процент только когда это предписано нормой.</p>
              <Inputs fields={normFields} form={normForm} setForm={v=>{setNormResult(null);setDirty(true);setNormForm(v)}}/>
              <label>Документ или замер<input value={normForm.input_source||""} onChange={e=>{setNormResult(null);setDirty(true);setNormForm(v=>({...v,input_source:e.target.value}))}}/></label>
              <button className="btn primary" onClick={computeNorm}>Суммировать время</button>
              {normResult&&<div className="message"><b>Тшт: {num(normResult.t_unit_min)} мин • Тпз: {num(normResult.t_setup_min)} мин • Тшт-к: {num(normResult.t_unit_calc_min)} мин</b>
                {normResult.notes.map(n=><p key={n}>{n}</p>)}</div>}
            </details>
            {opId==="turn"&&<ReferenceCalc key={route.id+":"+route.source_revision+":"+opId} catalog={project?.public_sources}
              initial={route.reviews?.[opId]?.stale?null:route.reviews?.[opId]?.public}
              request={req} post={post}
              onChange={()=>{setPublicDraft(null);setDirty(true);}}
              onResult={result=>{if(renderEpoch!==operationEpoch.current)return;setPublicDraft(result);setTurn(null);setNormResult(null);setDirty(false);setPendingCalc(true);}}/>}
            {!route.temporary&&<div className="review" id="review">
              <div className="fields"><label>Подтверждённый выбор станка<select value={machineKey} onChange={e=>setMachineKey(e.target.value)}>
                <option value="">Не выбран</option>{op.equipment.map(s=><option key={s.key} value={s.key}>{s.excerpt}</option>)}</select></label>
              <label>Подтверждённый выбор инструмента<select value={toolKey} onChange={e=>setToolKey(e.target.value)}>
                <option value="">Не выбран</option>{op.tools.map(t=><option key={t.key} value={t.key}>{t.name}</option>)}</select></label></div>
              <label>Установы и переходы<textarea value={transitions} onChange={e=>setTransitions(e.target.value)} maxLength={3000} placeholder="По одному переходу на строку"/></label>
              <label>Заметка технолога<textarea value={note} onChange={e=>setNote(e.target.value)} maxLength={2000}/></label>
              <label className="check"><input type="checkbox" checked={checked} onChange={e=>setChecked(e.target.checked)}/> Сверено инженером (черновик, не выпуск)</label><button className="btn" onClick={saveReview}>Сохранить проверку</button></div>}
          </section>}
        </div>
      </>}
        </div>
        <footer className="site-footer"><span>TechnoAI</span><p>Файлы остаются на этом устройстве. Документы для производства не выпускаются.</p></footer>
      </main>
    </div>
    {sourceOpen&&preview&&<SourceDrawer data={preview} onClose={()=>setSourceOpen(false)}/>}
  </>;
}
