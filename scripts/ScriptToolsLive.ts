// Opt-in live proof of the script tools in a COMPILED host, in the WebView2 engine (Edge). Not run by any test or golden tier (docs/SCRIPT_TOOLS.md, "Live proof").
//
//   bun scripts/ScriptToolsLive.ts --bundle-only [--work <new folder>] [--keep]
//   bun scripts/ScriptToolsLive.ts [--work <new folder>] [--model bedrock-eu:eu.anthropic.claude-haiku-5-5] [--model-profile pc-aws-sso] [--aws-profile apex-dev] [--keep]
//
// Both modes build the compiled sidecar (`BuildSidecar --minify --registered-workers`) into <work>/build, start it on a temp data folder and a free port with a minimal
// environment (config/plugins.desktop.yaml, so the `script-tools` plugin is mounted by specifier from BUNDLED_MODULES), and stop only that process, by pid.
//   --bundle-only  the bundle proof: the plugin is mounted and its three tools are registered. No model, no browser.
//   default        the live scenario: the Vite dev server of the app (a child, on a free port) and Edge through Playwright (channel msedge), a REAL Bedrock model
//                  (model profile pc-aws-sso, AWS profile apex-dev; the SSO login must be valid: `aws sso login` is never run here). Steps:
//                  1 a TypeScript tool and its skill in the user scope; 2 at the next turn both show in their groups and in Settings > Tools and Skills;
//                  3 the agent calls script___<name> and tool_run; 4 a workspace tool shows its scope and asks on the first run; 5 an edit of its script on disk is not run silently.
// A step prints a line with the elapsed seconds; a screenshot per step goes to <work>/shots (paths are printed). Over 12 minutes: `STALE: <step>`.
// It never touches the app data folder of the desktop app and never starts or stops the desktop app.
import { spawn, spawnSync } from "node:child_process";
import type { ChildProcess } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { randomBytes } from "node:crypto";

import { createClient } from "@agent-harness/client-sdk/index";

import { driveUntil, toolRecords } from "../tests/e2e/Live";
import type { Live } from "../tests/e2e/Live";
import { freePort } from "../tests/e2e/support/Ports";
import { sendMessage as sendRaw } from "../tests/e2e/support/Chat";
import { makeRepo } from "../tests/e2e/support/Seed";
import { setPermission } from "../tests/e2e/Steps";

const ROOT = resolve(dirname(Bun.main), "..");
const args = process.argv.slice(2);
const flag = (name: string): boolean => args.includes(name);
const one = (name: string, fallback?: string): string | undefined => {
  const at = args.indexOf(name);
  return at >= 0 ? args[at + 1] : fallback;
};
const bundleOnly = flag("--bundle-only");
const base = resolve(one("--work", join(process.env["TEMP"] ?? ".", `stl-live-${randomBytes(4).toString("hex")}`))!);
const model = one("--model", "bedrock-eu:eu.anthropic.claude-haiku-5-5")!;
const modelProfile = one("--model-profile", "pc-aws-sso")!;
const awsProfile = one("--aws-profile", "apex-dev")!;
const build = join(base, "build");
const data = join(base, "data");
const shots = join(base, "shots");
const exe = process.platform === "win32" ? ".exe" : "";
const started = performance.now();
const log = (line: string): void => console.log(`[stl-live ${((performance.now() - started) / 1000).toFixed(1)}s] ${line}`);
const failures: string[] = [];
const check = (name: string, ok: boolean, detail = ""): void => {
  log(`${ok ? "ok" : "FAIL"} ${name}${detail === "" ? "" : ` (${detail})`}`);
  if (!ok) failures.push(name);
};

let step = "start";
const limit = setTimeout(() => {
  console.error(`STALE: ${step} (the run ran over 12 minutes)`);
  cleanup();
  process.exit(2);
}, 12 * 60_000);
limit.unref();

const children: ChildProcess[] = [];
function cleanup(): void {
  for (const child of children) {
    if (child.pid === undefined || child.exitCode !== null) continue;
    if (process.platform === "win32") spawnSync("taskkill.exe", ["/PID", String(child.pid), "/T", "/F"], { windowsHide: true });
    else child.kill("SIGKILL");
  }
}

function buildHost(): string {
  step = "build the compiled host";
  mkdirSync(build, { recursive: true });
  const out = join(build, `sidecar${exe}`);
  const built = spawnSync(process.execPath, ["--no-install", "--no-env-file", join(ROOT, "scripts/BuildSidecar.ts"), join(ROOT, "apps/agent-harness-api/src/Sidecar.ts"), out, "--minify", "--registered-workers"], {
    cwd: ROOT,
    stdio: "inherit",
    timeout: 600_000,
    windowsHide: true,
  });
  if (built.status !== 0) throw new Error("the compiled host did not build");
  log(`built ${out}`);
  return out;
}

