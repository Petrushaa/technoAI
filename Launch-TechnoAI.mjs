import {spawn} from "node:child_process";
import {randomUUID} from "node:crypto";
import {existsSync} from "node:fs";
import {readFile, readdir} from "node:fs/promises";
import {createConnection} from "node:net";
import {join} from "node:path";
import {fileURLToPath} from "node:url";
import {parseEnv} from "node:util";
import {setTimeout as delay} from "node:timers/promises";
import {makeTestWorkspace, processGroup, testSettings} from "./tests/launch-isolation.mjs";

const root = fileURLToPath(new URL(".", import.meta.url));
const web = join(root, "web");
const nextCli = folder => join(folder, "node_modules", "next", "dist", "bin", "next");
const py = process.platform === "win32" ? join(root, ".venv", "Scripts", "python.exe")
  : join(root, ".venv", "bin", "python");
const python = existsSync(py) ? py : (process.platform === "win32" ? "python" : "python3");
const args = new Set(process.argv.slice(2));
const browserLive = args.has("--browser-live-p1");
const browserTest = args.has("--browser-test") || browserLive;
const submission = args.has("--check-submission");
const checkLocal = args.has("--check-local") || submission;
const verify = checkLocal || browserTest || args.has("--verify");
const kit = args.has("--case-kit") || (browserTest && process.env.TECHNOAI_TEST_ENGINEERING === "1");
const empty = args.has("--empty-catalog") || (browserTest && process.env.TECHNOAI_TEST_EMPTY === "1");
const signal = new AbortController();
const group = processGroup(signal.signal);
let stopping = null;
let workspace = null;
for (const [name, code] of [["SIGINT", 130], ["SIGTERM", 143]]) {
  process.once(name, () => {
    process.exitCode = code;
    signal.abort();
    stopping ||= group.stop();
  });
}

function readPort(k, fallback) {
  const n = Number(process.env[k] || fallback);
  if (!Number.isInteger(n) || n < 1024 || n > 65535) throw new Error("Invalid local port: " + k);
  return n;
}
const local = port => "http://127.0.0.1:" + port;
const fetchLocal = (url, options = {}, timeout = 10000) => fetch(url, {
  ...options, signal: AbortSignal.any([signal.signal, AbortSignal.timeout(timeout)]),
});
async function health(url) {
  try {
    const r = await fetchLocal(url, {}, 1800);
    if (!r.ok) return false;
    const d = await r.json();
    return d.ok === true && d.mode === "local" && d.release === false;
  } catch { return false; }
}
async function awaitHealth(url, owned = []) {
  const until = Date.now() + 35000;
  while (!(await health(url))) {
    if (Date.now() > until || owned.some(x => x.result)) {
      throw new Error("Could not start TechnoAI. See the messages above.");
    }
    await delay(350, null, {signal: signal.signal});
  }
}
function busy(port) {
  return new Promise(ok => {
    const socket = createConnection({host: "127.0.0.1", port});
    socket.setTimeout(800);
    socket.once("connect", () => { socket.destroy(); ok(true); });
    socket.once("timeout", () => { socket.destroy(); ok(false); });
    socket.once("error", () => ok(false));
  });
}

async function verifyHttp(origin, mode) {
  if (!(await fetchLocal(origin)).ok) throw new Error("Next.js page unavailable");
  const projects = await fetchLocal(origin + "/backend/ws/projects");
  const list = projects.ok ? await projects.json() : null;
  if (!Array.isArray(list) || list.length !== 0) throw new Error("Expected a fresh database");
  const response = await fetchLocal(origin + "/backend/project", {}, 30000);
  if (!response.ok) throw new Error("Project API unavailable");
  const project = await response.json();
  if (mode === "empty") {
    if (project.drawings.length !== 0) throw new Error("Expected an empty catalog");
    console.log("LAUNCH_OK: empty catalog and fresh project database");
    return;
  }
  if (!project.drawings.length) throw new Error("No drawings loaded");
  const first = project.drawings[0].id;
  const source = origin + "/backend/source/" + first;
  const pdf = await fetchLocal(source, {headers: {Range: "bytes=0-4"}});
  if (pdf.status !== 206 || await pdf.text() !== "%PDF-") throw new Error("PDF range fetch failed");
  const excel = await fetchLocal(origin + "/backend/drawings/" + first + "/export.xlsx");
  const file = Buffer.from(await excel.arrayBuffer());
  if (!excel.ok || file.subarray(0, 2).toString() !== "PK") throw new Error("XLSX download failed");
  const pdfFull = await fetchLocal(source);
  if (!pdfFull.ok) throw new Error("PDF download failed");
  const form = new FormData();
  form.set("file", new Blob([await pdfFull.arrayBuffer()], {type: "application/pdf"}), "probe.pdf");
  const upload = await fetchLocal(origin + "/backend/drawings/upload", {method: "POST", body: form}, 15000);
  if (!upload.ok || !(await upload.json()).temporary) throw new Error("PDF upload through Next.js failed");
  console.log("LAUNCH_OK: " + project.drawings.length + " drawings, " + project.files.length +
    " files; PDF range, PDF upload and XLSX OK");
}

