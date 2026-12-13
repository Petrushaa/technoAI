"use client";
import {useEffect,useRef} from "react";
import {findCatalogExample,matchesCatalogTerm} from "./catalog-search.mjs";

export const PHASE={fresh:"Не начата",working:"В работе",stale:"Сверить заново",reviewed:"Операции сверены"};

const paths={
  catalog:"M3 4h18v16H3z M3 9h18 M9 9v11",
  inputs:"M6 3h8l4 4v14H6z M14 3v5h5 M9 12h6 M9 16h6",
  stock:"M3 7l9-4 9 4v10l-9 4-9-4z M3 7l9 4 9-4 M12 11v10",
  allow:"M4 16L16 4l4 4L8 20z M12 8l2 2 M9 11l2 2 M6 14l2 2",
  norms:"M5 4h14v16H5z M8 8h8 M8 12h1m3 0h1m3 0h1m-9 4h1m3 0h1m3 0h1",
  arrow:"M5 12h14 M13 6l6 6-6 6",
  search:"M16 16l5 5 M18 10a8 8 0 1 1-16 0 8 8 0 0 1 16 0",
  back:"M19 12H5 M11 6l-6 6 6 6",
  download:"M12 3v12 M8 11l4 4 4-4 M4 17v4h16v-4",
  upload:"M12 16V4 M8 8l4-4 4 4 M4 17v4h16v-4",
  close:"M6 6l12 12 M18 6L6 18",
};

export function Icon({name,size=18}) {
  if(!paths[name])return null;
  return <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor"
    strokeWidth="1.65" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d={paths[name]}/></svg>;
}

export function Badge({phase}) {
  if(!phase||!PHASE[phase])return null;
  return <span className={"phase phase-"+phase}><i aria-hidden="true"/>{PHASE[phase]}</span>;
}

