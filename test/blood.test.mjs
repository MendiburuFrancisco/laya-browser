// Offline tests for Blood Browser: settings, argument building and validation. No Docker.
import { test } from "node:test";
import assert from "node:assert/strict";
import { JevBrowser } from "../src/session.mjs";
import { bind, dockerError, isBlood } from "../src/blood.mjs";
import { agentArgs, agentModel, parseAgentTask } from "../src/blood-agent.mjs";

const args = (input, model = null) => agentArgs(parseAgentTask(input), { model, downloadsDir: "/d", name: "n" });
const MODEL_ENV = ["BLOOD_BROWSER_PROVIDER", "BLOOD_BROWSER_MODEL", "ANTHROPIC_API_KEY", "ANTHROPIC_BASE_URL", "OPENAI_API_KEY", "OPENAI_BASE_URL"];
function withEnv(env, fn) {
  const saved = Object.fromEntries(MODEL_ENV.map(k => [k, process.env[k]]));
  for (const k of MODEL_ENV) process.env[k] = env[k] ?? "";
  try { return fn(); } finally { for (const [k, v] of Object.entries(saved)) v === undefined ? delete process.env[k] : process.env[k] = v; }
}

test("isBlood: only the blood names select Blood Browser", () => {
  for (const v of ["blood", " Blood ", "blood-browser"]) assert.ok(isBlood(v));
  for (const v of [undefined, "", "chromium", "chrome", "/opt/blood/chrome"]) assert.ok(!isBlood(v));
});

test("launch: headed mode and profiles are refused with Blood Browser", async () => {
  await assert.rejects(JevBrowser.launch({ use: "blood", headed: true }), /no visible window/);
  await assert.rejects(JevBrowser.launch({ use: "blood", userDataDir: "/p" }), /no persistent profile/);
});

test("dockerError: says whether Docker is missing or stopped", () => {
  assert.match(dockerError("", { code: "ENOENT" }).message, /Install Docker/);
  assert.match(dockerError("failed to connect to the docker API at npipe:////./pipe/x").message, /not running/);
  assert.match(dockerError("no such image").message, /no such image/);
});

test("bind: paths with commas stay in one field", () => {
  assert.match(bind("/a,b", "/downloads")[1], /^type=bind,"source=.*a,b",target=\/downloads$/);
});

test("agent: one of task or commands, and only known commands", () => {
  for (const [bad, why] of [
    [{}, /either/], [{ task: "x", commands: ["/links"] }, /either/],
    [{ task: " /click #buy" }, /plain language/], [{ task: "!document.title" }, /plain language/],
    [{ commands: ["!document.title"] }, /Unsupported/], [{ commands: ["/provider openai"] }, /Unsupported/],
    [{ commands: ["/goto https://a.test\n/click #x"] }, /Unsupported/], [{ commands: ["/save ../x.js"] }, /plain file name/],
    [{ commands: ["/load a.js", "/links"] }, /last command/], [{ commands: ["/links"], allow_actions: true }, /task only/],
    [{ task: "x", save_as: "../x.js" }, /plain file name/],
  ]) assert.throws(() => parseAgentTask(bad), why, JSON.stringify(bad));
  assert.throws(() => parseAgentTask({ task: "x", url: "file:///etc/passwd" }));
});

test("agent: actions and private networks are off unless asked for", () => {
  const model = { provider: "openai", model: "m", env: { OPENAI_API_KEY: "secret-value" } };
  const plain = args({ task: "read" }, model);
  assert.ok(!plain.includes("--allow-actions") && !plain.includes("--allow-private-networks"));
  assert.ok(!plain.join(" ").includes("secret-value"), "the key is not in the process arguments");
  const open = args({ task: "read", allow_actions: true, allow_private_networks: true, allow_origins: ["https://a.test/x"], tools: ["goto", "markdown"], max_steps: 3 }, model);
  for (const v of ["--allow-actions", "--allow-private-networks", "https://a.test", "goto,markdown", "3"]) assert.ok(open.includes(v), v);
  assert.ok(args({ commands: ["/links"] }).includes("--no-llm"));
});

test("agent: only the chosen provider's key is passed on", () => {
  withEnv({}, () => assert.throws(agentModel, /BLOOD_BROWSER_PROVIDER/));
  withEnv({ BLOOD_BROWSER_PROVIDER: "nope", BLOOD_BROWSER_MODEL: "m" }, () => assert.throws(agentModel, /Unknown/));
  withEnv({ BLOOD_BROWSER_PROVIDER: "anthropic", BLOOD_BROWSER_MODEL: "m", OPENAI_API_KEY: "o" }, () => assert.throws(agentModel, /ANTHROPIC_API_KEY/));
  withEnv({ BLOOD_BROWSER_PROVIDER: "anthropic", BLOOD_BROWSER_MODEL: "m", ANTHROPIC_API_KEY: "a", OPENAI_API_KEY: "o" }, () => assert.deepEqual(agentModel().env, { ANTHROPIC_API_KEY: "a" }));
});
