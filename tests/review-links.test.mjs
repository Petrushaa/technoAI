import test from "node:test";
import assert from "node:assert/strict";
import {focusReviewField, reviewTarget} from "../web/app/ws/review-links.mjs";

test("links to an exact field in the current stage, not a similarly named or hidden one", () => {
  const diameter = {id: "blank_d"};
  const speed = {id: "turn:v", op: "turn"};
  const fields = [diameter, speed];
  assert.equal(reviewTarget("blank_d", fields, 1), diameter);
  assert.equal(reviewTarget("turn:v", fields, 6), speed);
  assert.equal(reviewTarget("turn:v", fields, 2), null);
  for (const id of ["", "blank", "other:d", null, {id: "blank_d"}]) {
    assert.equal(reviewTarget(id, fields, 1), null);
  }
});

test("focuses an actual input or the read-only row, and scrolls on every click", () => {
  const calls = [];
  const row = {
    querySelector: () => ({focus: opts => calls.push(["input", opts])}),
    focus: opts => calls.push(["row", opts]),
    scrollIntoView: opts => calls.push(["scroll", opts])
  };
  assert.equal(focusReviewField(row), true);
  assert.equal(focusReviewField(row), true);
  row.querySelector = () => null;
  assert.equal(focusReviewField(row), true);
  assert.equal(focusReviewField(null), false);
  assert.deepEqual(calls.map(x => x[0]), ["input", "scroll", "input", "scroll", "row", "scroll"]);
  assert.deepEqual(calls[0][1], {preventScroll: true});
  assert.equal(calls[1][1].block, "center");
});
