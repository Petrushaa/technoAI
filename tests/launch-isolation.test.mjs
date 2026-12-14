import test from "node:test";
import assert from "node:assert/strict";
import {join, resolve} from "node:path";
import {portFromLog, testSettings} from "./launch-isolation.mjs";

const root = resolve("project");
const work = resolve("temp", "technoai-check-123");
const deployed = {
  TECHNOAI_REVIEW_DB: resolve("working.sqlite3"),
  TECHNOAI_INPUT_DIR: resolve("factory"),
  TECHNOAI_API_PORT: "8010",
  TECHNOAI_WEB_PORT: "3000",
  TECHNOAI_PROJECT_DELETE_KEY: "not-a-real-credential",
  TECHNOAI_ALLOWED_ORIGINS: "https://example.test",
  OPENAI_API_KEY: "not-a-real-credential",
  OPENAI_BASE_URL: "https://example.test",
  OPENAI_PROXY: "https://example.test",
};

test("the standard check cannot inherit a working DB, ports, catalog or model credentials", () => {
  for (const mode of ["empty", "demo"]) {
    const env = testSettings(deployed, root, work, mode);
    assert.equal(env.TECHNOAI_REVIEW_DB, join(work, "data", "reviews.sqlite3"));
    assert.equal(env.TECHNOAI_INPUT_DIR, join(work, "input"));
    assert.equal(env.TECHNOAI_API_PORT, "0");
    assert.equal(env.TECHNOAI_WEB_PORT, "0");
    for (const key of ["OPENAI_API_KEY", "OPENAI_BASE_URL", "OPENAI_PROXY",
      "TECHNOAI_PROJECT_DELETE_KEY", "TECHNOAI_ALLOWED_ORIGINS"]) {
      assert.equal(env[key], "");
    }
  }
  assert.equal(deployed.TECHNOAI_API_PORT, "8010");
});

test("a case-kit check can read selected source files without inheriting the working DB", () => {
  const env = testSettings(deployed, root, work, "kit");
  assert.equal(env.TECHNOAI_INPUT_DIR, deployed.TECHNOAI_INPUT_DIR);
  assert.notEqual(env.TECHNOAI_REVIEW_DB, deployed.TECHNOAI_REVIEW_DB);
  assert.equal(env.OPENAI_API_KEY, "");
});

test("uses a real loopback port emitted by the owned server instead of the requested port 0", () => {
  const marker = /Uvicorn running on http:\/\/127\.0\.0\.1:(\d+)/;
  assert.equal(portFromLog("INFO: Uvicorn running on http://127.0.0.1:50123\n", marker), 50123);
  assert.equal(portFromLog("INFO: Uvicorn running on http://127.0.0.1:0\n", marker), null);
  assert.equal(portFromLog("INFO: Uvicorn running on http://127.0.0.1:67890\n", marker), null);
  assert.equal(portFromLog("INFO: Uvicorn running on http://localhost:3000\n", marker), null);
});
