// Blood Browser agent tasks (https://bloodbrowser.context.dev/docs/agent-tasks).
// Each run uses its own clean browser in a container; it does not see the current session.
import { spawn } from "node:child_process";
import { access, mkdir } from "node:fs/promises";
import path from "node:path";
import { z } from "zod";
import { DAEMON_DOWN, bind, bloodImage, containerName, dockerError, dockerRunArgs, removeContainer } from "./blood.mjs";
import { defaultDownloadsDir } from "./downloads.mjs";
import { setting } from "./jev.mjs";

const MAX_OUTPUT = 20_000;
// provider -> [key variable, base URL variable]. Only the chosen provider's pair enters the container.
const PROVIDERS = {
  anthropic: ["ANTHROPIC_API_KEY", "ANTHROPIC_BASE_URL"], openai: ["OPENAI_API_KEY", "OPENAI_BASE_URL"],
  gemini: ["GEMINI_API_KEY", "GEMINI_BASE_URL"], openrouter: ["OPENROUTER_API_KEY", "OPENROUTER_BASE_URL"],
  compatible: ["OPENAI_API_KEY", "OPENAI_BASE_URL"], ollama: ["OLLAMA_API_KEY", "OLLAMA_HOST"],
  "llama.cpp": ["LLAMA_CPP_API_KEY", "LLAMA_CPP_BASE_URL"],
};
const KEYLESS = ["compatible", "ollama", "llama.cpp"];
export const AGENT_TOOLS = ["goto", "search", "markdown", "html", "screenshot", "links", "tree", "elements", "forms", "structured_data", "find", "click", "hover", "fill", "select", "check", "press", "scroll", "wait", "extract", "evaluate", "cookies", "tabs", "upload"];
const COMMANDS = new Set([...AGENT_TOOLS, "save", "load"]);
const commandName = c => /^\/([a-z_]+)(?=\s|$)/.exec(c)?.[1];
const SCRIPT = /^[\w-][\w.-]*\.js$/;

export const agentTaskShape = {
  task: z.string().trim().min(1).optional(),
  commands: z.array(z.string().trim().min(2)).min(1).max(50).optional(),
  url: z.url({ protocol: /^https?$/ }).optional(),
  allow_actions: z.boolean().optional(),
  allow_private_networks: z.boolean().optional(),
  allow_origins: z.array(z.url({ protocol: /^https?$/ })).max(20).optional(),
  tools: z.array(z.enum(AGENT_TOOLS)).min(1).optional(),
  max_steps: z.number().int().min(1).max(100).optional(),
  save_as: z.string().regex(SCRIPT, "save_as must be a plain file name ending in .js").optional(),
  timeout_ms: z.number().int().min(1000).max(1_800_000).optional(),
};
const schema = z.object(agentTaskShape).strict().superRefine((a, ctx) => {
  const bad = message => ctx.addIssue({ code: "custom", message });
  if (!a.task === !a.commands) bad("Provide either task or commands");
  // A task that starts like a command would run directly, without the allow_actions check.
  if (a.task && /^[/!]/.test(a.task)) bad("task is plain language; use commands for slash commands");
  if (a.commands) for (const k of ["allow_actions", "tools", "max_steps", "save_as"]) if (a[k] !== undefined) bad(`${k} applies to task only${k === "save_as" ? "; use the /save FILE.js command" : ""}`);
  for (const [i, c] of (a.commands ?? []).entries()) {
    const name = commandName(c);
    if (/[\r\n]/.test(c) || !COMMANDS.has(name)) bad(`Unsupported command: ${c.slice(0, 60)}`);
    if (["save", "load"].includes(name) && !SCRIPT.test(c.slice(6))) bad(`/${name} needs a plain file name ending in .js`);
    if (name === "load" && i < a.commands.length - 1) bad("/load must be the last command");
  }
});
export const parseAgentTask = input => {
  const r = schema.safeParse(input);
  if (!r.success) throw new Error(r.error.issues.map(i => i.message).join("; "));
  return r.data;
};

// Only the name localhost is mapped to this computer in the agent's container.
const viaLocalhost = s => s.replace(/(https?:\/\/)127\.0\.0\.1(?=[:/]|$)/g, "$1localhost");

export function agentModel() {
  const provider = setting("BLOOD_BROWSER_PROVIDER"), model = setting("BLOOD_BROWSER_MODEL");
  if (!provider || !model) throw new Error("A task needs a model: set BLOOD_BROWSER_PROVIDER and BLOOD_BROWSER_MODEL. Use commands to run without a model.");
  if (!Object.hasOwn(PROVIDERS, provider)) throw new Error(`Unknown BLOOD_BROWSER_PROVIDER: ${provider}. Use ${Object.keys(PROVIDERS).join(", ")}.`);
  const [key, base] = PROVIDERS[provider];
  const env = Object.fromEntries([key, base].map(k => [k, setting(k)]).filter(([, v]) => v).map(([k, v]) => [k, k === base ? viaLocalhost(v) : v]));
  if (!env[key] && !KEYLESS.includes(provider)) throw new Error(`BLOOD_BROWSER_PROVIDER=${provider} needs ${key}.`);
  return { provider, model, env };
}

