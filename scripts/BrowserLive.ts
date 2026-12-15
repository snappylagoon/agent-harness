// `bun run test:browser-live`: the browser-requests skill with a real Haiku agent in the real desktop app (native Wry/WebView2 pane), from /chat and /projects.
//
//   bun scripts/BrowserLive.ts [--fake] [--model=<provider:offering>] [scenario-filter]
//   --model: default bedrock-eu:eu.anthropic.claude-haiku-5-5 (AWS profile apex-dev); ollama:qwen3.5:9b runs on the local Ollama server: no AWS, no cost.
//
// Live (default): checks the AWS login of the profile `apex-dev` first (never another profile; it never runs `aws sso login`: it stops and says so), starts the
// built managed desktop app (apps/agent-harness-app/src-tauri/target/debug, `bun run app:desktop:local:build`) on a disposable data folder, and acts as the
// person through Windows UI Automation (scripts/browser-live/Drive.ps1): new chat on Haiku, the Browser consent tab (exact public origins), the question.
// It asserts from places the agent does not write: the app's SQLite file (read only) with the tool-call records and the browser action records, the turns'
// cost and the final answer. The managed app keeps its engine address and token private, so there is no SDK or CDP route into it.
// Every step prints progress; a wait that does not end prints `STALE: <step>`; the app it started is stopped by pid at the end, in every case.
// --fake (CI, no AWS, no desktop, no cost): the table tests of the scenarios and the skill (tests/e2e/BrowserSkill.test.ts, tests/host/BrowserSkill.test.ts).
import { Database } from "bun:sqlite";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

import { HAIKU, MAX_COST_USD, pickerPattern, isLocal, SCENARIOS, browserCalls, names, problems, totalCost, visitedUrls } from "../tests/e2e/BrowserSkill";
import type { Scenario, ToolCall } from "../tests/e2e/BrowserSkill";
import { killTree } from "../tests/e2e/support/Process";

const ROOT = resolve(import.meta.dir, "..");
const PROFILE = "apex-dev";
const APP = join(ROOT, "apps/agent-harness-app/src-tauri/target/debug/agent-harness-app.exe");
const BROWSER_TOOLS = ["browser_open", "browser_navigate", "browser_snapshot", "browser_click", "browser_type", "browser_screenshot", "browser_capture_get", "browser_close"];
const started = Date.now();
const log = (line: string): void => console.log(`[${Math.round((Date.now() - started) / 1000)}s] ${line}`);
const sleep = (ms: number): Promise<void> => new Promise((done) => setTimeout(done, ms));

async function exec(command: string[], limitMs: number): Promise<{ code: number; out: string }> {
  const proc = Bun.spawn(command, { cwd: ROOT, stdout: "pipe", stderr: "pipe", stdin: "ignore" });
  const timer = setTimeout(() => { console.error(`STALE: ${command.slice(0, 3).join(" ")}`); killTree(proc.pid); }, limitMs);
  const [out, err, code] = await Promise.all([new Response(proc.stdout).text(), new Response(proc.stderr).text(), proc.exited]);
  clearTimeout(timer);
  return { code, out: out + err };
}

async function awsLoginValid(): Promise<boolean> {
  return (await exec(["aws", "sts", "get-caller-identity", "--profile", PROFILE], 30_000)).code === 0;
}

