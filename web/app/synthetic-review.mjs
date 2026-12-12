export const OPERATION = "015";
export const MAX_REPLY_BYTES = 8192;
export const EXAMPLE = Object.freeze({
  diameter_mm: 50, length_mm: 120, cutting_speed_m_min: 90, feed_mm_rev: 0.25,
  passes: 2, machine_min_rpm: 100, machine_max_rpm: 500,
  auxiliary_min: 0.4, service_rest_pct: 10,
});
const gaps = [
  {field: "actual_rpm", type: "missing"},
  {field: "setup_min", type: "missing_source", proposed_min: 12},
];
const keys = (value, names) => value !== null && typeof value === "object" &&
  !Array.isArray(value) && Object.keys(value).length === names.length &&
  names.every(key => Object.hasOwn(value, key));

export async function issuePacket() {
  const operation = {number: OPERATION, name: "Точение", inputs: {...EXAMPLE, actual_rpm: null, setup_min: null}, gaps};
  const data = new TextEncoder().encode(JSON.stringify(operation));
  const digest = await crypto.subtle.digest("SHA-256", data);
  const fingerprint = Array.from(new Uint8Array(digest), b => b.toString(16).padStart(2, "0")).join("");
  return {version: 1, package_id: crypto.randomUUID(), fingerprint, synthetic: true, operation};
}

// JSON.parse validates syntax first. Quoted tokens followed by a colon are object keys.
function rejectDuplicateKeys(text) {
  const stack = [];
  for (const match of text.matchAll(/"(?:\\.|[^"\\])*"|[{}\[\]]/gs)) {
    const token = match[0];
    if (token === "{") stack.push(new Set());
    else if (token === "[") stack.push(null);
    else if (token === "}" || token === "]") stack.pop();
    else if (stack.at(-1) && /^\s*:/.test(text.slice(match.index + token.length))) {
      const field = JSON.parse(token);
      if (stack.at(-1).has(field)) throw new Error("Повторяющееся поле JSON.");
      stack.at(-1).add(field);
    }
  }
}

export function importRemarks(text, packet) {
  if (!packet) throw new Error("Сначала выпустите учебный пакет.");
  if (new TextEncoder().encode(text).length > MAX_REPLY_BYTES) throw new Error("Ответ больше 8 КиБ.");
  let reply;
  try { reply = JSON.parse(text); } catch { throw new Error("Вставьте JSON без Markdown."); }
  rejectDuplicateKeys(text);
  if (!keys(reply, ["version", "package_id", "fingerprint", "synthetic", "operation", "remarks"]) ||
      reply.version !== 1 || reply.synthetic !== true || reply.operation !== OPERATION)
    throw new Error("Ожидается ответ JSON v1 для синтетической операции 015.");
  if (reply.package_id !== packet.package_id || reply.fingerprint !== packet.fingerprint)
    throw new Error("Ответ относится к другому пакету или устаревшему состоянию.");
  if (!Array.isArray(reply.remarks) || reply.remarks.length < 1 || reply.remarks.length > gaps.length)
    throw new Error("Ожидается одно или два замечания.");
  const found = new Set();
  return reply.remarks.map(r => {
    if (!keys(r, ["field", "type", "text"]) || !gaps.some(g => g.field === r.field && g.type === r.type) ||
        typeof r.text !== "string" || !r.text.trim() || r.text.length > 500 || found.has(r.field))
      throw new Error("Замечание содержит дубль, лишние поля или недопустимое значение.");
    found.add(r.field);
    return {...r, text: r.text.trim()};
  });
}

export function turningInput(rawRpm, rawSource) {
  const actual_rpm = Number(rawRpm);
  const input_source = rawSource.trim();
  if (!Number.isFinite(actual_rpm) || actual_rpm < EXAMPLE.machine_min_rpm || actual_rpm > EXAMPLE.machine_max_rpm)
    throw new Error("Введите обороты от 100 до 500 об/мин в пределах учебного станка.");
  if (!input_source || input_source.length > 400) throw new Error("Укажите источник для учебного примера (до 400 символов).");
  return {...EXAMPLE, actual_rpm, input_source, setup_min: null, demo: true};
}

export const PROMPT = 'Ревью техмаршрута. Проверь приложенный синтетический пакет. Верни только JSON: ' +
  '{"version":1,"package_id":"<из пакета>","fingerprint":"<из пакета>","synthetic":true,' +
  '"operation":"015","remarks":[{"field":"actual_rpm","type":"missing","text":"<замечание>"},' +
  '{"field":"setup_min","type":"missing_source","text":"<замечание>"}]}. ' +
  'Не предлагай численные значения. До 500 символов на замечание.';