export function agentArgs(a, { model, downloadsDir, name }) {
  return [...dockerRunArgs(name), ...bind(downloadsDir, "/downloads"),
    // localhost is this computer, for local sites and local model servers
    "--add-host", "localhost:host-gateway", ...Object.keys(model?.env ?? {}).flatMap(k => ["-e", k]),
    bloodImage(), "agent", "--trace", "--download-dir", "/downloads",
    ...(model ? ["--provider", model.provider, "--model", model.model, "--no-stream", "--task", a.task] : ["--no-llm"]),
    ...(a.url && model ? ["--url", viaLocalhost(a.url)] : []),
    ...(a.allow_actions ? ["--allow-actions"] : []),
    ...(a.allow_private_networks ? ["--allow-private-networks"] : []),
    ...(a.allow_origins ?? []).flatMap(o => ["--allow-origin", viaLocalhost(new URL(o).origin)]),
    ...(a.tools ? ["--tools", a.tools.join(",")] : []),
    ...(a.max_steps ? ["--max-steps", String(a.max_steps)] : []),
    ...(a.save_as ? ["--save", a.save_as] : [])];
}

// -> { status: "done" | "error" | "timeout", output, steps, ... }
export async function runAgentTask(input, { downloadsDir = process.env.JEV_BROWSER_DOWNLOADS_DIR || defaultDownloadsDir(), signal } = {}) {
  const a = parseAgentTask(input), model = a.task ? agentModel() : null;
  signal?.throwIfAborted();
  await mkdir(downloadsDir, { recursive: true });
  const scripts = [a.save_as, ...(a.commands ?? []).filter(c => commandName(c) === "save").map(c => c.slice(6))].filter(Boolean);
  for (const s of scripts) {
    if (await access(path.join(downloadsDir, s)).then(() => true, () => false)) throw new Error(`${s} already exists in ${downloadsDir}. Choose another name.`);
  }

  const name = containerName("agent"), t0 = Date.now(), steps = [];
  let out = "", err = "", partial = "", timedOut = false, failed = false, answered = false, spawnError, sent = 0;
  // Opening `url` is a command like the others, so a page that fails to load stops the run too.
  const commands = [...(a.url && !model ? [`/goto ${new URL(a.url).href}`] : []), ...(a.commands ?? [])]
    .map(c => commandName(c) === "goto" ? viaLocalhost(c) : c);
  const child = spawn("docker", agentArgs(a, { model, downloadsDir, name }), { windowsHide: true, env: { ...process.env, ...model?.env } });
  // Piped commands keep going after a failure, so send each one only when the previous one worked.
  const next = () => {
    if (failed || sent >= commands.length) return child.stdin.end();
    child.stdin.write(commands[sent++] + "\n");
    if (commandName(commands[sent - 1]) === "load") child.stdin.end();   // reports many steps; always last
  };
  const onLine = line => {
    let e; try { e = JSON.parse(line); } catch { if (line.trim()) err = (err + line + "\n").slice(-4000); return; }
    if (e.tool) steps.push({ tool: e.tool, ok: e.ok, ms: e.ms });
    if (e.event === "model") answered = true;
    if (e.event === "error" && e.message) err += e.message + "\n";
    if (e.event === "error" || (a.commands && e.ok === false)) failed = true;
    if (!a.commands) return;
    const current = commandName(commands[sent - 1] ?? "");
    if (failed || e.tool === current && current !== "load" || e.event === "verified" && current === "save") next();
  };
  child.stdin.on("error", () => {});
  child.stdout.setEncoding("utf8").on("data", d => { if (out.length <= MAX_OUTPUT) out += d; });
  child.stderr.setEncoding("utf8").on("data", d => {
    const lines = (partial + d).split("\n"); partial = lines.pop(); lines.forEach(onLine);
  });
  const stop = () => { child.stdin.end(); void removeContainer(name).then(() => child.kill()); };
  const timer = setTimeout(() => { timedOut = true; stop(); }, a.timeout_ms ?? 300_000);
  signal?.addEventListener("abort", stop, { once: true });
  child.on("spawn", next);
  const code = await new Promise(resolve => {
    child.on("error", e => { spawnError = e; resolve(null); });
    child.on("close", resolve);
  });
  clearTimeout(timer); signal?.removeEventListener("abort", stop);
  if (partial) onLine(partial);
  signal?.throwIfAborted();
  if (spawnError || code === 125 || !steps.length && DAEMON_DOWN.test(err)) throw dockerError(err, spawnError);

  // The trace hides the reason, so say what is most likely when the model never replied.
  if (model && code !== 0 && !answered) err += "No reply from the model. Check the page URL and BLOOD_BROWSER_PROVIDER, BLOOD_BROWSER_MODEL and the key.\n";
  const status = timedOut ? "timeout" : failed && a.commands || code !== 0 ? "error" : "done";
  return {
    status, ...(model ? { provider: model.provider, model: model.model } : {}),
    output: out.slice(0, MAX_OUTPUT).trim(), ...(out.length > MAX_OUTPUT ? { output_truncated: true } : {}),
    steps, ms: Date.now() - t0, downloads_dir: downloadsDir,
    ...(status === "done" && scripts.length ? { saved: scripts.map(s => path.join(downloadsDir, s)) } : {}),
    ...(status === "error" && a.commands && sent ? { failed_command: commands[sent - 1], not_run: commands.length - sent } : {}),
    ...(status !== "done" && err.trim() ? { error: err.trim().split("\n").at(-1).replace(/ \(see --help\)$/, "").slice(0, 500) } : {}),
  };
}
