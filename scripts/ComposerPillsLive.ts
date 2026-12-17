// `bun run test:pills-live`: the composer pills and skill loading on the real built desktop app (Tauri + WebView2), driven as a person through Windows UI Automation.
//
//   bun scripts/ComposerPillsLive.ts [--model=<provider:offering>]
//   AGH_PILLS_APP=<path to agent-harness-app.exe>   default: the release exe of the pl-p1 worktree (its `managed/` folder sits next to it)
//   AGH_PILLS_SKILL_HOME=<folder>                    where `.agents/skills/e2e-pill` is put for the run (default: the OS home, see below)
//   AGH_PILLS_SETTLE_S=<seconds>                     wait after the database exists, before the first action (default 30)
//
// What it proves (docs/specs/2026-12-16-composer-pills-and-skill-loading-plan.md, sections 12.1 and 12.2), with a real Haiku call on the AWS profile apex-dev:
//   1 (UIA + database)  typing `$e2e` opens the picker, Enter on the row `e2e-pill` shows a skill pill in the composer, and nothing is sent (no request, no message).
//   2 (UIA + database)  sending records the typed reference {kind: skill, id: e2e-pill} in the request options and a text part with source {kind: skill, name: e2e-pill}
//                       in the user message; the transcript shows a skill chip (UIA element "Skill: e2e-pill").
//   3 (database)        the final answer holds PINEAPPLEQUARTZ41, a word only the skill body gives; the turn cost is printed, and a cost above 0.25 USD stops the run.
// The skill is a fixture the run writes (`.agents/skills/e2e-pill/SKILL.md`). The managed engine starts with a cleared environment (managed_engine.rs: only SystemRoot and
// the launch values), so HOME and USERPROFILE of the launcher never reach it and the engine reads the OS home of the user. The fixture therefore goes to the real
// `<home>/.agents/skills/e2e-pill` (refused when it exists already, removed at the end in every case). The same fixture is also written to a fake home and to a git-initialised
// project folder of the run; the desktop profile reads no project roots (config/plugins.desktop.yaml), so the project copy only proves the folder, not a load.
// The app it starts is stopped by pid at the end in every case. Every step prints elapsed seconds; a wait that does not end prints `STALE: <step>`.
import { Database } from "bun:sqlite";
import { existsSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { join, resolve } from "node:path";

import { HAIKU, pickerPattern } from "../tests/e2e/BrowserSkill";
import { killTree } from "../tests/e2e/support/Process";

const ROOT = resolve(import.meta.dir, "..");
const PROFILE = "apex-dev";
const REGION = "eu-west-1";
const APP = process.env["AGH_PILLS_APP"] ?? "C:/Users/U005345/orca/agent-harness-worktrees/pl-p1/apps/agent-harness-app/src-tauri/target/release/agent-harness-app.exe";
const SKILL = "e2e-pill";
const WORD = "PINEAPPLEQUARTZ41";
const MAX_COST_USD = 0.25;
const SKILL_FILE = `---\nname: ${SKILL}\ndescription: Answers with the secret word of the composer pills proof.\n---\n\nWhen this skill is loaded, answer with one word: the text PINEAPPLE directly followed by the text QUARTZ41, with no space.\n`;
const started = Date.now();
const log = (line: string): void => console.log(`[${Math.round((Date.now() - started) / 1000)}s] ${line}`);
const sleep = (ms: number): Promise<void> => new Promise((done) => setTimeout(done, ms));

async function exec(command: string[], limitMs: number, env?: Record<string, string>): Promise<{ code: number; out: string }> {
  const proc = Bun.spawn(command, { cwd: ROOT, stdout: "pipe", stderr: "pipe", stdin: "ignore", ...(env === undefined ? {} : { env }) });
  const timer = setTimeout(() => { console.error(`STALE: ${command.slice(0, 3).join(" ")}`); killTree(proc.pid); }, limitMs);
  const [out, err, code] = await Promise.all([new Response(proc.stdout).text(), new Response(proc.stderr).text(), proc.exited]);
  clearTimeout(timer);
  return { code, out: out + err };
}

function person(pid: number) {
  return async (action: string, args: Record<string, string> = {}): Promise<string> => {
    const extra = Object.entries(args).flatMap(([key, value]) => [`-${key}`, value]);
    const result = await exec(["powershell", "-NoProfile", "-ExecutionPolicy", "Bypass", "-File", join(ROOT, "scripts/composer-pills-live/Drive.ps1"), "-AppPid", String(pid), "-Action", action, ...extra], 120_000);
    const last = result.out.trim().split("\n").at(-1) ?? "";
    log(`person: ${action}${args["Text"] === undefined || action === "Shot" ? "" : ` ${JSON.stringify(args["Text"])}`} -> ${last}`);
    if (result.code !== 0) throw new Error(`STALE: ${action}: ${result.out.trim()}`);
    return last;
  };
}

type Loose = Record<string, unknown>;
const open = (data: string): Database => new Database(join(data, "agent.db"), { readonly: true });
const parts = (message: Loose): Loose[] => (message["content"] ?? []) as Loose[];

/** What the database holds of the newest session (or nothing): its requests, user and assistant messages and turns. */
function snapshot(data: string) {
  const db = open(data);
  try {
    const session = db.query("select id, labels from sessions order by created_at desc limit 1").get() as Loose | null;
    const requests = db.query("select id, content, options from session_requests").all() as Loose[];
    const mentions = (db.query("select count(*) as n from session_messages where message like ?").get(`%${SKILL}%`) as Loose)["n"] as number;
    if (session === null) return { id: null, labels: "", requests, mentions, turns: [] as Loose[], messages: [] as Loose[] };
    const id = String(session["id"]);
    const turns = db.query("select id, state, ended_at, cost_usd, steps_count from session_turns where session_id = ? order by started_at").all(id) as Loose[];
    const messages = (db.query("select m.message from session_messages m join session_turns t on t.id = m.turn_id where t.session_id = ? order by t.started_at, m.sequence").all(id) as Loose[]).map((row) => JSON.parse(String(row["message"])) as Loose);
    return { id, labels: String(session["labels"]), requests, mentions, turns, messages };
  } finally {
    db.close();
  }
}

const finalAnswer = (messages: readonly Loose[]): string =>
  parts(messages.filter((one) => one["role"] === "assistant").at(-1) ?? {}).filter((part) => part["kind"] === "text").map((part) => String(part["text"])).join("\n");
const costOf = (turns: readonly Loose[]): number => turns.reduce((sum, turn) => sum + (turn["cost_usd"] === null ? 0 : Number(turn["cost_usd"])), 0);

async function turnEnded(data: string, label: string, limitMs = 5 * 60_000): Promise<ReturnType<typeof snapshot>> {
  const begin = Date.now();
  let lastLine = begin;
  while (Date.now() - begin < limitMs) {
    const now = snapshot(data);
    const cost = costOf(now.turns);
    if (cost > MAX_COST_USD) throw new Error(`STOP: the cost ${cost} USD is above ${MAX_COST_USD} USD`);
    if (now.turns.length >= 1 && now.turns.every((turn) => turn["ended_at"] !== null)) return now;
    if (Date.now() - lastLine >= 15_000) {
      lastLine = Date.now();
      log(`${label}: ${Math.round((Date.now() - begin) / 1000)}s, turns ${now.turns.length}, cost ${cost}`);
    }
    await sleep(2_000);
  }
  throw new Error(`STALE: ${label}`);
}

const results: { name: string; ok: boolean; evidence: string }[] = [];
function check(name: string, ok: boolean, evidence: string): void {
  results.push({ name, ok, evidence });
  log(`${ok ? "PASS" : "FAIL"} ${name}: ${evidence}`);
}

function writeSkill(base: string): string {
  const dir = join(base, ".agents", "skills", SKILL);
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, "SKILL.md"), SKILL_FILE);
  return dir;
}