async function runLocalTests(work, env) {
  const tests = (await readdir(join(work, "tests"))).sort();
  const nodeTests = tests.filter(name => name.endsWith(".test.mjs"));
  const pythonTests = tests.filter(name => /^test_dot_\w+\.py$/.test(name) || name === "test_vector_pdf.py");
  if (!nodeTests.length || !pythonTests.length) throw new Error("Missing local Node or Python tests");

  console.log("LOCAL_NODE: " + nodeTests.length + " test files");
  const js = group.start(process.execPath, ["--test", ...nodeTests.map(name => join("tests", name))],
    {cwd: work, env});
  await group.result(js, "Node regressions");

  if (submission) {
    const submissionTests = ["test_submission_p1.py", "test_stage_question.py", "test_e2e_review_regressions.py"];
    const suite = group.start(python, ["-B", "-m", "pytest", "-q", "-rs", "-p", "no:cacheprovider",
      ...submissionTests.map(name => join("tests", name))], {cwd: work, env});
    await group.result(suite, "Python integration tests including P1", 180000);
    return;
  }
  console.log("LOCAL_PYTHON: unittest " + pythonTests.join(", ") + " (not the full pytest suite)");
  const code = [
    "import sys, unittest",
    "sys.path.insert(0, 'tests')",
    "suite = unittest.defaultTestLoader.loadTestsFromNames(sys.argv[1:])",
    "if not suite.countTestCases(): sys.exit('No autonomous Python tests found')",
    "sys.exit(not unittest.TextTestRunner(verbosity=2).run(suite).wasSuccessful())",
  ].join("\n");
  const py = group.start(python, ["-B", "-c", code, ...pythonTests.map(name => name.slice(0, -3))],
    {cwd: work, env});
  await group.result(py, "Python unittest");
}

async function assertNoPublicSecret(dir, marker) {
  let checked = 0;
  for (const entry of await readdir(dir, {withFileTypes: true})) {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) checked += await assertNoPublicSecret(path, marker);
    else if (entry.isFile()) {
      if ((await readFile(path)).includes(marker)) throw new Error("Synthetic server secret reached public build assets");
      checked += 1;
    }
  }
  return checked;
}

