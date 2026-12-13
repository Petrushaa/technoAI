import test from "node:test";
import assert from "node:assert/strict";
import {confirmationDestination} from "../web/app/ws/stage-navigation.mjs";

test("a confirmed stage opens the next stage or the final summary", () => {
  for (let n = 1; n <= 8; n++) {
    assert.equal(confirmationDestination(n, {step: {n, state: "confirmed"}}),
      n === 8 ? "release" : n + 1);
  }
});

test("incomplete confirmation, stale responses, invalid stages and errors do not navigate", () => {
  for (const state of ["questions", "recheck", "computed", "new"]) {
    assert.equal(confirmationDestination(6, {step: {n: 6, state}}), null);
  }
  assert.equal(confirmationDestination(6, {step: {n: 5, state: "confirmed"}}), null);
  assert.equal(confirmationDestination(9, {step: {n: 9, state: "confirmed"}}), null);
  assert.equal(confirmationDestination(6, null), null);
});