export function PartCatalog({drawings=[],query,setQuery,phase,setPhase,open,loading,error,retry,hasFiles}) {
  const count=Object.fromEntries(Object.keys(PHASE).map(key=>[key,drawings.filter(d=>d.progress===key).length]));
  const matches=drawings.filter(d=>(phase==="all"||d.progress===phase)&&matchesCatalogTerm(d,query));
  const example=findCatalogExample(drawings);
  const reset=()=>{setQuery("");setPhase("all")};
  return <>
    {example&&<section className="panel catalog-example" aria-label="Пример из комплекта">
      <button type="button" className="btn primary" onClick={()=>open(example.id,true)}><Icon name="arrow"/>Открыть пример: Вал 1</button>
      <p>Чертёж и черновой маршрут для исполнения 00, рис. 1. Маршрут требует проверки технологом.</p>
    </section>}
    <section className="catalog panel" aria-labelledby="catalog-heading">
    <div className="catalog-tools">
      <div className="catalog-title"><h2 id="catalog-heading">Каталог</h2><span className="count-chip">{drawings.length}</span></div>
      <label className="quick-search"><Icon name="search" size={16}/><span className="sr-only">Поиск по деталям</span>
        <input type="search" aria-label="Поиск по деталям" value={query} onChange={e=>setQuery(e.target.value)}
          placeholder="Название или материал" /></label>
    </div>
    <div className="filter-row" role="group" aria-label="Фильтр по состоянию" data-testid="catalog-filters">
      {[["all","Все",drawings.length],...Object.entries(PHASE).map(([k,v])=>[k,v,count[k]])].map(([key,label,total])=>
        <button type="button" key={key} aria-pressed={phase===key} onClick={()=>setPhase(key)}>
          {label} <span>{total}</span>
        </button>)}
      {(phase!=="all"||query)&&<button type="button" className="clear-filter" onClick={reset}>Сбросить</button>}
    </div>
    {loading?<p className="empty" role="status">Загружаю каталог…</p>:
      error?<div className="empty" role="alert">
        <h3>Каталог недоступен</h3><p>{error}</p><button type="button" className="btn" onClick={retry}>Повторить загрузку каталога</button>
      </div>:!drawings.length?<div className="empty">
        <h3>{hasFiles?"В комплекте пока нет читаемых чертежей":"Локальный комплект не подключён"}</h3>
        <p>Заводские файлы не входят в репозиторий. Чтобы подключить законно полученный комплект, поместите его файлы в папку <code>Приложение к заданию</code> в корне проекта и обновите страницу.</p>
        <p>Свой PDF можно открыть кнопкой «Загрузить чертёж PDF».</p>
      </div>:!matches.length?<div className="empty">
        <h3>Детали не найдены</h3>
        <p>Измените запрос или сбросьте фильтр.</p>
        <button type="button" className="btn" onClick={reset}>Показать все детали</button>
      </div>:<>
        <div className="results-caption" role="status">Показано: {matches.length} из {drawings.length}</div>
        <table className="part-table" aria-label="Детали проекта">
          <thead><tr><th scope="col">Деталь</th><th scope="col">Материал</th><th scope="col">Маршрут</th><th scope="col">Состояние</th><th scope="col"><span className="sr-only">Действие</span></th></tr></thead>
          <tbody>{matches.map(d=><tr key={d.id} data-testid="part-row" data-phase={d.progress}>
            <th scope="row"><button type="button" className="row-title" onClick={()=>open(d.id)}>{d.title||d.name}</button><small>{d.variant?("Исполнение "+d.variant+" · "):""}{d.name}</small></th>
            <td className="part-material"><span className="mobile-label">Материал:</span> {d.material||"Не распознан"}</td>
            <td className="part-progress">{d.operations?<><strong>{d.checked} / {d.operations}</strong><small>операций сверено</small></>:<small>Требуется разбор</small>}</td>
            <td><Badge phase={d.progress}/></td>
            <td className="row-action"><button type="button" className="icon-btn" onClick={()=>open(d.id)} aria-label={"Открыть карточку: "+(d.title||d.name)}><Icon name="arrow"/></button></td>
          </tr>)}</tbody>
        </table>
      </>}
  </section></>;
}

export function PdfView({data,large=false}) {
  if(!data)return null;
  return <div className={"pdf-view"+(large?" pdf-large":"")}>
    <div className="pdf-heading"><span>{data.title}</span><a target="_blank" rel="noreferrer" href={data.url}>В новой вкладке ↗</a></div>
    {data.excerpt&&<p className="excerpt">{data.excerpt}</p>}
    <iframe loading="lazy" title={"Источник: "+data.title} src={data.url}/>
  </div>;
}

export function DrawingEvidence({drawing,pdf,onSource,replacement}) {
  const primary=drawing.drawing_fields||{};
  const facts=(drawing.facts||[]).filter(f=>!["Обозначение","Материал"].includes(f.label));
  function field(label,fact){
    const source=fact?.source;
    const caption=source&&[source.file,source.page&&"лист "+source.page,source.section].filter(Boolean).join(" · ");
    const url=source?.file_id&&(source.file_id===drawing.id?pdf?.url:"/backend/source/"+source.file_id);
    return <div key={label}><span>{label}</span><strong>{fact?.value||"Не распознано"}</strong>
      {caption&&(onSource&&source.file_id?<button type="button" className="source" onClick={()=>onSource(source)}>{caption} ↗</button>:
        url?<a className="source" href={url.split("#")[0]+"#page="+(source.page||1)} target="_blank" rel="noreferrer">{caption} ↗</a>:
          <small className="source notlink">{caption}</small>)}
      {source?.excerpt&&<small>Фрагмент: «{source.excerpt}»</small>}
      {fact?.review&&<small>{fact.review}</small>}
    </div>;
  }
  return <div className="drawing-layout">
    <section className="panel preview"><h2>Исходный PDF</h2><PdfView data={pdf} large/></section>
    <section className="panel"><h2>Данные для сверки</h2>
      {drawing.has_text===false?<p className="message">В PDF не удалось получить текст для распознавания. Оригинал можно просмотреть. Загрузите другой PDF, чтобы получить данные для черновика.</p>:
        <p className="subtle">Сверьте извлечённые сведения с оригиналом. Некоторые поля могут отсутствовать.</p>}
      <div className="facts">{field("Наименование",primary.name)}{field("Обозначение",primary.designation)}
        {field("Материал",primary.material)}{facts.map(f=>field(f.label,f))}</div>
      {drawing.blank&&<div className="packet"><h3>{drawing.blank.title}</h3>
        <p>{drawing.blank.source?.excerpt||"Подтверждённое ограничение по заготовке не найдено."}</p>
        {drawing.blank.source&&<small className="source notlink">{drawing.blank.source.file} · {drawing.blank.source.section}</small>}
      </div>}
      {drawing.issues.filter(i=>drawing.has_text!==false||!i.startsWith("В PDF ")).map(i=><p key={i} className="subtle">{i}</p>)}
      {replacement}
    </section>
  </div>;
}

