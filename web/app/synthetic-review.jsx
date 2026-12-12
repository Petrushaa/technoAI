"use client";
import {useRef, useState} from "react";
import {EXAMPLE, MAX_REPLY_BYTES, PROMPT, importRemarks, issuePacket, turningInput} from "./synthetic-review.mjs";

export default function SyntheticReview({post}) {
  const [packet,setPacket]=useState(null), [reply,setReply]=useState(""), [remarks,setRemarks]=useState([]);
  const [rpm,setRpm]=useState(""), [source,setSource]=useState(""), [result,setResult]=useState(null);
  const [busy,setBusy]=useState(false), [error,setError]=useState(""), [message,setMessage]=useState("");
  const lock=useRef(false);
  async function action(run){
    if(lock.current)return;
    lock.current=true;setBusy(true);setError("");setMessage("");
    try{await run();}catch(e){setError(e.message);}
    finally{lock.current=false;setBusy(false);}
  }
  function reset(){
    if(lock.current)return;
    setPacket(null);setReply("");setRemarks([]);setRpm("");setSource("");setResult(null);setError("");setMessage("");
  }
  const exportPacket=()=>action(async()=>{
    setPacket(null);setRemarks([]);setReply("");
    setPacket(await issuePacket());
  });
  const consume=()=>action(()=>{
    setRemarks(importRemarks(reply,packet));
    setMessage("Замечания приняты. Технологические данные не изменились.");
  });
  const confirm=e=>{
    e.preventDefault();
    if(!packet||!remarks.length||result)return;
    return action(async()=>{
      const output=await post("/calc/turn",turningInput(rpm,source));
      if(!Number.isFinite(output.t_unit_min))throw new Error("Не удалось рассчитать Тшт. Проверьте ввод.");
      setResult(output);setPacket(null);setReply("");
      setMessage("Учебные обороты подтверждены. Тшт пересчитано.");
    });
  };
  return <details className="panel synthetic-review">
    <summary>Учебная проверка техмаршрута · GigaCowork</summary>
    <h2>015 · Точение</h2>
    <p>Операция и все числа синтетические. Обороты отсутствуют. Предложенное Тпз 12 мин не подтверждено источником.</p>
    <p>Исходные для расчёта: Ø{EXAMPLE.diameter_mm} мм, ход {EXAMPLE.length_mm} мм, скорость {EXAMPLE.cutting_speed_m_min} м/мин,
      подача {EXAMPLE.feed_mm_rev} мм/об, {EXAMPLE.passes} прохода, вспомогательное время {EXAMPLE.auxiliary_min} мин,
      обслуживание и отдых {EXAMPLE.service_rest_pct}%. Учебный диапазон станка 100–500 об/мин.</p>
    <p data-testid="synthetic-time">Тшт — {result?new Intl.NumberFormat("ru",{maximumFractionDigits:4}).format(result.t_unit_min)+" мин":"—"}.
      Тпз — не подтверждено. Тшт-к — —.</p>
    {result&&<p>Обороты: {result.inputs.actual_rpm} об/мин. Источник: {result.inputs.input_source}.</p>}
    <div className="actions">
      <button className="btn" type="button" disabled={busy||!!result} onClick={exportPacket}>Выдать пакет JSON</button>
      <button className="btn" type="button" disabled={busy} onClick={reset}>Сбросить учебный пример</button>
    </div>
    {packet&&<>
      <p>Скопируйте запрос и пакет в агент «Ревью техмаршрута» вручную. Вставьте сюда его JSON-ответ.</p>
      <label>Шаблон запроса<textarea readOnly rows={3} value={PROMPT}/></label>
      <label>Учебный пакет JSON<textarea readOnly rows={6} value={JSON.stringify(packet,null,2)}/></label>
      <label>Ответ агента JSON<textarea disabled={busy} rows={5} maxLength={MAX_REPLY_BYTES} value={reply}
        onChange={e=>setReply(e.target.value)}/></label>
      <button className="btn" type="button" disabled={busy||!reply.trim()} onClick={consume}>Импортировать замечания</button>
    </>}
    {remarks.length>0&&<ul>{remarks.map(r=><li key={r.field}><strong>{r.field==="actual_rpm"?"Обороты":"Тпз"}</strong> · {r.text}</li>)}</ul>}
    {packet&&remarks.length>0&&<form onSubmit={confirm}>
      <div className="fields">
        <label>Подтверждённые учебные обороты, об/мин<input disabled={busy} required type="number" step="any"
          min={EXAMPLE.machine_min_rpm} max={EXAMPLE.machine_max_rpm} value={rpm} onChange={e=>setRpm(e.target.value)}/></label>
        <label>Учебный источник<input disabled={busy} required maxLength={400} value={source} onChange={e=>setSource(e.target.value)}/></label>
      </div>
      <button className="btn primary" disabled={busy}>Подтвердить и пересчитать</button>
    </form>}
    {error&&<p role="alert" className="message error">{error}</p>}
    {message&&<p role="status" className="message">{message}</p>}
  </details>;
}