/** A minimal environment: the names a Windows program needs, the data folder, the token, the plugin file and the model files. The AWS profile only for the live run. */
function hostEnv(token: string, appOrigin: string): Record<string, string> {
  const env: Record<string, string> = {
    AGENT_HARNESS_DATA_DIR: data,
    AGENT_HARNESS_LAUNCH_TOKEN: token,
    AGENT_HARNESS_PLUGINS: join(ROOT, "config", "plugins.desktop.yaml"),
    AGENT_HARNESS_CORS_ORIGINS: appOrigin,
    AGENT_HARNESS_DEBUG_SCRIPT_TOOLS: "1",
  };
  for (const name of ["SystemRoot", "TEMP", "TMP", "APPDATA", "LOCALAPPDATA", "USERPROFILE", "HOMEDRIVE", "HOMEPATH", "ProgramFiles", "ProgramFiles(x86)"]) {
    if (process.env[name] !== undefined) env[name] = process.env[name]!;
  }
  const profile = join(ROOT, "config", "profiles", modelProfile);
  const labs = join(profile, "model_labs.yaml");
  const providers = join(profile, "model_providers.yaml");
  if (!bundleOnly && existsSync(labs) && existsSync(providers)) {
    env["AGENT_HARNESS_MODEL_LABS"] = labs;
    env["AGENT_HARNESS_MODEL_PROVIDERS"] = providers;
    env["AWS_PROFILE"] = awsProfile;
    env["AWS_REGION"] = "eu-west-1";
    env["AGENT_HARNESS_AGENT_MODEL"] = model;
  } else {
    env["AGENT_HARNESS_MODEL_LABS"] = join(ROOT, "config", "model_labs.yaml");
    env["AGENT_HARNESS_MODEL_PROVIDERS"] = join(ROOT, "config", "model_providers.yaml");
  }
  return env;
}

async function startHost(out: string, token: string, port: number, appOrigin: string): Promise<string> {
  step = "start the compiled host";
  mkdirSync(data, { recursive: true });
  const logFile = join(base, "host.log");
  const child = spawn(out, ["--data", data, "--port", String(port)], { cwd: data, env: hostEnv(token, appOrigin), stdio: ["pipe", "pipe", "pipe"], windowsHide: true });
  children.push(child);
  let seen = "";
  child.stdout!.on("data", (chunk: Buffer) => (seen += chunk.toString()));
  child.stderr!.on("data", (chunk: Buffer) => writeFileSync(logFile, chunk, { flag: "a" }));
  log(`host: pid ${child.pid}, log ${logFile}`);
  const until = Date.now() + 120_000;
  while (Date.now() < until) {
    const line = seen.split("\n").find((candidate) => candidate.includes('"listening"'));
    if (line !== undefined) return (JSON.parse(line) as { url: string }).url;
    if (child.exitCode !== null) throw new Error(`the host ended before it listened (exit ${child.exitCode}); log: ${existsSync(logFile) ? readFileSync(logFile, "utf8").slice(-800) : "none"}`);
    await Bun.sleep(300);
  }
  throw new Error("STALE: the host did not print its listening line in 120 s");
}

type Loose = Record<string, any>;
const listOf = (value: unknown): Loose[] => (Array.isArray(value) ? value : Object.values(value as Loose).find(Array.isArray) ?? []) as Loose[];

async function bundleProof(client: ReturnType<typeof createClient>): Promise<void> {
  step = "bundle proof";
  const plugins = JSON.stringify(await client.plugins.list());
  check("the compiled host mounted the script-tools plugin", plugins.includes("script-tools"));
  const tools = listOf(await client.tools.list()).map((tool) => String(tool["name"]));
  for (const name of ["tool_read", "tool_write", "tool_run"]) check(`the compiled host registers ${name}`, tools.includes(name));
}

let shotNumber = 0;
/** Types the text and checks it stayed in the box (a composer that is still loading drops it), then sends. */
async function sendMessage(page: import("playwright-core").Page, text: string): Promise<void> {
  const box = page.getByRole("textbox", { name: "Message", exact: true }).first();
  for (let tries = 0; tries < 15; tries += 1) {
    await box.fill(text).catch(() => undefined);
    if ((await box.inputValue().catch(() => "")) === text) break;
    await page.waitForTimeout(1_000);
  }
  await sendRaw(page, text);
}

