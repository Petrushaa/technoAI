import test from "node:test";
import assert from "node:assert/strict";
import {routeKindChanges} from "../web/app/ws/route-edits.mjs";

const kinds = [{key: "turn"}, {key: "mill"}, {key: "control"}];
const saved = [{id: "turn", kind: "turn"}, {id: "opold", kind: null}, {id: "control", kind: "control"}];

test("a new route operation needs a supported type; legacy untyped entries can remain", () => {
  const draft = [{...saved[0], title: "Уточнено"}, saved[1], saved[2]];
  assert.deepEqual(routeKindChanges(saved, draft, kinds), {needsKind: [], resetsData: []});
  assert.deepEqual(routeKindChanges(saved, [...draft, {id: "opnew", kind: ""}], kinds), {needsKind: ["opnew"], resetsData: []});
  assert.deepEqual(routeKindChanges(saved, [...draft, {id: "opnew", kind: "unsupported"}], kinds), {needsKind: ["opnew"], resetsData: []});
  assert.deepEqual(routeKindChanges(saved, [...draft, {id: "opnew", kind: "mill"}], kinds), {needsKind: [], resetsData: []});
});

test("renaming and reordering do not reset data; choosing another type affects only the matching stable IDs", () => {
  assert.deepEqual(routeKindChanges(saved, [saved[2], saved[0], saved[1]], kinds), {needsKind: [], resetsData: []});
  assert.deepEqual(routeKindChanges(saved, [{...saved[0], kind: "mill"}, {...saved[1], kind: "turn"}, saved[2]], kinds),
    {needsKind: [], resetsData: ["turn", "opold"]});
  assert.deepEqual(routeKindChanges(saved, [{...saved[0], kind: ""}, saved[1], saved[2]], kinds),
    {needsKind: ["turn"], resetsData: ["turn"]});
});
