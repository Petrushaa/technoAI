import test from "node:test";
import assert from "node:assert/strict";
import {createDraftSubmission} from "../web/app/ws/draft-submission.mjs";
import {createSaveQueue} from "../web/app/ws/save-queue.mjs";

test("reverting to the original batch still sends it after a different in-flight save", async () => {
  const form = createDraftSubmission(4);
  const queue = createSaveQueue();
  const values = [];
  let release;
  const hold = new Promise(resolve => { release = resolve; });
  form.edit("10");
  const ten = form.start();
  const first = queue.add(async () => {
    await hold;
    values.push(10);
    form.commit(ten, 10);
    form.finish(ten);
  });
  form.edit("4");
  const four = form.start();
  assert.ok(four);
  const second = queue.add(() => {
    assert.equal(form.value(), "4");
    values.push(4);
    form.commit(four, 4);
    form.finish(four);
  });
  assert.equal(form.dirty(), true);
  release();
  await Promise.all([first, second]);
  assert.deepEqual(values, [10, 4]);
  assert.equal(form.value(), 4);
  assert.equal(form.dirty(), false);
});

test("older responses do not wipe new edits or skip their blur", () => {
  const form = createDraftSubmission(40);
  form.edit("42");
  const fortyTwo = form.start();
  form.edit("47");
  const fortySeven = form.start();
  form.sync(40);
  form.commit(fortyTwo, 42);
  form.finish(fortyTwo);
  assert.equal(form.value(), "47");
  assert.equal(form.dirty(), true);
  assert.equal(form.start(), null); // Duplicate blur while 47 waits.
  form.commit(fortySeven, 47);
  form.finish(fortySeven);
  assert.equal(form.value(), 47);
  assert.equal(form.dirty(), false);
});

test("failure preserves the latest draft and permits a retry", () => {
  const form = createDraftSubmission(12);
  form.edit("4,5");
  const first = form.start();
  form.finish(first);
  form.sync(8);
  assert.equal(form.value(), "4,5");
  assert.equal(form.dirty(), true);
  const retry = form.start();
  form.commit(retry, 4.5);
  form.finish(retry);
  assert.equal(form.value(), 4.5);
  assert.equal(form.dirty(), false);
});
