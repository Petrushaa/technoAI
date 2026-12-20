import {spawn} from "node:child_process";
import {constants} from "node:fs";
import {copyFile, cp, mkdir, mkdtemp, readdir, realpath, rm} from "node:fs/promises";
import {tmpdir} from "node:os";
import {basename, dirname, join, resolve} from "node:path";
import {setTimeout as delay} from "node:timers/promises";

export const DEMO_PDF = "TechnoAI-demo-shaft.pdf";
const prefix = "technoai-check-";

export function testSettings(baseEnv, root, work, mode) {
  return {
    ...baseEnv,
    NEXT_TELEMETRY_DISABLED: "1",
    PYTHONDONTWRITEBYTECODE: "1",
    PYTHONUNBUFFERED: "1",
    OPENAI_API_KEY: "",
    TECHNOAI_TEST_LIVE_P1: "0",
    OPENAI_BASE_URL: "",
    OPENAI_MODEL: "",
    OPENAI_PROXY: "",
    OPENAI_TIMEOUT: "90",
    TECHNOAI_ALLOWED_ORIGINS: "",
    TECHNOAI_PROJECT_DELETE_KEY: "",
    TECHNOAI_INPUT_DIR: mode === "kit"
      ? resolve(root, baseEnv.TECHNOAI_INPUT_DIR || "Приложение к заданию")
      : join(work, "input"),
    TECHNOAI_REVIEW_DB: join(work, "data", "reviews.sqlite3"),
    TECHNOAI_API_PORT: "0",
    TECHNOAI_WEB_PORT: "0",
  };
}

export async function makeTestWorkspace(root, mode, {includeTests = false} = {}) {
  const work = await mkdtemp(join(tmpdir(), prefix));
  const web = join(work, "web");
  const demo = join(work, "demo", DEMO_PDF);
  const cleanup = async () => {
    // Restrict recursive removal to the directory allocated by this invocation.
    if (dirname(resolve(work)) !== resolve(tmpdir()) || !basename(work).startsWith(prefix)) {
      throw new Error("Refusing to remove unexpected test workspace");
    }
    try {
      await rm(work, {recursive: true, force: true, maxRetries: 5, retryDelay: 200});
    } catch (error) {
      if (process.platform !== "win32" || !["EBUSY", "EPERM"].includes(error.code) ||
          !resolve(error.path || work).startsWith(join(resolve(work), "technoai-smoke-"))) throw error;
      console.warn("Windows retained a locked temporary browser profile; no working data or .env was copied.");
    }
  };
  try {
    await Promise.all(["web", "backend", "input", "data", "demo"].map(f => mkdir(join(work, f))));
    await copyFile(join(root, "demo", DEMO_PDF), demo);
    if (mode === "demo") await copyFile(demo, join(work, "input", DEMO_PDF));
    // No .env, .next, runtime data, or project uploads are carried over.
    for (const f of await readdir(join(root, "backend"), {withFileTypes: true})) {
      if (f.isFile() && /\.(py|json)$/.test(f.name)) {
        await copyFile(join(root, "backend", f.name), join(work, "backend", f.name));
      }
    }
    for (const f of ["package.json", "package-lock.json", "next.config.mjs"]) {
      await copyFile(join(root, "web", f), join(web, f));
    }
    for (const f of ["app", "public", "node_modules"]) {
      const options = {recursive: true, mode: constants.COPYFILE_FICLONE};
      if (f === "node_modules") options.filter = src => basename(src) !== ".cache";
      await cp(await realpath(join(root, "web", f)), join(web, f), options);
    }
    if (includeTests) {
      await mkdir(join(work, "tests"));
      for (const f of await readdir(join(root, "tests"), {withFileTypes: true})) {
        if (f.isFile() && /\.(mjs|py)$/.test(f.name)) {
          await copyFile(join(root, "tests", f.name), join(work, "tests", f.name));
        }
      }
    }
    return {work, web, demo, cleanup};
  } catch (error) {
    await cleanup();
    throw error;
  }
}

export function portFromLog(output, marker) {
  const line = output.match(marker);
  const port = Number(line?.[1]);
  return Number.isInteger(port) && port > 0 && port <= 65535 ? port : null;
}

export function processGroup(signal) {
  const children = new Set();
  function start(bin, args, {cwd, env, capture = false} = {}) {
    signal.throwIfAborted();
    const child = spawn(bin, args, {cwd, env, windowsHide: true,
      stdio: capture ? ["ignore", "pipe", "pipe"] : "inherit"});
    const run = {child, output: "", result: null};
    const save = result => { run.result = result; return result; };
    run.done = new Promise(done => {
      child.once("error", error => done(save({error})));
      child.once("close", (code, signal) => done(save({code, signal})));
    }).finally(() => children.delete(run));
    children.add(run);
    if (capture) for (const [source, dest] of [[child.stdout, process.stdout], [child.stderr, process.stderr]]) {
      source.on("data", bytes => {
        run.output = (run.output + bytes.toString("utf8")).slice(-32768);
        dest.write(bytes);
      });
    }
    return run;
  }

  async function result(run, label, timeout = 120000) {
    const end = Date.now() + timeout;
    while (!run.result) {
      if (Date.now() > end) throw new Error(label + " timed out");
      await delay(50, null, {signal});
    }
    if (run.result.error) throw run.result.error;
    if (run.result.code !== 0) throw new Error(label + " failed (" + (run.result.code ?? run.result.signal) + ")");
  }

  async function port(run, marker, label) {
    const end = Date.now() + 35000;
    for (;;) {
      if (run.result?.error) throw run.result.error;
      if (run.result || Date.now() > end) throw new Error(label + " failed to bind to a test port");
      const value = portFromLog(run.output, marker);
      if (value) return value;
      await delay(50, null, {signal});
    }
  }

  async function stop() {
    for (const run of [...children].reverse()) {
      if (run.result || !run.child.pid) continue;
      if (process.platform === "win32") {
        // Only terminate trees we launched, not all Node/Python/browser processes.
        await new Promise(done => {
          const killer = spawn("taskkill.exe", ["/PID", String(run.child.pid), "/T", "/F"],
            {stdio: "ignore", windowsHide: true});
          killer.once("error", done);
          killer.once("close", done);
        });
      }
      if (!run.result) run.child.kill();
      await Promise.race([run.done, delay(2500, null, {ref: false})]);
      if (!run.result) run.child.kill("SIGKILL");
      await Promise.race([run.done, delay(2000, null, {ref: false})]);
      if (!run.result) throw new Error("An owned test process did not stop");
    }
  }

  return {start, result, port, stop};
}