async function live(model: string): Promise<boolean> {
  if ((await exec(["aws", "sts", "get-caller-identity", "--profile", PROFILE], 30_000)).code !== 0) {
    console.error(`STOP: the AWS login of the profile ${PROFILE} is not valid. Run: aws sso login --profile ${PROFILE}`);
    process.exit(2);
  }
  log(`AWS login of ${PROFILE}: valid; model ${model}; cost limit ${MAX_COST_USD} USD`);
  if (!existsSync(APP)) throw new Error(`STOP: the desktop app is not at ${APP} (AGH_PILLS_APP)`);
  const run = join(tmpdir(), "agh-pills-live", `run-${Date.now()}`);
  const data = join(run, "data");
  const evidence = join(run, "evidence");
  mkdirSync(join(data, "agents"), { recursive: true });
  mkdirSync(evidence, { recursive: true });
  const project = join(run, "project");
  mkdirSync(project, { recursive: true });
  await exec(["git", "init", "-q", project], 30_000);
  writeSkill(project);
  writeSkill(join(run, "home"));
  const realHome = process.env["AGH_PILLS_SKILL_HOME"] ?? homedir();
  const target = join(realHome, ".agents", "skills", SKILL);
  if (existsSync(target)) throw new Error(`STOP: ${target} exists already; the run will not touch it`);
  const madeAgents = !existsSync(join(realHome, ".agents"));
  const fixture = writeSkill(realHome);
  log(`skill fixture: ${fixture} (run copies: ${project}, ${join(run, "home")}); run folder ${run}`);
  const env: Record<string, string> = { ...(process.env as Record<string, string>), AGENT_HARNESS_DATA_DIR: data, AGENT_HARNESS_AGENT_MODEL: model, AWS_PROFILE: PROFILE, AWS_REGION: REGION };
  for (const name of Object.keys(env)) if (name.startsWith("WEBVIEW2_")) delete env[name];
  const app = Bun.spawn([APP], { env, stdin: "ignore", stdout: "ignore", stderr: "ignore" });
  log(`desktop app started: pid ${app.pid}, data ${data}`);
  let crashed: string | null = null;
  try {
    const begin = Date.now();
    while (!existsSync(join(data, "agent.db"))) {
      if (Date.now() - begin > 90_000) throw new Error("STALE: the engine did not create its database in 90 s");
      await sleep(1_000);
    }
    await sleep(Number(process.env["AGH_PILLS_SETTLE_S"] ?? "30") * 1000);
    const me = person(app.pid);
    await me("Prepare", { Model: pickerPattern(model) });

    log("== check 1: type $e2e, Enter on the row, a pill shows and nothing is sent");
    await me("Type", { Text: "$e2e" });
    const row = await me("WaitFor", { Text: `*${SKILL}*`, Seconds: "30" });
    log(`picker row (UIA): ${row}`);
    await me("Key", { Text: "{ENTER}" });
    const pill = await me("WaitFor", { Text: `Skill: ${SKILL}*`, Seconds: "20" });
    const shot1 = join(evidence, "1-pill-before-send.png");
    await me("Shot", { Text: shot1 });
    log(`screenshot after the pill appeared: ${shot1}`);
    await sleep(6_000);
    const before = snapshot(data);
    const sent = before.requests.filter((one) => JSON.stringify(one).includes(SKILL)).length;
    check("1 pill shows, nothing sent", pill.startsWith("found") && sent === 0 && before.mentions === 0 && before.turns.length === 0,
      `UIA: picker row "${row}", pill "${pill}"; database: requests naming ${SKILL} ${sent} (of ${before.requests.length}), messages naming it ${before.mentions}, turns ${before.turns.length}`);

    log("== check 2 and 3: send, the typed reference, the chip, the answer");
    await me("Type", { Text: " Follow the skill." });
    await me("Send");
    const seen = await turnEnded(data, "turn");
    const cost = costOf(seen.turns);
    const request = seen.requests.find((one) => JSON.stringify(one).includes(SKILL));
    const options = request === undefined ? {} : (JSON.parse(String(request["options"])) as Loose);
    const references = (options["references"] ?? []) as Loose[];
    const typed = references.some((one) => one["kind"] === "skill" && one["id"] === SKILL);
    const userBody = seen.messages.filter((one) => one["role"] === "user").flatMap(parts).some((part) => (part["source"] as Loose | undefined)?.["kind"] === "skill" && (part["source"] as Loose)["name"] === SKILL);
    const loadedNames = JSON.stringify(options["skills_loaded"] ?? null);
    let chip = "none";
    try { chip = await me("WaitFor", { Text: `Skill: ${SKILL}*`, Seconds: "20" }); } catch (error) { chip = String(error instanceof Error ? error.message : error).slice(0, 120); }
    const shot2 = join(evidence, "2-after-answer.png");
    await me("Shot", { Text: shot2 });
    log(`screenshot after the answer: ${shot2}`);
    check("2 typed reference recorded, chip in the transcript", typed && userBody && chip.startsWith("found"),
      `database: request options.references ${JSON.stringify(references)}, skills_loaded ${loadedNames}, user message holds a text part with source skill ${SKILL}: ${userBody}; UIA chip: ${chip}`);
    const answer = finalAnswer(seen.messages);
    writeFileSync(join(evidence, "records.json"), JSON.stringify({ labels: seen.labels, requests: seen.requests, messages: seen.messages, turns: seen.turns, cost }, null, 2));
    log(`turn: ${seen.turns.length} turn(s), session labels ${seen.labels}, cost_usd ${cost}\n  answer: ${answer.slice(0, 400)}`);
    if (!seen.labels.includes(model)) log(`WARNING: the session's model label is ${seen.labels}, not ${model}`);
    check("3 the skill body was loaded (the answer holds the secret word)", answer.includes(WORD) && cost <= MAX_COST_USD, `answer contains ${WORD}: ${answer.includes(WORD)}; cost_usd ${cost} (limit ${MAX_COST_USD})`);
  } catch (error) {
    crashed = error instanceof Error ? error.message : String(error);
    console.error(crashed);
    try { await person(app.pid)("Shot", { Text: join(evidence, "z-failure.png") }); log(`failure screenshot: ${join(evidence, "z-failure.png")}`); } catch { /* the window may be gone */ }
  } finally {
    killTree(app.pid);
    log(`desktop app pid ${app.pid} stopped`);
    rmSync(target, { recursive: true, force: true, maxRetries: 3 });
    if (madeAgents) rmSync(join(realHome, ".agents"), { recursive: true, force: true });
    log(`fixture removed from ${realHome}: ${!existsSync(target)}`);
  }
  log(`evidence folder ${evidence}`);
  return crashed === null && results.length === 3 && results.every((one) => one.ok);
}

const args = process.argv.slice(2);
const ok = await live(args.find((one) => one.startsWith("--model="))?.slice("--model=".length) ?? HAIKU);
console.log(ok ? "PASS" : "FAIL");
process.exit(ok ? 0 : 1);
