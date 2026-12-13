import test from "node:test";
import assert from "node:assert/strict";
import {aiAction} from "../web/app/ws/ai-action.mjs";

test("draft actions describe what they do and explicitly ask before sending", () => {
  assert.equal(aiAction("part").label, "Предложить данные для детали");
  assert.match(aiAction("part").effect, /Ничего не подтверждается автоматически/);
  assert.equal(aiAction(3).label, "Предложить станки");
  assert.equal(aiAction(5).label, "Предложить инструменты");
  assert.match(aiAction(6).effect, /Фактические обороты вводит технолог/);
  assert.match(aiAction(7).effect, /не меняя список операций/);
  assert.match(aiAction(8).effect, /Поля без источника останутся пустыми/);
  for (const stage of ["part", 3, 4, 5, 6, 7, 8]) {
    assert.match(aiAction(stage).confirm, /Отправить/);
    assert.ok(aiAction(stage).sharing.includes("ИИ-сервис"));
  }
});
