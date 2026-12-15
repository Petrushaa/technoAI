"use client";
import {useEffect, useId, useRef, useState} from "react";
import Icon from "./icons";
import {post} from "../api.mjs";

export default function StepQuestion({base, n, partTitle, stageTitle, disabled, blocked}) {
  const panelId = useId();
  const titleId = useId();
  const inputId = useId();
  const contextId = useId();
  const [open, setOpen] = useState(false);
  const [question, setQuestion] = useState("");
  const [consent, setConsent] = useState(false);
  const [includeFields, setIncludeFields] = useState(false);
  const [pending, setPending] = useState(false);
  const [messages, setMessages] = useState([]);
  const [error, setError] = useState("");
  const trigger = useRef(null);
  const title = useRef(null);
  const log = useRef(null);
  const latest = useRef(null);
  const inFlight = useRef(false);

  const close = () => {
    setOpen(false);
    setConsent(false);
    trigger.current?.focus({preventScroll: true});
  };

  useEffect(() => {
    if (!open || blocked) return;
    title.current?.focus({preventScroll: true});
    const onEscape = e => {
      if (e.key !== "Escape" || e.defaultPrevented ||
          document.querySelector("dialog[open], .veil, .side-veil")) return;
      e.preventDefault();
      close();
    };
    document.addEventListener("keydown", onEscape);
    return () => document.removeEventListener("keydown", onEscape);
  }, [open, blocked]);

  useEffect(() => {
    if (!open || !log.current) return;
    // Keep the start of a long reply readable; never scroll the surrounding step.
    log.current.scrollTop = latest.current?.offsetTop ?? log.current.scrollHeight;
  }, [open, messages.length, pending]);

  const send = async e => {
    e.preventDefault();
    const text = question.trim();
    if (!text || !consent || inFlight.current || disabled || blocked) return;
    inFlight.current = true;
    setPending(true);
    setError("");
    setConsent(false);
    try {
      const r = await post(`${base}/steps/${n}/ask-question`, {
        question: text, allow_external: true, include_fields: includeFields,
      });
      setMessages(items => [...items, {question: text, answer: r.answer}]);
      setQuestion("");
      setIncludeFields(false);
    } catch (e) { setError(e.message); }
    finally { inFlight.current = false; setPending(false); }
  };

  return <div className="stage-chat" inert={blocked || undefined}>
    <button className="btn primary stage-chat-trigger" type="button" ref={trigger}
      aria-label="ИИ-ассистент" title="ИИ-ассистент" aria-controls={panelId}
      aria-expanded={open} onClick={() => open ? close() : setOpen(true)}>
      <Icon name="agent"/>
    </button>
    <section className="card stage-chat-panel" role="dialog" id={panelId} aria-labelledby={titleId}
      aria-describedby={contextId} hidden={!open}>
      <header className="stage-chat-head">
        <div>
          <h3 id={titleId} ref={title} tabIndex={-1}>ИИ-ассистент</h3>
          <p id={contextId}>{partTitle} · Этап {n}: {stageTitle}</p>
        </div>
        <button className="btn icon ghost" type="button" aria-label="Закрыть чат" onClick={close}>
          <Icon name="x"/>
        </button>
      </header>
      <div className="stage-chat-log" role="log" aria-label="Вопросы и ответы" tabIndex={0} ref={log}>
        {!messages.length && !pending && <p className="reason">Задайте вопрос о текущем этапе. Ответ не меняет проект.</p>}
        {messages.map((m, i) => <div className="stage-chat-exchange" key={i} ref={!pending && i === messages.length - 1 ? latest : null}>
          <p className="stage-chat-message"><b>Вы</b><span>{m.question}</span></p>
          <p className="stage-chat-message"><b>ИИ</b><span>{m.answer}</span></p>
        </div>)}
        {pending && <p className="stage-chat-message" ref={latest}><b>Вы</b><span>{question.trim()}</span></p>}
      </div>
      <form onSubmit={send} className="stage-question-form">
        <label htmlFor={inputId}>Ваш вопрос</label>
        <textarea className="inp text" id={inputId} value={question} maxLength={1200} rows={2}
          disabled={pending} placeholder="Например: что здесь нужно заполнить?"
          onChange={e => { setQuestion(e.target.value); setConsent(false); }}/>
        <label className="question-check">
          <input type="checkbox" checked={includeFields} disabled={pending}
            onChange={e => { setIncludeFields(e.target.checked); setConsent(false); }}/>
          <span>Приложить значения полей текущего этапа</span>
        </label>
        <label className="question-check">
          <input type="checkbox" checked={consent} disabled={pending} onChange={e => setConsent(e.target.checked)}/>
          <span>{includeFields ? "Разрешаю отправить вопрос и значения полей во внешний ИИ-сервис."
            : "Разрешаю отправить вопрос и название этапа во внешний ИИ-сервис."}</span>
        </label>
        <p className="reason">Чертёж, файлы и история чата не отправляются.</p>
        {error && <p className="err" role="alert">{error} Чтобы повторить, заново подтвердите отправку.</p>}
        <button className="btn primary wide" type="submit" disabled={!consent || !question.trim() || pending || disabled || blocked}>
          {pending ? "ИИ отвечает…" : error ? "Повторить отправку" : "Отправить вопрос"}
        </button>
        <span className="stage-chat-sr" role="status">{pending ? "ИИ отвечает…" : ""}</span>
      </form>
    </section>
  </div>;
}
