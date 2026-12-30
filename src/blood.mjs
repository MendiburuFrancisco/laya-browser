// Blood Browser (https://bloodbrowser.context.dev) as an alternative to Chromium.
//
// Its native Windows build has no CDP server, so it runs in Docker on every platform. Playwright
// connects over CDP. A host directory is mounted into the container, because the browser writes
// downloads to its own disk and Playwright reads them from ours.
import { spawn } from "node:child_process";
import { randomBytes } from "node:crypto";
import { chmod, mkdtemp, rm } from "node:fs/promises";
import { createServer } from "node:net";
import os from "node:os";
import path from "node:path";
import { chromium } from "playwright";

export const BLOOD_IMAGE = "ghcr.io/context-dot-dev/blood-browser:0.1.13";
const SHARED = "/shared";
// localhost inside the container means this computer. The rules need the address: Blood Browser 0.1.13
// fails the first request to 127.0.0.1 when it is mapped to a name. The container lives as long as
// our end of stdin, so it stops even if this process is killed.
const START = `while read -r ip name _; do case "$name $ip" in "host.docker.internal "*.*) host=$ip;; esac; done < /etc/hosts
docker-entrypoint.sh "$@" "--host-resolver-rules=MAP localhost $host, MAP 127.0.0.1 $host" & cat >/dev/null; kill $!`;
const START_TIMEOUT = 300_000;   // the first run downloads the image (about 60 MB)
const sleep = ms => new Promise(r => setTimeout(r, ms));

export const isBlood = use => /^blood(-browser)?$/i.test(use?.trim() ?? "");
export const bloodImage = () => process.env.JEV_BLOOD_IMAGE || BLOOD_IMAGE;

// Common `docker run` options: no capabilities, read-only system, and files owned by this user.
export function dockerRunArgs(name) {
  const user = process.platform === "linux" ? ["--user", `${process.getuid()}:${process.getgid()}`] : [];
  const pull = process.env.JEV_BROWSER_NO_INSTALL === "1" ? ["--pull", "never"] : [];
  return ["run", "--rm", "-i", "--init", "--name", name, ...pull, ...user,
    "--read-only", "--tmpfs", "/tmp", "-e", "HOME=/tmp", "--cap-drop", "ALL", "--security-opt", "no-new-privileges"];
}
export const bind = (host, target) => ["--mount", `type=bind,"source=${path.resolve(host).replaceAll('"', '""')}",target=${target}`];
export const containerName = kind => `laya-blood-${kind}-${randomBytes(6).toString("hex")}`;
export const removeContainer = name => new Promise(resolve => {
  const p = spawn("docker", ["rm", "-f", name], { stdio: "ignore", windowsHide: true });
  p.on("error", resolve); p.on("close", resolve);
});

export const DAEMON_DOWN = /docker daemon|docker API|dockerDesktop/i;
export function dockerError(stderr, error) {
  if (error?.code === "ENOENT") return new Error("Blood Browser needs Docker, and the docker command was not found. Install Docker, or use Chromium.");
  if (DAEMON_DOWN.test(stderr)) return new Error("Blood Browser needs Docker, and Docker is not running. Start Docker, or use Chromium.");
  return new Error(`Blood Browser did not start: ${stderr.trim().split("\n").slice(-3).join(" ").slice(0, 500) || error?.message || "the container exited"}`);
}

const freePort = () => new Promise((resolve, reject) => {
  const s = createServer().on("error", reject);
  s.listen(0, "127.0.0.1", () => { const { port } = s.address(); s.close(() => resolve(port)); });
});

// -> { browser, prepare(context, page), close() }
export async function startBlood({ slowMo = 0 } = {}) {
  // An endpoint the user runs (e.g. on Linux or in WSL). Downloads need it to share our file system.
  const external = process.env.JEV_BROWSER_CDP_URL?.trim();
  if (external) {
    const browser = await chromium.connectOverCDP(external, { slowMo });
    return { browser, prepare: async () => {}, close: () => browser.close().catch(() => {}) };
  }

  const shared = await mkdtemp(path.join(os.tmpdir(), "laya-blood-"));
  const name = containerName("browser"), token = randomBytes(24).toString("hex");
  let child, exited, browser, stderr = "", failure;
  const close = async () => {
    await browser?.close().catch(() => {});
    child?.stdin.end();
    if (exited && !await Promise.race([exited.then(() => true), sleep(5000)])) await removeContainer(name);
    await rm(shared, { recursive: true, force: true, maxRetries: 3 }).catch(() => {});
  };
  try {
    await chmod(shared, 0o700);
    const port = await freePort();
    child = spawn("docker", [...dockerRunArgs(name), ...bind(shared, SHARED),
      "--add-host", "host.docker.internal:host-gateway", "-p", `127.0.0.1:${port}:9222`,
      "-e", "BLOOD_BROWSER_TOKEN",            // value from our environment, so it is not in the process list
      "--entrypoint", "sh", bloodImage(),
      "-c", START, "sh",
      "--allow-private-networks",             // same reach as a local Chromium
      "--allow-local-files",                  // needed to write downloads; it only sees the container's files
    ], { stdio: ["pipe", "ignore", "pipe"], windowsHide: true, env: { ...process.env, BLOOD_BROWSER_TOKEN: token } });
    child.stdin.on("error", () => {});
    child.stderr.on("data", d => { stderr = (stderr + d).slice(-4000); });
    exited = new Promise(resolve => {
      child.on("error", e => { failure = dockerError(stderr, e); resolve(); });
      child.on("close", () => { failure ??= dockerError(stderr); resolve(); });
    });

    const endpoint = `http://127.0.0.1:${port}`, headers = { Authorization: `Bearer ${token}` };
    for (const deadline = Date.now() + START_TIMEOUT; ;) {
      if (failure) throw failure;
      if (await fetch(`${endpoint}/json/version`, { headers, signal: AbortSignal.timeout(2000) }).then(r => r.ok, () => false)) break;
      if (Date.now() > deadline) throw dockerError(stderr || "timed out");
      await sleep(150);
    }
    browser = await chromium.connectOverCDP(endpoint, { headers, artifactsDir: shared, slowMo });
  } catch (e) { await close(); throw e; }

  return {
    browser, close,
    // Playwright told the browser to download to our path. Point it at the same directory as mounted.
    async prepare(context, page) {
      const target = await context.newCDPSession(page), root = await browser.newBrowserCDPSession();
      try {
        const { targetInfo } = await target.send("Target.getTargetInfo");
        await root.send("Browser.setDownloadBehavior", { behavior: "allowAndName", browserContextId: targetInfo.browserContextId, downloadPath: SHARED, eventsEnabled: true });
      } finally { await Promise.all([target.detach(), root.detach()]).catch(() => {}); }
    },
  };
}
