import test from "node:test";
import assert from "node:assert/strict";
import {createSaveQueue} from "../web/app/ws/save-queue.mjs";

test("navigation waits for in-flight and subsequently queued saves", async () => {
  const q = createSaveQueue();
  const events = [];
  let release;
  q.add(() => new Promise(resolve => { release = () => { events.push("saved-1"); resolve(); }; }));
  const nav = q.idle().then(() => events.push("navigation"));
  await Promise.resolve();
  assert.deepEqual(events, []);
  q.add(async () => { events.push("saved-2"); });
  release();
  await nav;
  assert.deepEqual(events, ["saved-1", "saved-2", "navigation"]);
});

test("a failed save remains distinguishable from success and does not jam the queue", async () => {
  const q = createSaveQueue();
  let dirty = true;
  await assert.rejects(q.add(() => { throw new Error("offline"); }), /offline/);
  await q.idle();
  assert.equal(dirty, true);
  q.add(() => { dirty = false; });
  await q.idle();
  assert.equal(dirty, false);
});
