"use client";
import {useId, useState} from "react";
import Icon from "./icons";
import {post} from "../api.mjs";

export default function StepQuestion({base, n, disabled}) {
  const titleId = useId();
  const nextId = useId();
  const [open, setOpen] = useState(false);
  const [question, setQuestion] = useState("");
  const [consent, setConsent] = useState(false);
  const [includeFields, setIncludeFields] = useState(false);
  const [pending, setPending] = useState(false);
  const [result, setResult] = useState(null);

  const send = async e => {
    e.preventDefault();
    const text = question.trim();
    if (!text || !consent || pending || disabled) return;
    setPending(true);
    setResult(null);
    setConsent(false);
    try {
      const r = await post(`${base}/steps/${n}/ask-question`, {
        question: text, allow_external: true, include_fields: includeFields,
      });
      setResult({question: text, answer: r.answer});
    } catch (e) { setResult({error: e.message}); }
    finally { setPending(false); }
  };

  return <section className="card ai-card stage-question" aria-labelledby={titleId}>
    <div className="todo-h"><Icon name="agent"/><h3 id={titleId}>Вопрос ИИ-помощнику</h3></div>
    {!open ? <button className="btn wide" type="button" onClick={() => setOpen(true)}>
      Задать свой вопрос</button>
    : <form onSubmit={send} className="stage-question-form">
      <label htmlFor={nextId}>Ваш вопрос</label>
      <textarea className="inp text" id={nextId} value={question} maxLength={1200} rows={4}
        disabled={pending} placeholder="Например: что здесь нужно заполнить?"
        onChange={e => setQuestion(e.target.value)}/>
      <label className="question-check">
        <input type="checkbox" checked={includeFields} disabled={pending}
          onChange={e => { setIncludeFields(e.target.checked); setConsent(false); }}/>
        Приложить значения полей текущего этапа
      </label>
      <label className="question-check">
        <input type="checkbox" checked={consent} disabled={pending}
          onChange={e => setConsent(e.target.checked)}/>
        {includeFields ? "Разрешаю отправить вопрос и значения полей во внешний ИИ-сервис."
          : "Разрешаю отправить вопрос и название этапа во внешний ИИ-сервис."}
      </label>
      <p className="reason">Чертёж и файлы не отправляются. Ответ не меняет проект.</p>
      <button className="btn wide" type="submit" disabled={!consent || !question.trim() || pending || disabled}>
        {pending ? "ИИ отвечает…" : "Отправить вопрос"}</button>
    </form>}
    {result && <div className="stage-question-result" aria-live="polite">
      {result.error ? <p className="err">{result.error}</p> : <>
        <b>{result.question}</b><p>{result.answer}</p>
      </>}
    </div>}
  </section>;
}
