import assert from "node:assert/strict";
import {test} from "node:test";
test("unknown and stale depth readings never display approval", () => {
  for (const value of [null, "", " ", "глубина ? мм", "?", NaN, 0, -1]) {
    assert.equal(status({status:"confirmed", id:"nitriding", value}, "confirmed").text, "Нет данных");
  }
});
import {fieldDisplayStatus as status, noOpenProblemsText, routeDisplayText} from "../web/app/ws/review-display.mjs";

test("no open questions does not imply review completion, and reports all parts", () => {
  assert.equal(noOpenProblemsText({steps_confirmed: 0, steps_total: 8}), "Открытых вопросов нет. Сверено 0 из 8 этапов.");
  assert.equal(noOpenProblemsText({steps_confirmed: 10, steps_total: 16}), "Открытых вопросов нет. Сверено 10 из 16 этапов.");
  assert.match(noOpenProblemsText({steps_confirmed: 0, steps_total: 0}), /Добавьте чертежи/);
});

test("historical confirmations and proposed values never look like live approval", () => {
  assert.deepEqual(status({status:"confirmed"}, "confirmed"), {tone:"confirmed",text:"Сверено"});
  assert.deepEqual(status({status:"confirmed"}, "recheck"), {tone:"history",text:"Ранее сверено"});
  assert.equal(status({status:"confirmed",plant_issue:"Unavailable"}, "computed").tone, "history");
  assert.equal(status({status:"edited",recheck:"Stale"}, "computed").tone, "recheck");
  assert.equal(status({status:"agent"}, "computed").text, "Предложение ИИ, не сверено");
  assert.equal(status({status:"agent",ai_draft:{source_kind:"norm_excerpt"}}, "computed").text, "Из источника, не сверено");
});
test("escaped route breaks render as line breaks and preserve existing multiline text", () => {
  assert.equal(routeDisplayText("Точить.\\nОснование"), "Точить.\nОснование");
  assert.equal(routeDisplayText("А\\r\\nБ\nВ"), "А\nБ\nВ");
});
