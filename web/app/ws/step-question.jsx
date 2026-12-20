"use client";
import {useEffect, useId, useRef, useState} from "react";
import Icon from "./icons";
import {get, post} from "../api.mjs";

export default function StepQuestion({base, n, partTitle, stageTitle, disabled, blocked}) {
  const panelId = useId();
  const titleId = useId();
  const inputId = useId();
  const contextId = useId();
  const shareId = useId();
  const previewId = useId();
  const [open, setOpen] = useState(false);
  const [question, setQuestion] = useState("");
  const [includeFields, setIncludeFields] = useState(false);
  const [preview, setPreview] = useState(null);
  const [previewError, setPreviewError] = useState("");
  const previewRequest = useRef(0);
  const attach = includeFields && Boolean(preview?.fields?.length);
  const attachmentPending = includeFields && !preview;
  const [pending, setPending] = useState(false);
  const [messages, setMessages] = useState([]);
  const [error, setError] = useState("");
  const trigger = useRef(null);
  const title = useRef(null);
  const composer = useRef(null);
  const log = useRef(null);
  const latest = useRef(null);
  const inFlight = useRef(false);
  const wasPending = useRef(false);

  const close = () => {
    setOpen(false);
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
    const scrollArea = log.current;
    if (!open || !scrollArea) return;
    // Keep the start of a long reply readable; never scroll the surrounding step.
    const showLatest = () => { scrollArea.scrollTop = latest.current?.offsetTop ?? scrollArea.scrollHeight; };
    showLatest();
    if (!error) return;
    // On rotation the input may reflow and shrink the log. Keep the error visible.
    const observer = new ResizeObserver(showLatest);
    observer.observe(scrollArea);
    return () => observer.disconnect();
  }, [open, messages.length, pending, error]);

  useEffect(() => {
    if (wasPending.current && !pending && open && !blocked && document.activeElement === document.body) {
      composer.current?.focus({preventScroll: true});
    }
    wasPending.current = pending;
  }, [open, pending, blocked]);

  const toggleAttachment = async () => {
    const ticket = ++previewRequest.current;
    setPreview(null);
    setPreviewError("");
    setError("");
    if (includeFields) {
      setIncludeFields(false);
      return;
    }
    setIncludeFields(true);
    try {
      const current = await get(`${base}/steps/${n}/question-attachment`);
      if (ticket === previewRequest.current) setPreview(current);
    } catch (e) {
      if (ticket === previewRequest.current) setPreviewError(e.message);
    }
  };

  const send = async () => {
    const text = question.trim();
    if (!open || !text || inFlight.current || disabled || blocked || attachmentPending) return;
    inFlight.current = true;
    setPending(true);
    setError("");
    try {
      const r = await post(`${base}/steps/${n}/ask-question`, {
        question: text, allow_external: true, include_fields: attach,
        ...(attach ? {attachment_snapshot: preview.snapshot} : {}),
      });
      setMessages(items => [...items, {question: text, answer: r.answer, model: r.model}]);
      setQuestion("");
      setIncludeFields(false);
      setPreview(null);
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
        {messages.map((m, i) => <div className="stage-chat-exchange" key={i} ref={!pending && !error && i === messages.length - 1 ? latest : null}>
          <p className="stage-chat-message"><b>Вы</b><span>{m.question}</span></p>
          <p className="stage-chat-message"><b>ИИ{m.model && <small className="stage-chat-model"> · {m.model}</small>}</b><span>{m.answer}</span></p>
        </div>)}
        {pending && <p className="stage-chat-message" ref={latest}><b>Вы</b><span>{question.trim()}</span></p>}
        {error && <p className="stage-chat-message err" role="alert" ref={latest}>{error} Нажмите стрелку, чтобы повторить.</p>}
      </div>
      <div className="stage-question-form">
        <label className="sr" htmlFor={inputId}>Ваш вопрос</label>
        {includeFields && <div className="stage-question-preview" id={previewId} aria-live="polite">
          {previewError ? <p className="err">Не удалось открыть список. Выключите скрепку и попробуйте ещё раз.</p>
            : !preview ? <p>Проверяю, что можно приложить…</p>
            : preview.fields.length ? <>
              <b>Точный список вложения</b>
              <dl>{preview.fields.map(({label, value, unit}, i) => <div key={i}>
                <dt>{label}</dt><dd>{String(value)}{unit ? ` ${unit}` : ""}</dd>
              </div>)}</dl>
            </> : <p>На этом этапе нет разрешённых значений. Отправится только вопрос и этап.</p>}
        </div>}
        <div className="stage-question-compose">
          <button className="btn ghost stage-question-attach" type="button" aria-pressed={includeFields}
            aria-label="Приложить значения полей этапа" aria-describedby={shareId}
            title={includeFields ? "Убрать значения полей этапа" : "Приложить значения полей этапа"}
            aria-controls={includeFields ? previewId : undefined}
            disabled={pending || blocked} onClick={toggleAttachment}>
            <Icon name="clip"/>
          </button>
          <textarea className="inp text" id={inputId} ref={composer} value={question} maxLength={1200} rows={1}
            disabled={pending} placeholder="Ваш вопрос"
            onChange={e => { setQuestion(e.target.value); setError(""); }}/>
          <button className="btn primary stage-question-send" type="button" onClick={send}
            aria-label={pending ? "ИИ отвечает…" : error ? "Повторить отправку" : "Отправить вопрос"}
            aria-describedby={shareId} title={error ? "Повторить отправку" : "Отправить вопрос"}
            disabled={!question.trim() || pending || disabled || blocked || attachmentPending}>
            {pending ? <span className="spin" aria-hidden="true"/> : <Icon name="send"/>}
          </button>
        </div>
        <p className="reason stage-question-share" id={shareId} aria-live="polite">
          {attach ? "Во внешний ИИ: вопрос, этап и значения полей из списка." : "Во внешний ИИ: вопрос и этап."}
          {" "}Без файлов и истории.
        </p>
        <span className="stage-chat-sr" role="status">{pending ? "ИИ отвечает…" : ""}</span>
      </div>
    </section>
  </div>;
}
