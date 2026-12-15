import {STATUS_WORD} from "../api.mjs";

export function noOpenProblemsText({steps_confirmed, steps_total}) {
  return steps_total > 0
    ? `Открытых вопросов нет. Сверено ${steps_confirmed} из ${steps_total} этапов.`
    : "Открытых вопросов нет. Добавьте чертежи, чтобы начать сверку.";
}

// A stage can require recheck even when individual values retain their previous approvals.
export function fieldDisplayStatus(field, stepState) {
  const status = field.status;
  if (status === "confirmed" && (stepState === "recheck" || field.recheck || field.plant_issue || field.provisional))
    return {tone: "history", text: "Ранее сверено"};
  if (field.recheck || field.plant_issue) return {tone: "recheck", text: "Требует сверки"};
  if (status === "auto" && field.title_cell) return {tone: "suggestion", text: "На сверку"};
  if (status === "agent")
    return {tone: "suggestion", text: field.ai_draft?.source_kind === "norm_excerpt" ? "Из источника, не сверено" : "Предложение ИИ, не сверено"};
  const tone = {confirmed:"confirmed", skipped:"new", empty:"questions", edited:"computed", auto:"computed"}[status] || "new";
  return {tone, text: STATUS_WORD[status] || status};
}

export const routeDisplayText = value => typeof value === "string" ? value.replace(/\\r\\n|\\n/g, "\n") : value;