/** The shipped orchestrator (the agent every /chat and /projects session starts as) with the browser tools and the skill added: a person's own agents-folder copy. */
function orchestratorWithBrowser(): string {
  const text = readFileSync(join(ROOT, "config/agents/orchestrator.agent.yaml"), "utf8");
  if (!text.includes("enabled: [bash,") || !text.includes("access: read")) throw new Error("the shipped orchestrator tool list changed: update orchestratorWithBrowser");
  return `${text.replace("enabled: [bash,", `enabled: [bash, ${BROWSER_TOOLS.join(", ")},`).replace("access: read", "access: write").trimEnd()}\nskills: [browser-requests]\n`;
}

type Person = { drive(action: string, args?: Record<string, string>): Promise<void> };
function person(pid: number): Person {
  return {
    async drive(action, args = {}) {
      const extra = Object.entries(args).flatMap(([key, value]) => [`-${key}`, value]);
      const result = await exec(["powershell", "-NoProfile", "-ExecutionPolicy", "Bypass", "-File", join(ROOT, "scripts/browser-live/Drive.ps1"), "-AppPid", String(pid), "-Action", action, ...extra], 120_000);
      log(`person: ${action} -> ${result.out.trim().split("\n").at(-1)}`);
      if (result.code !== 0) throw new Error(`STALE: ${action}: ${result.out.trim()}`);
    },
  };
}

type Loose = Record<string, unknown>;
const open = (data: string): Database => new Database(join(data, "agent.db"), { readonly: true });

/** The newest session of the app, its ended turns, and the rows that prove what the agent did. */
function snapshot(data: string) {
  const db = open(data);
  try {
    const session = db.query("select id, labels from sessions order by created_at desc limit 1").get() as Loose | null;
    if (session === null) return null;
    const id = String(session["id"]);
    const turns = db.query("select id, state, ended_at, cost_usd, steps_count from session_turns where session_id = ? order by started_at").all(id) as Loose[];
    const calls = (db.query("select c.state, c.call from session_tool_calls c join session_turns t on t.id = c.turn_id where t.session_id = ? order by c.rowid").all(id) as Loose[]).map((row) => {
      const call = JSON.parse(String(row["call"])) as Loose;
      return { name: String(call["name"]), state: String(row["state"]), input: call["input"], output: call["result"] ?? call["output"] } as ToolCall;
    });
    const records = db.query("select * from browser_automation_records where session_id = ? order by rowid").all(id) as Loose[];
    const messages = (db.query("select m.message from session_messages m join session_turns t on t.id = m.turn_id where t.session_id = ? order by t.started_at, m.sequence").all(id) as Loose[]).map((row) => JSON.parse(String(row["message"])) as Loose);
    return { id, labels: String(session["labels"]), turns, calls, records, messages };
  } finally {
    db.close();
  }
}

const finalAnswer = (messages: readonly Loose[]): string => {
  const assistant = messages.filter((one) => one["role"] === "assistant").at(-1);
  return ((assistant?.["content"] ?? []) as Loose[]).filter((part) => part["kind"] === "text").map((part) => String(part["text"])).join("\n");
};

/** Wait until the session has `count` turns and the last one ended; prints a line every 15 s; STALE after `limitMs`. */
async function turnsEnded(data: string, count: number, label: string, limitMs = 5 * 60_000): Promise<NonNullable<ReturnType<typeof snapshot>>> {
  const begin = Date.now();
  let lastLine = begin;
  while (Date.now() - begin < limitMs) {
    const now = snapshot(data);
    if (now !== null && now.turns.length >= count && now.turns.slice(0, count).every((turn) => turn["ended_at"] !== null)) return now;
    if (Date.now() - lastLine >= 15_000) {
      lastLine = Date.now();
      log(`${label}: ${Math.round((Date.now() - begin) / 1000)}s, turns ${now?.turns.length ?? 0}, tool calls ${names(now?.calls ?? []).join(" > ") || "none yet"}`);
    }
    await sleep(2_000);
  }
  throw new Error(`STALE: ${label}`);
}

async function runScenario(pid: number, data: string, scenario: Scenario, evidence: string, model: string): Promise<{ ok: boolean; cost: number }> {
  log(`== ${scenario.name} (${scenario.where})`);
  const me = person(pid);
  await me.drive("NewChat", { Text: "Reply with the single word ready.", Model: pickerPattern(model) });
  let seen = await turnsEnded(data, 1, "first turn", turnLimit(model));
  await me.drive("Send", { Text: scenario.ask });
  seen = await turnsEnded(data, 2, "question", turnLimit(model));
  if (browserCalls(seen.calls).length === 0) {
    log("the agent made no browser call on its own: the person names the skill");
    await me.drive("Send", { Text: scenario.nudge });
    seen = await turnsEnded(data, 3, "after the skill was named", turnLimit(model));
  }
  const cost = isLocal(model) ? 0 : totalCost(seen.turns.map((turn) => (turn["cost_usd"] === null ? null : Number(turn["cost_usd"]))));
  const timing = seen.turns.map((turn) => `${turn["steps_count"]} steps`).join(", ");
  if (!seen.labels.includes(model)) log(`WARNING: the session's model label is ${seen.labels}, not ${model}`);
  const answer = finalAnswer(seen.messages);
  writeFileSync(join(evidence, `${scenario.name.replaceAll(" ", "-")}.json`), JSON.stringify({ scenario: scenario.name, labels: seen.labels, calls: seen.calls, records: seen.records, cost, answer }, null, 2));
  log(`turns: ${timing}; session labels ${seen.labels}\n  steps: ${names(seen.calls).join(" > ")}\n  urls: ${visitedUrls(seen.calls).join(" ")}\n  cost_usd: ${cost}\n  answer: ${answer.slice(0, 600)}`);
  const wrong = problems(scenario, seen.calls, answer, cost);
  log(wrong.length === 0 ? `PASS ${scenario.name}` : `FAIL ${scenario.name}: ${wrong.join("; ")}`);
  return { ok: wrong.length === 0, cost: cost ?? 0 };
}

/** Wait limit of one turn: a hosted model answers in seconds, a local one may need many minutes. */
const turnLimit = (model: string): number => (isLocal(model) ? 20 * 60_000 : 5 * 60_000);

async function live(filter: string, model: string): Promise<boolean> {
  if (isLocal(model)) {
    const tags = await fetch("http://localhost:11434/api/tags").then((r) => r.text(), () => "");
    if (!tags.includes(model.slice("ollama:".length))) { console.error(`STOP: the local Ollama server has no ${model}. Run: ollama pull ${model.slice("ollama:".length)}`); process.exit(2); }
    log(`local model ${model}: no AWS, no cost`);
  } else {
    if (!(await awsLoginValid())) {
      console.error(`STOP: the AWS login of the profile ${PROFILE} is not valid. Run: aws sso login --profile ${PROFILE}`);
      process.exit(2);
    }
    log(`AWS login of ${PROFILE}: valid; model ${model}; cost limit ${MAX_COST_USD} USD per scenario`);
  }
  if (!existsSync(APP)) throw new Error("the desktop app is not built: bun run app:desktop:local:build (AGENT_HARNESS_MODEL_LABS, AGENT_HARNESS_MODEL_PROVIDERS and AGENT_HARNESS_DEV_AWS_PROFILE=apex-dev set, see docs/BROWSER.md)");
  const run = join(tmpdir(), "agh-browser-live", `run-${Date.now()}`);
  const data = join(run, "data");
  const evidence = join(run, "evidence");
  mkdirSync(join(data, "agents"), { recursive: true });
  mkdirSync(evidence, { recursive: true });
  writeFileSync(join(data, "agents", "orchestrator.agent.yaml"), orchestratorWithBrowser());
  const env: Record<string, string> = { ...(process.env as Record<string, string>), AGENT_HARNESS_DATA_DIR: data };
  for (const name of Object.keys(env)) if (name.startsWith("WEBVIEW2_")) delete env[name];
  const app = Bun.spawn([APP], { env, stdin: "ignore", stdout: "ignore", stderr: "ignore" });
  log(`desktop app started: pid ${app.pid}, data ${data}`);
  let total = 0;
  let failed = 0;
  try {
    const begin = Date.now();
    while (!existsSync(join(data, "agent.db"))) {
      if (Date.now() - begin > 90_000) throw new Error("STALE: the engine did not create its database in 90 s");
      await sleep(1_000);
    }
    await sleep(Number(process.env["AGH_BROWSER_LIVE_SETTLE_S"] ?? "45") * 1000);
    for (const scenario of SCENARIOS.filter((one) => one.name.includes(filter) && one.where === "chat")) {
      const result = await runScenario(app.pid, data, scenario, evidence, model);
      total += result.cost;
      failed += result.ok ? 0 : 1;
    }
  } catch (error) {
    failed += 1;
    console.error(error instanceof Error ? error.message : String(error));
  } finally {
    killTree(app.pid);
    log(`desktop app pid ${app.pid} stopped`);
  }
  log(`total cost_usd ${total.toFixed(4)}; scenarios failed ${failed}; evidence ${evidence}`);
  return failed === 0;
}

const args = process.argv.slice(2);
const filter = args.find((one) => !one.startsWith("--")) ?? "";
const ok = args.includes("--fake")
  ? (await exec(["bun", "test", "tests/e2e/BrowserSkill.test.ts", "tests/host/BrowserSkill.test.ts"], 5 * 60_000)).code === 0
  : await live(filter, args.find((one) => one.startsWith("--model="))?.slice("--model=".length) ?? HAIKU);
console.log(ok ? "PASS" : "FAIL");
process.exit(ok ? 0 : 1);