export function ExportPreview({route,unsaved,href,onClose}) {
  const ref=useRef(null);
  useEffect(()=>{
    const dialog=ref.current, trigger=document.activeElement;
    dialog?.showModal();
    return ()=>{if(dialog?.open)dialog.close();trigger?.focus?.();};
  },[]);
  const pending=route.operations.filter(o=>!route.reviews?.[o.id]?.checked||route.reviews[o.id].stale);
  return <dialog ref={ref} className="export-preview" aria-labelledby="export-heading"
    onCancel={e=>{e.preventDefault();onClose();}}>
    <div className="drawer-title"><h2 id="export-heading">Что попадёт в XLSX</h2>
      <button type="button" className="icon-btn" aria-label="Закрыть выгрузку" onClick={onClose}><Icon name="close"/></button>
    </div>
    <p><strong>{route.title}: {route.operations.length-pending.length} из {route.operations.length} операций сверено.</strong></p>
    <p>В файле будут маршрут, данные чертежа и сохранённые результаты. Это черновик, не документ для запуска в производство.</p>
    {unsaved&&<p className="message">Несохранённые изменения текущей операции в файл не попадут.</p>}
    {!!pending.length&&<details><summary>Осталось сверить: {pending.length}</summary><ul>{pending.map(o=><li key={o.id}>{o.number} · {o.title}{route.reviews?.[o.id]?.stale?" (сверить заново)":""}</li>)}</ul></details>}
    <a data-testid="export" className="btn primary" href={href}><Icon name="download"/>Скачать черновик XLSX</a>
  </dialog>;
}

export function SourceDrawer({data,onClose,pilot=false,sources=null}) {
  const el=useRef(null);
  useEffect(()=>{
    const dialog=el.current, before=document.activeElement, scrollX=window.scrollX, scrollY=window.scrollY;
    if(!dialog.open)dialog.showModal();
    return ()=>{if(dialog.open)dialog.close();if(before instanceof HTMLElement&&before.isConnected)before.focus({preventScroll:true});
      if(pilot)window.scrollTo(scrollX,scrollY);};
  },[]);
  return <dialog className={"source-drawer"+(pilot?" pilot-sources":"")} ref={el} aria-labelledby="source-title"
      onCancel={e=>{e.preventDefault();onClose()}} onClick={e=>{if(e.currentTarget===e.target)onClose()}}>
    <div className="drawer-inner"><div className="drawer-title"><h2 id="source-title">{pilot?"Чертёж и источники":"Первоисточник"}</h2>
      <button type="button" className="icon-btn" aria-label="Закрыть источник" onClick={onClose}><Icon name="close"/></button></div>
      {sources}
      {data.url?<PdfView data={data} large/>:<p>Оригинал PDF недоступен. {data.title} {data.excerpt}</p>}
    </div>
  </dialog>;
}
