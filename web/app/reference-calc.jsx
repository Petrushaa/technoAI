"use client";
import {useState} from "react";

const numberFields=[
 ["power_kw","Мощность привода, кВт"],["swing_mm","Макс. диаметр над станиной по паспорту, мм"],
 ["tool_count","Инструментов в наладке"],["blank_mass_kg","Масса заготовки, кг"],["blank_length_mm","Длина заготовки, мм"],
 ["batch","Партийность, шт."],["incomplete_unit_min","Сумма неполного штучного времени, мин"]
];
const selects=[
 ["fixture","Приспособление", [["general","Универсальное"],["special","Специальное"]]],
 ["complexity","Сложность наладки", [["simple","Простая"],["medium","Средняя"],["complex","Сложная"]]],
 ["replace_fixture","Смена приспособления", [["true","Со сменой"],["false","Без смены"]]],
 ["handling","Установка и снятие", [["keyed_none","Ключ в кулачках, без выверки"],["keyed_05","Ключ в кулачках, выверка 0,5 мм"],
   ["keyed_01","Ключ в кулачках, выверка 0,1 мм"],["tail_none","С поджатием центром, без выверки"],["tail_01","С поджатием центром, выверка 0,1 мм"]]]
];
const nf=new Intl.NumberFormat("ru",{maximumFractionDigits:4});
function show(v){return v==null?"—":nf.format(v);}
export default function ReferenceCalc({initial,catalog,request,post,onResult,onChange,standalone=false}){
  const [values,setValues]=useState(initial||{});
  const [result,setResult]=useState(null), [sample,setSample]=useState(null), [error,setError]=useState(""), [working,setWorking]=useState(false);
  function edit(key,value){
    setValues(v=>({...v,[key]:value}));setResult(null);setError("");onChange?.();
  }
  async function calculate(){
    const body={standard_lathe:!!values.standard_lathe,single_station:!!values.single_station,
      applicability_note:values.applicability_note||"",transition_source:values.transition_source||""};
    for(const [k] of numberFields)if(values[k]!=null&&values[k]!=="")body[k]=Number(values[k]);
    for(const [k] of selects)if(values[k]!=null&&values[k]!=="")body[k]=k==="replace_fixture"?String(values[k])==="true":values[k];
    setError("");setWorking(true);
    try {const d=await post("/reference/turning",body);setResult(d);onResult?.(d);}
    catch(e){setError(e.message);}
    finally{setWorking(false);}
  }
  async function getExample(){
    setError("");
    try{setSample(await request("/reference/turning/example"));}catch(e){setError(e.message);}
  }
  return <details className="packet" open={standalone||undefined} data-testid="public-reference">
    <summary>Справочный расчёт по нормативам Минтруда № 6</summary>
    <p>Оценка для универсальных токарно-винторезных станков 4,5–14 кВт. Применимость к конкретной операции подтверждает технолог; это не норма завода.</p>
    {catalog&&<p><a href={catalog.index} target="_blank" rel="noreferrer">Перечень Минтруда ↗</a>{" · "}<a href={catalog.tables} target="_blank" rel="noreferrer">Карты и пример §1.6 ↗</a></p>}
    <label className="check"><input type="checkbox" data-field="standard_lathe" checked={!!values.standard_lathe} onChange={e=>edit("standard_lathe",e.target.checked)}/> Подтверждаю тип станка: универсальный токарно-винторезный</label>
    <label className="check"><input type="checkbox" data-field="single_station" checked={!!values.single_station} onChange={e=>edit("single_station",e.target.checked)}/> Одностаночное обслуживание</label>
    <div className="fields">{numberFields.map(([id,label])=><label key={id}>{label}<input data-field={id} type="number" step={id==="tool_count"||id==="batch"?1:"any"} min="0"
      value={values[id]??""} onChange={e=>edit(id,e.target.value)}/></label>)}
      {selects.map(([id,label,options])=><label key={id}>{label}<select data-field={id} value={values[id]===null||values[id]===undefined?"":String(values[id])} onChange={e=>edit(id,e.target.value)}>
        <option value="">Не известно</option>{options.map(([k,t])=><option key={k} value={k}>{t}</option>)}</select></label>)}</div>
    <label>Модель станка, источник характеристик и принятая наладка<input data-field="applicability_note" value={values.applicability_note||""} maxLength={500} onChange={e=>edit("applicability_note",e.target.value)}/></label>
    <label>Карты переходов и позиции<input data-field="transition_source" value={values.transition_source||""} maxLength={500} onChange={e=>edit("transition_source",e.target.value)}/></label>
    <div className="actions"><button className="btn primary" disabled={working} onClick={calculate}>Оценить по картам</button><button className="btn" onClick={getExample}>Сверить пример §1.6</button></div>
    {error&&<p role="alert" className="message error">{error}</p>}
    {result&&<div className="message" data-testid="reference-result"><b>{result.label}</b>
      <dl className="times">{[["Тпз, мин (базовая наладка)","t_setup_min"],["Установка и снятие, мин","t_handling_min"],["Кпарт","batch_factor"],
      ["Тшт, мин","t_unit_min"],["Тшт-к, мин","t_unit_calc_min"]].map(([l,k])=><div key={k}><dt>{l}</dt><dd>{show(result[k])}</dd></div>)}</dl>
      {result.basis.map(x=><p key={x.card} className="subtle">Карта {x.card}, поз. {x.position}. {x.detail}</p>)}
      {result.notes.map(x=><p key={x} className="subtle">{x}</p>)}
    </div>}
    {sample&&<div className="message" data-testid="official-example"><b>{sample.label}</b><p>Тшт {show(sample.t_unit_min)} мин; Тпз {show(sample.t_setup_min)} мин; Тшт-к {show(sample.t_unit_calc_min)} мин при партии {sample.batch} шт.</p></div>}
  </details>;
}
