const P = {
  chev: "M9 6l6 6-6 6",
  file: "M14 3H7a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2V8zM14 3v5h5",
  pdf: "M14 3H7a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2V8zM14 3v5h5M9 14h6M9 17h4",
  part: "M4 12h16M7 8v8M17 8v8M4 10v4M20 10v4",
  box: "M21 8l-9-5-9 5 9 5 9-5zM3 8v8l9 5 9-5V8M12 13v8",
  machine: "M3 20h18M5 20V9l7-4 7 4v11M9 20v-6h6v6",
  tool: "M14.7 6.3a4 4 0 0 0-5.4 5.4L3 18l3 3 6.3-6.3a4 4 0 0 0 5.4-5.4l-2.5 2.5-2.4-.6-.6-2.4z",
  book: "M4 5a2 2 0 0 1 2-2h13v16H6a2 2 0 0 0-2 2zM4 21V5M8 7h7",
  out: "M12 3v12M7 10l5 5 5-5M5 21h14",
  task: "M9 4h6v3H9zM7 5H5v16h14V5h-2M8 12h8M8 16h5",
  play: "M7 4l13 8-13 8z",
  check: "M5 12l5 5 9-10",
  plus: "M12 5v14M5 12h14",
  minus: "M5 12h14",
  x: "M6 6l12 12M18 6L6 18",
  search: "M11 18a7 7 0 1 0 0-14 7 7 0 0 0 0 14zM20 20l-4-4",
  undo: "M9 14L4 9l5-5M4 9h11a5 5 0 0 1 0 10h-3",
  agent: "M12 3v3M8 7h8a4 4 0 0 1 4 4v4a4 4 0 0 1-4 4H8a4 4 0 0 1-4-4v-4a4 4 0 0 1 4-4zM9.5 13h.01M14.5 13h.01",
  copy: "M9 9h11v11H9zM5 15H4V4h11v1",
  arrow: "M5 12h14M13 6l6 6-6 6",
  send: "M21.5 2.5 15 21l-4-8-8-4 18.5-6.5ZM11 13l10.5-10.5",
  clip: "M20 11.5l-7.5 7.6a5 5 0 0 1-7.1-7.1l8.4-8.5a3.3 3.3 0 0 1 4.7 4.7l-8.1 8.1a1.6 1.6 0 0 1-2.3-2.3l7.2-7.2",
  grip: "M9 6h.01M15 6h.01M9 12h.01M15 12h.01M9 18h.01M15 18h.01",
  up: "M12 19V5M6 11l6-6 6 6",
  down: "M12 5v14M6 13l6 6 6-6",
  trash: "M4 7h16M10 11v6M14 11v6M6 7l1 13h10l1-13M9 7V4h6v3",
  edit: "M4 20h4L19 9l-4-4L4 16zM13 7l4 4",
  menu: "M4 6h16M4 12h16M4 18h16",
  sun: "M16 12a4 4 0 1 1-8 0 4 4 0 1 1 8 0zM12 2v2m0 16v2M2 12h2m16 0h2M4.93 4.93l1.42 1.42m11.3 11.3 1.42 1.42M4.93 19.07l1.42-1.42m11.3-11.3 1.42-1.42",
  moon: "M20.9 13A9 9 0 0 1 11 3.1a9 9 0 1 0 9.9 9.9z",
  panelClose: "M3 5h18v14H3zM9 5v14m7-10-3 3 3 3",
  panelOpen: "M3 5h18v14H3zM9 5v14m5-10 3 3-3 3",
  refresh: "M20 11a8 8 0 1 0-2.3 5.7M20 4v7h-7",
  eye: "M2 12s3.5-7 10-7 10 7 10 7-3.5 7-10 7S2 12 2 12zM12 15a3 3 0 1 0 0-6 3 3 0 0 0 0 6z",
  back: "M19 12H5M11 6l-6 6 6 6",
  home: "M4 11l8-7 8 7M6 9v11h12V9M10 20v-5h4v5",
  warn: "M12 4l9 16H3zM12 10v4M12 17h.01",
  s1: "M7 7h10M7 17h10M7 7a2 5 0 0 0 0 10M17 7a2 5 0 0 1 0 10M17 7a2 5 0 0 0 0 10",
  s2: "M9 6h11M9 12h11M9 18h11M4.5 6h.01M4.5 12h.01M4.5 18h.01",
  s3: "M3 20h18M5 20V9l7-4 7 4v11M9 20v-6h6v6",
  s4: "M12 3l9 5-9 5-9-5zM3 13l9 5 9-5",
  s5: "M14.7 6.3a4 4 0 0 0-5.4 5.4L3 18l3 3 6.3-6.3a4 4 0 0 0 5.4-5.4l-2.5 2.5-2.4-.6-.6-2.4z",
  s6: "M12 15l4-5M4 19a8 8 0 1 1 16 0",
  s7: "M9 4h6v3H9zM7 5H5v16h14V5h-2M9 14l2 2 4-4",
  s8: "M12 21a9 9 0 1 0 0-18 9 9 0 0 0 0 18zM12 7v5l3 2",
};

export default function Icon({name, title}) {
  return <svg className="i" viewBox="0 0 24 24" aria-hidden={title ? undefined : true} role={title ? "img" : undefined}>
    {title && <title>{title}</title>}
    <path d={P[name] || P.file}/>
  </svg>;
}

export function Status({s, short}) {
  if (!s) return null;
  const label = short && s.state === "questions" ? `Вопросы (${s.questions})`
    : short && s.state === "computed" ? "Ждёт подтверждения" : s.label;
  return <span className={"st " + s.state}><i aria-hidden="true"/><span>{label}</span></span>;
}
