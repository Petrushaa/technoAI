export const API = "/backend";

// Справочники завода (оборудование, склад) у каждого проекта свои: открытый проект уходит в ?project=.
let project = null;
export const setProject = id => { project = id || null; };
const scope = path => !project || !path.startsWith("/api/plant/") ? path
  : path + (path.includes("?") ? "&" : "?") + "project=" + encodeURIComponent(project);

export async function req(path, options) {
  const r = await fetch(API + scope(path).replace(/^\/api\//, "/"), options);
  if (!r.ok) {
    let d; try { d = await r.json(); } catch {}
    const detail = typeof d?.detail === "string" ? d.detail
      : Array.isArray(d?.detail) ? d.detail.map(x => x.msg).join("; ") : null;
    throw new Error(detail || `Сервер ответил ошибкой ${r.status}. Проверьте, что программа запущена.`);
  }
  const type = r.headers.get("content-type") || "";
  return type.includes("json") ? r.json() : r;
}
const send = method => (path, value) => req(path, {method, headers: {"Content-Type": "application/json"},
  body: value === undefined ? undefined : JSON.stringify(value)});
export const get = path => req(path);
export const post = send("POST");
export const patch = send("PATCH");
export const put = send("PUT");
export const del = path => req(path, {method: "DELETE"});
export const upload = (path, files, fields = {}) => {
  const form = new FormData();
  for (const [k, v] of Object.entries(fields)) form.append(k, v);
  for (const f of files) form.append("files", f, f.name);
  return req(path, {method: "POST", body: form});
};
export const ACCEPT = ".pdf,.xlsx,.docx,.doc,.djvu";
export const kb = n => n == null ? "" : n < 1024 * 1024 ? `${Math.max(1, Math.round(n / 1024))} КБ` : `${(n / 1024 / 1024).toFixed(1).replace(".", ",")} МБ`;

export const STEP_VERB = {
  1: "Посчитать заготовку", 2: "Составить маршрут", 3: "Подобрать оборудование", 4: "Посчитать припуски",
  5: "Подобрать инструмент", 6: "Задать режимы резания", 7: "Собрать окончательный маршрут", 8: "Посчитать норму времени",
};
export const STEP_HINT = {
  1: "Программа определит вид заготовки по материалу и массе с чертежа и возможностям завода.",
  2: "Программа составит операции по признакам чертежа: поверхности, резьбы, шлицы, термообработка.",
  3: "Программа отберёт станки из справочника по виду обработки, массе и доступности и предложит один на каждую операцию.",
  4: "Программа подготовит поля припусков по каждой режущей операции. Нормативы — только из внесённых таблиц.",
  5: "Программа подберёт инструмент со склада с остатком больше нуля; для резьб — по размеру с чертежа.",
  6: "Введите D, L и режимы; частота вращения n посчитается по формуле.",
  7: "Программа соберёт маршрут из выбранных станков, инструмента и режимов.",
  8: "Программа посчитает То по режимам, Тшт по слагаемым и Тшт-к, если задана партия.",
};
export const STATUS_WORD = {
  auto: "Посчитано программой", edited: "Изменено вами", confirmed: "Сверено", agent: "Предложено ChatGPT",
  skipped: "Оставлено пустым", empty: "Нет значения",
};

const nf = new Intl.NumberFormat("ru", {maximumFractionDigits: 3});
export const fmt = v => v == null || v === "" ? "" : typeof v === "number" ? nf.format(v) : String(v);
