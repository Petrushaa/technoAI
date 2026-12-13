import assert from "node:assert/strict";
import {test} from "node:test";
import {fieldDisplayStatus as status, routeDisplayText} from "../web/app/ws/review-display.mjs";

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
