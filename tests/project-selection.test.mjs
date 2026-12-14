import test from "node:test";
import assert from "node:assert/strict";
import {createProjectSelection} from "../web/app/ws/project-selection.mjs";

const data = (id, version = 0) => ({project: {id}, version});
const deferred = () => {
  let resolve, reject;
  const promise = new Promise((ok, no) => {resolve = ok; reject = no;});
  return {promise, resolve, reject};
};

test("opening A then B only applies B even when A resolves last", async () => {
  const selection = createProjectSelection();
  const a = deferred();
  const b = deferred();
  const displayed = [];
  const apply = d => displayed.push(d.project.id);
  const pa = selection.open("A", () => a.promise, apply);
  const pb = selection.open("B", () => b.promise, apply);
  b.resolve(data("B"));
  a.resolve(data("A"));
  assert.deepEqual(await Promise.all([pa, pb]), [false, true]);
  assert.deepEqual(displayed, ["B"]);
  assert.equal(await selection.update("A", assert.fail, apply), false);
  assert.equal(await selection.update("B", async id => data(id), apply), true);
  assert.deepEqual(displayed, ["B", "B"]);
});

test("a stale error never replaces or reports over the newer project", async () => {
  const selection = createProjectSelection();
  const a = deferred();
  const pa = selection.open("A", () => a.promise, assert.fail);
  await selection.open("B", async () => data("B"), () => {});
  a.reject(Error("stale network error"));
  assert.equal(await pa, false);
  await assert.rejects(selection.update("B", async () => data("A"), assert.fail), /другого проекта/);
});

test("leaving or reopening the same project invalidates its old refresh", async () => {
  const selection = createProjectSelection();
  const a = deferred();
  await selection.open("A", async () => data("A"), () => {});
  const pa = selection.update("A", () => a.promise, assert.fail);
  selection.clear();
  await selection.open("A", async () => data("A", 2), () => {});
  a.resolve(data("A", 1));
  assert.equal(await pa, false);
});

test("latest full overview wins over slower refreshes and older snapshots after a run", async () => {
  const selection = createProjectSelection();
  await selection.open("A", async () => data("A"), () => {});
  const slow = deferred();
  const beforeRun = deferred();
  const revisions = [];
  const apply = d => revisions.push(d.version);
  const ps = selection.update("A", () => slow.promise, apply);
  await selection.update("A", async () => data("A", 2), apply);
  const pr = selection.update("A", () => beforeRun.promise, apply);
  await selection.update("A", async () => data("A", 3), apply, {mutation: true});
  slow.resolve(data("A", 1));
  beforeRun.resolve(data("A", 2));
  assert.deepEqual(await Promise.all([ps, pr]), [false, false]);
  assert.deepEqual(revisions, [2, 3]);
});
