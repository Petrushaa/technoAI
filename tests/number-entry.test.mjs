import assert from "node:assert/strict";
import {test} from "node:test";
import {readNumberEntry as read} from "../web/app/ws/number-entry.mjs";

test("negative, malformed and unit-bearing inputs are rejected rather than changed", () => {
  for (const raw of ["-12,5", "−12.5", "+12", "1e2", "80 мм", "1..2", "1,2.3", "12 50", "NaN", "Infinity"])
    assert.equal(read(raw).ok, false, raw);
});

test("blank, zero, decimal separator and integer-only boundaries retain their meaning", () => {
  assert.deepEqual(read(" "), {ok: true, value: null});
  assert.deepEqual(read("0"), {ok: true, value: 0});
  assert.deepEqual(read("12,5", {positive:true}), {ok: true, value: 12.5});
  assert.deepEqual(read(".5"), {ok: true, value: .5});
  assert.equal(read("0", {positive:true}).ok, false);
  assert.equal(read("2.5", {integer:true}).ok, false);
  assert.equal(read("9007199254740992", {integer:true}).ok, false);
  assert.deepEqual(read("7", {integer:true}), {ok: true, value: 7});
});