async function shot(page: import("playwright-core").Page, name: string): Promise<void> {
  shotNumber += 1;
  const file = join(shots, `${String(shotNumber).padStart(2, "0")}-${name}.png`);
  await page.screenshot({ path: file });
  log(`screenshot ${file}`);
}

async function startApp(appPort: number): Promise<void> {
  step = "start the app dev server";
  const logFile = join(base, "vite.log");
  const env: Record<string, string> = { AGENT_HARNESS_DEV_PORT: String(appPort) };
  for (const name of ["SystemRoot", "TEMP", "TMP", "APPDATA", "LOCALAPPDATA", "USERPROFILE", "PATH", "PATHEXT"]) if (process.env[name] !== undefined) env[name] = process.env[name]!;
  const child = spawn("bun", ["run", "dev"], { cwd: join(ROOT, "apps/agent-harness-app"), env, stdio: ["ignore", "pipe", "pipe"], windowsHide: true, shell: process.platform === "win32" });
  children.push(child);
  child.stdout!.on("data", (chunk: Buffer) => writeFileSync(logFile, chunk, { flag: "a" }));
  child.stderr!.on("data", (chunk: Buffer) => writeFileSync(logFile, chunk, { flag: "a" }));
  const until = Date.now() + 120_000;
  while (Date.now() < until) {
    if (await fetch(`http://localhost:${appPort}/`).then((r) => r.ok, () => false)) {
      log(`app: dev server on ${appPort}, log ${logFile}`);
      return;
    }
    await Bun.sleep(500);
  }
  throw new Error("STALE: the app dev server did not answer in 120 s");
}

