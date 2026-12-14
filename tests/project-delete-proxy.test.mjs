import test from "node:test";
import assert from "node:assert/strict";
import {DELETE} from "../web/app/backend/[...path]/route.js";

test("the project-delete key is forwarded only to deletion of a project itself", async (t) => {
  // The HTTP call is mocked; do not inherit an active app's port or the test launcher port 0.
  const previousPort = process.env.TECHNOAI_API_PORT;
  process.env.TECHNOAI_API_PORT = "18010";
  t.after(() => {
    if (previousPort === undefined) delete process.env.TECHNOAI_API_PORT;
    else process.env.TECHNOAI_API_PORT = previousPort;
  });
  const calls = [];
  t.mock.method(globalThis, "fetch", async (url, opts) => {
    calls.push({path: url.pathname, key: opts.headers.get("x-project-delete-key")});
    return Response.json({ok: true});
  });
  const headers = {"X-Project-Delete-Key": "unit-test-key"};
  for (const path of [["ws", "projects", "test"], ["ws", "projects", "test", "files", "test"]]) {
    const req = new Request("https://example.test/backend/" + path.join("/"), {method: "DELETE", headers});
    assert.equal((await DELETE(req, {params: {path}})).status, 200);
  }
  assert.deepEqual(calls, [
    {path: "/api/ws/projects/test", key: "unit-test-key"},
    {path: "/api/ws/projects/test/files/test", key: null},
  ]);
});
