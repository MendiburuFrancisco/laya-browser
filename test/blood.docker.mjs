// Integration tests against the real Blood Browser. Needs Docker: npm run test:blood
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { execFileSync, spawn } from "node:child_process";
import { mkdtemp, readFile, readdir, rm, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { chromium } from "playwright";
import { JevBrowser } from "../src/session.mjs";
import { runAgentTask } from "../src/blood-agent.mjs";

process.env.JEV_CACHE = "0";
const ROOT = fileURLToPath(new URL("..", import.meta.url));
const containers = () => execFileSync("docker", ["ps", "-aq", "--filter", "name=laya-blood-"]).toString().split("\n").filter(Boolean);
const createdSince = before => containers().filter(id => !before.has(id));
const eventually = async (fn, ms = 10_000) => { for (const end = Date.now() + ms; Date.now() < end;) { if (await fn()) return true; await new Promise(r => setTimeout(r, 200)); } return false; };
const ownedContainer = async before => {
  assert.ok(await eventually(() => createdSince(before).length > 0), "this run created its Blood container");
  const own = createdSince(before);
  assert.equal(own.length, 1, "this scope owns exactly one newly created container");
  return own[0];
};
const isPresent = id => execFileSync("docker", ["ps", "-aq", "--no-trunc", "--filter", `id=${id}`]).toString().trim() === id;
let server, base, dir, clicks = 0; const modelCalls = [];

before(async () => {
  dir = await mkdtemp(path.join(os.tmpdir(), "laya blood,test-"));   // space and comma on purpose
  server = createServer((req, res) => {
    let body = "";
    req.on("data", d => body += d).on("end", () => {
      if (req.url === "/report") { res.writeHead(200, { "Content-Disposition": 'attachment; filename="report.csv"' }); return res.end("id,value\n1,ok\n"); }
      if (req.url === "/clicked") { clicks++; return res.end(); }
      if (req.url.startsWith("/bad")) { res.writeHead(401); return res.end("{}"); }
      if (req.method === "POST") {
        modelCalls.push({ url: req.url, auth: req.headers.authorization });
        res.setHeader("content-type", "application/json");
        return res.end(JSON.stringify({ id: "1", object: "chat.completion", model: "m", choices: [{ index: 0, finish_reason: "stop", message: { role: "assistant", content: "Local shop" } }], usage: { prompt_tokens: 1, completion_tokens: 1, total_tokens: 2 } }));
      }
      res.setHeader("content-type", "text/html");
      res.end(`<title>Shop</title><h1>Local shop</h1><a id="dl" href="/report">Report</a><input type="file" id="f"><button id="go" onclick="fetch('/clicked')">Go</button>`);
    });
  });
  await new Promise(r => server.listen(0, "127.0.0.1", r));
  base = `http://localhost:${server.address().port}`;
});
after(async () => { server.closeAllConnections(); server.close(); await rm(dir, { recursive: true, force: true }); });

test("session: localhost, downloads and uploads work, and close removes the container", async () => {
  const before = new Set(containers());
  const b = await JevBrowser.launch({ use: "blood", downloadsDir: dir });
  const ownId = await ownedContainer(before);
  try {
    assert.equal((await b.open(base.replace("localhost", "127.0.0.1"))).title, "Shop", "127.0.0.1 on the first request");
    assert.equal((await b.open(base)).title, "Shop");
    for (let i = 0; i < 2; i++) {
      const afterId = b.downloads.items.at(-1)?.id ?? "";
      await b.page.click("#dl");
      const r = await b.downloads.wait({ afterId, timeoutMs: 10_000 });
      assert.equal(r.status, "completed", JSON.stringify(r));
      assert.equal(await readFile(r.downloads[0].path, "utf8"), "id,value\n1,ok\n");
    }
    assert.deepEqual((await readdir(dir)).filter(f => f.startsWith("report")).sort(), ["report (1).csv", "report.csv"]);
    await writeFile(path.join(dir, "up.txt"), "hello");
    await b.page.setInputFiles("#f", path.join(dir, "up.txt"));
    assert.equal(await b.page.evaluate(() => document.querySelector("#f").files[0].text()), "hello");
  } finally { await b.close(); }
  assert.ok(await eventually(() => !isPresent(ownId)), `owned container ${ownId} removed`);
});

test("recording: one playable video per tab; stop and restart keep the page", async () => {
  const videos = path.join(dir, "videos");
  const b = await JevBrowser.launch({ use: "blood", downloadsDir: dir, recordVideo: { dir: videos, size: { width: 640, height: 360 } } });
  const viewer = await chromium.launch();
  try {
    await b.open(base);
    const stopped = await b.stopRecording();
    assert.deepEqual(stopped.videos.map(v => v.status), ["completed"]);
    assert.equal(await b.page.title(), "Shop", "the page stays open");
    await b.newTab({ url: base });
    assert.equal((await b.startRecording()).videos.length, 3, "one new video for each open tab");
    const closed = await b.close();
    assert.deepEqual(closed.videos.map(v => v.status), ["completed", "completed", "completed"]);
    assert.equal((await readdir(videos)).length, 3, "no extra files");
    // Chromium decodes the files: Blood Browser records WebM but does not play it.
    const page = await viewer.newPage();
    for (const v of closed.videos) {
      const size = await page.evaluate(src => new Promise((resolve, reject) => {
        const video = document.createElement("video");
        video.onloadeddata = () => resolve([video.videoWidth, video.videoHeight]);
        video.onerror = () => reject(new Error("Cannot decode the video"));
        video.src = src;
      }), `data:video/webm;base64,${(await readFile(v.path)).toString("base64")}`);
      assert.deepEqual(size, [640, 360]);
    }
  } finally { await viewer.close(); await b.close(); }
});

test("killing the process removes only its container while another session stays live", async () => {
  const survivorBefore = new Set(containers());
  const survivor = await JevBrowser.launch({ use: "blood", downloadsDir: dir });
  const survivorId = await ownedContainer(survivorBefore);
  await survivor.open(base);
  const childBefore = new Set(containers());
  const code = `import("./src/session.mjs").then(async m => { await m.JevBrowser.launch({ use: "blood", downloadsDir: process.argv[1] }); console.log("up"); setInterval(() => {}, 1000); })`;
  const child = spawn(process.execPath, ["-e", code, dir], { cwd: ROOT, stdio: ["ignore", "pipe", "inherit"] });
  await new Promise((resolve, reject) => { child.stdout.once("data", resolve); child.once("exit", () => reject(new Error("launch failed"))); });
  const childId = await ownedContainer(childBefore);
  child.kill("SIGKILL");
  assert.ok(await eventually(() => !isPresent(childId)), `killed process container ${childId} removed`);
  assert.equal(await survivor.page.title(), "Shop", "the other session remains operational");
  await survivor.close();
  assert.ok(await eventually(() => !isPresent(survivorId)), `survivor container ${survivorId} removed after normal close`);
});

test("MCP: switches Chromium -> Blood -> Chromium", async () => {
  const client = new Client({ name: "blood-test", version: "0" });
  await client.connect(new StdioClientTransport({ command: process.execPath, args: [path.join(ROOT, "bin/laya-browser-mcp.mjs")],
    env: { ...process.env, JEV_BROWSER: "", JEV_BROWSER_HEADED: "0", JEV_BROWSER_PROFILE: path.join(dir, "profile"), JEV_BROWSER_DOWNLOADS_DIR: dir, JEV_CACHE: "0" } }));
  const call = async (name, args = {}) => { const r = await client.callTool({ name, arguments: args }); return { error: r.isError, text: r.content[0].text }; };
  const open = async args => { const r = await call("browser_open", { url: base, ...args }); assert.ok(!r.error, r.text); return JSON.parse(r.text); };
  try {
    assert.equal((await open()).browser, "chromium");
    const refused = await call("browser_open", { url: base, browser: "blood" });
    assert.ok(refused.error); assert.match(refused.text, /browser_close/);
    await call("browser_close");
    const blood = await open({ browser: "blood" });
    assert.equal(blood.browser, "blood"); assert.equal(blood.title, "Shop");
    assert.equal((await open()).browser, "blood", "the open session keeps its browser");
    await call("browser_close");
    assert.equal((await open({ browser: "chromium" })).browser, "chromium");
    const agent = await call("browser_agent_task", { url: base, commands: ['/extract {"name":"h1"}'], allow_private_networks: true });
    assert.ok(!agent.error, agent.text); assert.match(JSON.parse(agent.text).output, /"name":"Local shop"/);
  } finally { await call("browser_close"); await client.close(); }
});

test("agent commands: extract, save and load a script, and stop at the first failure", async () => {
  const opts = { downloadsDir: dir }, common = { url: base, allow_private_networks: true };
  const saved = await runAgentTask({ ...common, commands: ['/extract {"name":"h1"}', "/save shop.js"] }, opts);
  assert.equal(saved.status, "done", JSON.stringify(saved));
  assert.match(await readFile(saved.saved[0], "utf8"), /page\.extract/);
  await assert.rejects(runAgentTask({ ...common, commands: ["/links", "/save shop.js"] }, opts), /already exists/);
  const loaded = await runAgentTask({ allow_private_networks: true, commands: ["/load shop.js"] }, opts);
  assert.equal(loaded.status, "done"); assert.match(loaded.output, /Local shop/);

  const failed = await runAgentTask({ ...common, commands: ["/click #missing", "/click #go"] }, opts);
  assert.equal(failed.status, "error"); assert.equal(failed.failed_command, "/click #missing"); assert.equal(failed.not_run, 1);
  assert.equal(clicks, 0, "the command after the failure did not run");
  const blocked = await runAgentTask({ url: base, commands: ["/links"] }, opts);
  assert.equal(blocked.status, "error", "private addresses need allow_private_networks");
});

test("agent task: uses a model server on this computer", async () => {
  const env = { BLOOD_BROWSER_PROVIDER: "compatible", BLOOD_BROWSER_MODEL: "m", OPENAI_API_KEY: "k", OPENAI_BASE_URL: `${base.replace("localhost", "127.0.0.1")}/v1` };
  const saved = Object.fromEntries(Object.keys(env).map(k => [k, process.env[k]]));
  Object.assign(process.env, env);
  try {
    const r = await runAgentTask({ task: "Read the heading", url: base.replace("localhost", "127.0.0.1"), allow_private_networks: true }, { downloadsDir: dir });
    assert.equal(r.status, "done", JSON.stringify(r)); assert.equal(r.output, "Local shop");
    assert.deepEqual(modelCalls[0], { url: "/v1/chat/completions", auth: "Bearer k" });
    const s = await runAgentTask({ task: "Read the heading", url: base, allow_private_networks: true, save_as: "model.js" }, { downloadsDir: dir });
    assert.equal(s.status, "done", JSON.stringify(s)); assert.match(await readFile(s.saved[0], "utf8"), /page\.goto/);
    process.env.OPENAI_BASE_URL = `${base}/bad`;
    const bad = await runAgentTask({ task: "Read the heading", url: base, allow_private_networks: true }, { downloadsDir: dir });
    assert.equal(bad.status, "error"); assert.match(bad.error, /No reply from the model/);
  } finally { for (const [k, v] of Object.entries(saved)) v === undefined ? delete process.env[k] : process.env[k] = v; }
});

test("agent: timeout and cancellation remove their containers", async () => {
  const before = new Set(containers());
  const r = await runAgentTask({ commands: ["/wait 60000"], timeout_ms: 3000 }, { downloadsDir: dir });
  assert.equal(r.status, "timeout");
  await assert.rejects(runAgentTask({ commands: ["/wait 60000"] }, { downloadsDir: dir, signal: AbortSignal.timeout(2000) }));
  assert.ok(await eventually(() => createdSince(before).length === 0), "this test leaves no newly created container");
});