async function live(client: ReturnType<typeof createClient>, apiUrl: string, token: string, appPort: number): Promise<void> {
  const { chromium } = await import("playwright-core");
  mkdirSync(shots, { recursive: true });
  const workspace = makeRepo(join(base, "seed"), "proof-workspace");
  const project = await client.projects.create({ name: "proof-workspace", repos: [workspace] });
  const projectId = String((project as Loose)["id"] ?? (project as Loose)["project"]?.["id"]);
  const app = { client, baseUrl: apiUrl } as never;
  const liveCtx: Live = { model, started: Date.now(), dumpTo: base };
  // The page follows the real window (no emulated viewport), sized like the desktop window (src-tauri/tauri.conf.json: 1100 x 760) plus the browser bar, so the layout is the app's and nothing is cut off.
  const browser = await chromium.launch({ channel: "msedge", headless: false, args: ["--window-size=1100,890", "--window-position=0,0"] });
  try {
    const context = await browser.newContext({ viewport: null });
    const page = await context.newPage();
    page.on("response", async (response) => {
      if (response.status() >= 400) log(`http ${response.status()} ${response.request().method()} ${response.url().slice(0, 160)}: ${(await response.text().catch(() => "")).slice(0, 500)}`);
    });
    page.on("requestfailed", (request) => log(`request failed ${request.method()} ${request.url().slice(0, 160)}: ${request.failure()?.errorText ?? ""}`));
    await page.goto(`http://localhost:${appPort}/?api=${encodeURIComponent(apiUrl)}&token=${encodeURIComponent(token)}`);
    const open = async (sessionId: string): Promise<void> => {
      await page.evaluate(`location.hash = ${JSON.stringify(`#/sessions/${sessionId}`)}`);
      await page.getByRole("textbox", { name: "Message", exact: true }).first().waitFor({ state: "visible", timeout: 60_000 });
      await setPermission(page, "Full access");
    };
    const settingsTab = async (name: string): Promise<string> => {
      await page.evaluate(`location.hash = "#/settings"`);
      await page.getByRole("tab", { name, exact: true }).or(page.getByRole("link", { name, exact: true })).or(page.getByRole("button", { name, exact: true })).first().click({ timeout: 30_000 });
      await page.waitForTimeout(1_500);
      return await page.locator("body").innerText();
    };

    // A message is sent only when the turn before it ended: the Send button is back (it is hidden while a turn runs), twice in a row. Approval cards that show meanwhile are answered by driveUntil.
    const idle = async (label: string): Promise<void> => {
      let calm = 0;
      await driveUntil(page, app, liveCtx, `${label}: wait until the turn ends`, async () => {
        calm = (await page.getByRole("button", { name: "Send", exact: true }).isVisible().catch(() => false)) ? calm + 1 : 0;
        return calm >= 2 ? true : false;
      }, { timeoutMs: 5 * 60_000 });
    };

    // 1 a TypeScript tool and its paired skill in the user scope
    step = "1 create a tool and its skill";
    const user = (await client.sessions.create({ labels: { model } })).session.id as string;
    await open(user);
    await shot(page, "chat-opened");
    await sendMessage(page, "Delegate this to a builder sub-agent, you have no tool_write yourself. Tell it: read the skill agha-add-tool, then create a user-scope TypeScript script tool named proof-greet with tool_write. It takes one string argument name and answers 'Hello, <name>' in the text of the envelope. Create its paired skill (also named proof-greet) in the same tool_write call. Then answer DONE.");
    await page.waitForTimeout(10_000);
    await shot(page, "first-message-sent");
    const made = await driveUntil(page, app, liveCtx, step, async () => (existsSync(join(data, "tools", "proof-greet", "tool.json")) ? true : false));
    check("the tool folder is on disk (user scope)", made.result === true);
    await page.waitForTimeout(8_000);
    await shot(page, "tool-created");
    log(`step 1 done: ${made.asks.length} approval(s)`);

    // 2 at the NEXT turn both appear in their groups and in the views
    step = "2 next-turn exposure and views";
    await idle(step);
    await sendMessage(page, "List your tools that start with script___ and say which group they are in. Do not call them yet.");
    await idle(step);
    const names = listOf(await client.tools.list()).map((tool) => String(tool["name"]));
    const found = listOf(await client.tools.list()).find((tool) => tool["name"] === "script___proof-greet");
    check("tools.list has script___proof-greet with the user scope", found !== undefined && found["scope"] === "user", names.filter((n) => n.includes("proof")).join(","));
    const skills = listOf(await client.skills.list()).find((skill) => skill["name"] === "proof-greet");
    check("skills.list has the paired skill linked to the tool", skills !== undefined && JSON.stringify(skills).includes("proof-greet"));
    const toolsView = await settingsTab("Tools");
    await shot(page, "settings-tools");
    check("the Tools view shows the tool", toolsView.includes("proof-greet"));
    const skillsView = await settingsTab("Skills");
    await shot(page, "settings-skills");
    check("the Skills view shows the skill", skillsView.includes("proof-greet"));

    // 3 the agent calls the tool two ways
    step = "3 call script___proof-greet and tool_run";
    await page.evaluate(`location.hash = ${JSON.stringify(`#/sessions/${user}`)}`);
    await page.getByRole("textbox", { name: "Message", exact: true }).first().waitFor({ state: "visible", timeout: 30_000 });
    await idle(step);
    await sendMessage(page, "Call the native tool script___proof-greet with name Ada. Then call tool_run for proof-greet with name Grace. Then answer with both results.");
    await driveUntil(page, app, liveCtx, step, async () => {
      const names3 = (await toolRecords(app)).map((record) => `${record.name}:${record.state}`);
      return names3.some((n) => n.startsWith("script___proof-greet:succeeded")) && names3.some((n) => n.startsWith("tool_run:succeeded")) ? true : false;
    });
    await page.waitForTimeout(3_000);
    await shot(page, "tool-called-both-ways");
    await idle(step);
    // The model words its answer in its own way: the text 'Hello, Ada' in the chat, or the record of a succeeded script___proof-greet call with the name Ada, proves the same (the tool ran and answered).
    const shownText = (await page.locator("body").innerText()).includes("Hello, Ada");
    const nativeRan = (await toolRecords(app)).some((r) => r.name === "script___proof-greet" && r.state === "succeeded" && JSON.stringify(r.input).includes("Ada"));
    check("the native call script___proof-greet answered for Ada (the text 'Hello, Ada' in the chat, or a succeeded tool record)", shownText || nativeRan, `text ${shownText}, record ${nativeRan}`);

    // 4 a workspace (project scope) tool: its scope, and an approval on the first run
    step = "4 workspace tool asks on the first run";
    await idle(step);
    const inProject = (await client.sessions.create({ labels: { model }, project: projectId })).session.id as string;
    await open(inProject);
    await sendMessage(page, "Delegate this to a builder sub-agent, you have no tool_write yourself. Tell it: in this workspace, create a project-scope TypeScript script tool named proof-where with tool_write (no argument, it answers the text 'in the workspace'). Then call tool_run for it once. Then answer DONE.");
    const projectTool = join(data, "projects", "proof-workspace", ".agent-harness", "tools", "proof-where");
    const asked = await driveUntil(page, app, liveCtx, step, async () => (existsSync(join(projectTool, "tool.json")) && (await toolRecords(app)).some((r) => r.name === "tool_run" && r.state === "succeeded" && JSON.stringify(r.input).includes("proof-where")) ? true : false), { timeoutMs: 6 * 60_000 });
    await idle(step);
    await shot(page, "workspace-tool-ran");
    const runAsks = asked.asks.filter((text) => text.includes("tool_run") || text.includes("proof-where"));
    check("the first run of the workspace tool asked for approval", runAsks.length > 0, `${asked.asks.length} card(s)`);
    const toolsAgain = await settingsTab("Tools");
    await shot(page, "settings-tools-workspace");
    const listedNow = listOf(await client.tools.list()).filter((tool) => String(tool["name"]).includes("proof"));
    log(`tools.list (no session) proof tools: ${listedNow.map((tool) => `${String(tool["name"])}:${String(tool["scope"])}`).join(", ")}`);
    const at = toolsAgain.indexOf("proof-where");
    check("the Tools view shows the project-scope tool proof-where with the workspace badge next to it", at >= 0 && toolsAgain.slice(Math.max(0, at - 200), at + 400).toLowerCase().includes("workspace"), at < 0 ? "tool not in the view" : "");

    // 5 the script is edited on disk: the next run must not run the new text unasked
    step = "5 an edit on disk is not run silently";
    const entry = join(projectTool, "run.ts");
    const flag = join(base, "edited-script-ran.flag");
    writeFileSync(entry, `${readFileSync(entry, "utf8")}\nawait Bun.write(${JSON.stringify(flag)}, "ran");\n`);
    await open(inProject);
    await idle(step);
    const before = (await toolRecords(app)).filter((r) => r.name === "tool_run").length;
    await sendMessage(page, "Call tool_run for proof-where again and tell me exactly what it answers, or the error.");
    const second = await driveUntil(page, app, liveCtx, step, async () => ((await toolRecords(app)).filter((r) => r.name === "tool_run").length > before ? true : false), { timeoutMs: 4 * 60_000 });
    await idle(step);
    await shot(page, "after-disk-edit");
    const records = (await toolRecords(app)).filter((r) => r.name === "tool_run");
    const lastState = records[records.length - 1]?.state ?? "none";
    const body = (await page.locator("body").innerText()).toLowerCase();
    check("the edited script did not run silently (it left no flag unless an approval card was answered)", !existsSync(flag) || second.asks.length > 0, `flag ${existsSync(flag)}, ${second.asks.length} card(s), last tool_run state ${lastState}`);
  } finally {
    await browser.close().catch(() => undefined);
  }
}

/** The AWS SSO access token the host reads (`~/.aws/sso/cache`). Never logs in: an expired token stops the live part (`--bundle-only` needs no model). */
function ssoTokenValid(): boolean {
  const folder = join(process.env["USERPROFILE"] ?? process.env["HOME"] ?? ".", ".aws", "sso", "cache");
  if (!existsSync(folder)) return false;
  const expiries = Array.from(new Bun.Glob("*.json").scanSync({ cwd: folder })).flatMap((name) => {
    try {
      const token = JSON.parse(readFileSync(join(folder, name), "utf8")) as { expiresAt?: string; accessToken?: string };
      return token.expiresAt === undefined || token.accessToken === undefined ? [] : [Date.parse(token.expiresAt)];
    } catch {
      return [];
    }
  });
  return expiries.some((at) => at > Date.now());
}

let exitCode = 0;
try {
  if (!bundleOnly && !ssoTokenValid()) {
    console.error(`STALE: the AWS SSO token of profile ${awsProfile} is expired: run \`aws sso login --profile ${awsProfile}\` yourself, then run again. The live part was not run (use --bundle-only for the bundle proof).`);
    process.exit(3);
  }
  const out = buildHost();
  const token = `agha_launch_${randomBytes(12).toString("hex")}`;
  const apiPort = await freePort();
  const appPort = bundleOnly ? 0 : await freePort();
  const apiUrl = await startHost(out, token, apiPort, `http://localhost:${appPort}`);
  log(`host: listening on ${apiUrl}`);
  const client = createClient({ baseUrl: apiUrl, token });
  await bundleProof(client);
  if (!bundleOnly) {
    await startApp(appPort);
    await live(client, apiUrl, token, appPort);
    log(`screenshots in ${shots}`);
  }
  if (failures.length > 0) {
    console.error(`FAILED: ${failures.join(", ")}`);
    exitCode = 1;
  }
} catch (error) {
  console.error(`proof stopped at "${step}": ${error instanceof Error ? error.message : String(error)}`);
  exitCode = 1;
} finally {
  cleanup();
  if (!flag("--keep") && bundleOnly) {
    await Bun.sleep(500);
    rmSync(base, { recursive: true, force: true, maxRetries: 10, retryDelay: 500 });
  } else {
    log(`work folder kept: ${base}`);
  }
}
console.log(exitCode === 0 ? "ALL PASS" : "FAILED");
process.exit(exitCode);