async function runCheck() {
  const mode = kit ? "kit" : empty || browserTest ? "empty" : "demo";
  console.log("TechnoAI: building a separate test copy with no working data or API keys");
  workspace = await makeTestWorkspace(root, mode, {includeTests: checkLocal});
  const env = testSettings(process.env, root, workspace.work, mode);
  if (checkLocal) await runLocalTests(workspace.work, env);
  const next = nextCli(workspace.web);
  const marker = submission ? "technoai-submission-" + randomUUID() : null;
  const buildEnv = marker ? {...env, OPENAI_API_KEY: marker, TECHNOAI_PROJECT_DELETE_KEY: marker} : env;
  const build = group.start(process.execPath, [next, "build"], {cwd: workspace.web, env: buildEnv});
  await group.result(build, "Test production build");
  if (marker) {
    const assets = await assertNoPublicSecret(join(workspace.web, ".next", "static"), marker);
    if (!assets) throw new Error("No public build files checked");
    console.log("PUBLIC_ASSETS_OK: synthetic server secret absent from " + assets + " files");
  }

  // Both servers bind to port 0: the OS chooses and reserves two free ports.
  // Never connect a test to an already-running instance on an inherited port.
  const apiEnv = {...env};
  if (browserLive) {
    const path = join(root, ".env");
    const dotenv = existsSync(path) ? parseEnv((await readFile(path, "utf8")).replace(/^\uFEFF/, "")) : {};
    for (const key of ["OPENAI_API_KEY", "OPENAI_BASE_URL", "OPENAI_MODEL", "OPENAI_PROXY", "OPENAI_TIMEOUT"]) {
      if (process.env[key] !== undefined || dotenv[key] !== undefined) apiEnv[key] = process.env[key] ?? dotenv[key];
    }
    if (!apiEnv.OPENAI_API_KEY?.trim()) throw new Error("Missing local API key for the live P1 browser check");
  }
  const api = group.start(python, ["-m", "uvicorn", "backend.main:app", "--host", "127.0.0.1", "--port", "0"],
    {cwd: workspace.work, env: apiEnv, capture: true});
  const ap = await group.port(api, /Uvicorn running on http:\/\/127\.0\.0\.1:(\d+)/, "Test API");
  await awaitHealth(local(ap) + "/api/health", [api]);
  const webEnv = {...env, TECHNOAI_API_PORT: String(ap)};
  const site = group.start(process.execPath, [next, "start", "--hostname", "127.0.0.1", "--port", "0"],
    {cwd: workspace.web, env: webEnv, capture: true});
  const wp = await group.port(site, /\bLocal:\s+http:\/\/127\.0\.0\.1:(\d+)/, "Test web server");
  await awaitHealth(local(wp) + "/backend/health", [api, site]);
  await verifyHttp(local(wp), mode);
  if (submission) console.log("CHECK_SUBMISSION_OK: Node, Python P1 regressions, production build and demo HTTP smoke. Live AI is separate.");
  else if (checkLocal) console.log("CHECK_LOCAL_OK: Node regressions, selected Python unittest, production build and demo API. Full pytest not run.");
  if (browserTest) {
    const worker = group.start(process.execPath, [join(root, "tests", "browser_smoke.mjs")], {cwd: workspace.work,
      env: {...webEnv, TECHNOAI_WEB_PORT: String(wp), TECHNOAI_BROWSER_MODE: kit ? "kit" : "demo",
        TECHNOAI_BROWSER_FIXTURE: workspace.demo, TECHNOAI_TEST_WORKSPACE: workspace.work,
        TECHNOAI_BROWSER_LIVE_P1: browserLive ? "1" : "0", TECHNOAI_TEST_PYTHON: python}});
    await group.result(worker, "Browser checks", 125000);
  }
}

async function runApp() {
  const wp = readPort("TECHNOAI_WEB_PORT", 3000), ap = readPort("TECHNOAI_API_PORT", 8010);
  if (wp === ap) throw new Error("Web and API ports must differ.");
  const env = {...process.env, NEXT_TELEMETRY_DISABLED: "1",
    TECHNOAI_API_PORT: String(ap), TECHNOAI_WEB_PORT: String(wp)};
  const owned = [], apiHealth = local(ap) + "/api/health", webHealth = local(wp) + "/backend/health";
  if (!(await health(apiHealth))) {
    if (await busy(ap)) throw new Error("Port " + ap + " is already in use.");
    owned.push(group.start(python, ["-m", "backend.serve"], {cwd: root, env}));
  }
  await awaitHealth(apiHealth, owned);
  if (!(await health(webHealth))) {
    if (await busy(wp)) throw new Error("Port " + wp + " is already in use.");
    const mode = existsSync(join(web, ".next", "BUILD_ID")) ? "start" : "dev";
    owned.push(group.start(process.execPath, [nextCli(web), mode, "--hostname", "127.0.0.1", "--port", String(wp)],
      {cwd: web, env}));
  }
  await awaitHealth(webHealth, owned);
  console.log("\nTechnoAI: " + local(wp) + " (Ctrl+C to stop)\n");
  if (!args.has("--no-browser") && process.platform === "win32") {
    const browser = spawn("explorer.exe", [local(wp)], {stdio: "ignore", windowsHide: true, detached: true});
    browser.on("error", () => {});
    browser.unref();
  }
  if (owned.length) await Promise.race(owned.map(run => run.done));
}

try {
  if (!existsSync(nextCli(web))) throw new Error("Missing Next.js dependencies. See README.md.");
  if (checkLocal && (kit || empty || browserTest)) throw new Error("Run --check-local separately from kit, empty-catalog and browser checks");
  if (browserLive && (kit || empty)) throw new Error("Live P1 uses only the bundled demo PDF");
  if (kit && empty) throw new Error("Choose either --case-kit or --empty-catalog");
  if (!verify && (kit || empty)) throw new Error("--case-kit and --empty-catalog require --verify or --browser-test");
  if (verify) await runCheck();
  else await runApp();
} catch (error) {
  if (!signal.signal.aborted) {
    console.error(error.message);
    process.exitCode = 1;
  }
} finally {
  try {
    await (stopping || group.stop());
    if (workspace) await workspace.cleanup();
  } catch (error) {
    console.error("Could not finish test cleanup:", error.message);
    process.exitCode ||= 1;
  }
}
