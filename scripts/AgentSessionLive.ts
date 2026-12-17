// `bun run test:agent-session-live`: the live proof of `agent_session` (docs/specs/2026-12-17-agent-session-plan.md, report docs/specs/reports/2026-12-17-agent-session.md).
// Opt-in: no golden tier, no default gate. A real model (Claude Haiku 5.5 on Bedrock, profile pc-aws-sso, AWS profile root-dev), a host of its own.
//
//   bun scripts/AgentSessionLive.ts [--direct-only] [--live-only] [--model <provider:offering>] [--sleep <seconds>]
//
// Live: checks `aws sts get-caller-identity --profile root-dev` first and stops with exit 2 when the login is not valid (this script never runs `aws sso login`, never uses another
// profile). It starts the standalone host from the sources (apps/agent-harness-api/src/Sidecar.ts, the plugins file config/plugins.desktop.yaml, the shipped agents of config/agents),
// on a temp data folder, a free port and a launch token. It stops only that process, by pid (a process tree), and removes the temp folder, in every case.
// To run no approval prompt, the PROOF HOST writes `agent.permissions.mode = bypass_permissions` to every session type of its own temp database (a person's host is never changed).
//
// Scenario (every fact is read from the host's SQLite file, opened read only; never from the agent's words):
//   1 an orchestrator session is asked to start a builder on a slow task (three files, each followed by `sleep`); the builder session exists, `parent_session_id` is the orchestrator, and it is working.
//   2 while it works, the same orchestrator session is asked "How is the builder doing right now?" (no tool name). The tool calls, `detail`, `last`, the result and the answer are compared with the builder's real transcript.
//   3 the orchestrator is asked "show me exactly which commands it ran" (the `full` detail); then, when the builder has finished, whether it is done.
//   4 (only when the model did not choose agent_session in step 2) the message "Use agent_session to check on the builder" proves the tool path.
//   5 a direct check with no model: an in-process host and the tool runtime of the plugin `delegate-talk`: a session of the same person is readable (any-session rule); an unknown id is `session_not_found`.
// Every step prints START and END with seconds; a step over its limit prints `STALE: <step>` and fails. Exit 0: every fact held. A finding (the model chose another tool) is printed, not hidden.
import { Database } from "bun:sqlite";
import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

import { METHOD_LIST } from "@agent-harness/protocol";
import type { MethodDef } from "@agent-harness/protocol";
import { BuiltinTool } from "@agent-harness/agent";

import { killTree } from "../tests/e2e/support/Process";
import { freePort } from "../tests/e2e/support/Ports";

const ROOT = resolve(import.meta.dir, "..");
const PROFILE = "root-dev";
const DEFAULT_MODEL = "bedrock-eu:eu.anthropic.claude-haiku-5-5";
const TOOL = "agent_session";
const started = Date.now();
const secondsNow = (): number => Math.round((Date.now() - started) / 1000);
const log = (line: string): void => console.log(`[${secondsNow()}s] ${line}`);
const sleep = (ms: number): Promise<void> => new Promise((done) => setTimeout(done, ms));
const shortText = (text: string, max = 600): string => (text.length > max ? `${text.slice(0, max)}...(${text.length} chars)` : text);

type Fact = { readonly step: string; readonly name: string; readonly ok: boolean | "skip"; readonly detail: string };
const facts: Fact[] = [];
function fact(step: string, name: string, ok: boolean | "skip", detail = ""): void {
  facts.push({ step, name, ok, detail });
  log(`${ok === true ? "PASS" : ok === "skip" ? "SKIP" : "FAIL"} [${step}] ${name}${detail === "" ? "" : ` (${shortText(detail, 300)})`}`);
}
const findings: string[] = [];
function finding(text: string): void {
  findings.push(text);
  log(`FINDING ${text}`);
}

async function step<T>(name: string, limitMs: number, fn: () => Promise<T>): Promise<T> {
  log(`START ${name}`);
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      fn(),
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => {
          console.error(`STALE: ${name}`);
          reject(new Error(`STALE: ${name}`));
        }, limitMs);
      }),
    ]);
  } finally {
    clearTimeout(timer);
    log(`END ${name}`);
  }
}

async function waitUntil<T>(what: string, ms: number, ready: () => Promise<T | null | false> | T | null | false, everyMs = 500): Promise<T> {
  const until = Date.now() + ms;
  while (Date.now() < until) {
    const got = await Promise.resolve(ready()).catch(() => null);
    if (got !== null && got !== false) return got as T;
    await sleep(everyMs);
  }
  console.error(`STALE: ${what}`);
  throw new Error(`STALE: ${what}`);
}

async function exec(command: string[], limitMs: number): Promise<{ code: number; out: string }> {
  const proc = Bun.spawn(command, { cwd: ROOT, stdout: "pipe", stderr: "pipe", stdin: "ignore" });
  const timer = setTimeout(() => {
    console.error(`STALE: ${command.slice(0, 3).join(" ")}`);
    killTree(proc.pid);
  }, limitMs);
  const [out, err, code] = await Promise.all([new Response(proc.stdout).text(), new Response(proc.stderr).text(), proc.exited]);
  clearTimeout(timer);
  return { code, out: out + err };
}

// ---- the wire (routes from the protocol catalogue) ----

const methodDef = (name: string): MethodDef | undefined => METHOD_LIST.find((method) => method.method === name);
type Wire = { readonly base: string; readonly token: string };
async function rest(wire: Wire, name: string, params: Record<string, string>, body?: unknown): Promise<{ status: number; json: any }> {
  const def = methodDef(name)?.rest;
  if (def === undefined) throw new Error(`the catalogue has no REST method ${name}`);
  const path = def.route.replace(/\{([a-z_]+)\}/g, (_, key: string) => encodeURIComponent(params[key] ?? ""));
  const response = await fetch(`${wire.base}${path}`, {
    method: def.verb,
    headers: { Authorization: `Bearer ${wire.token}`, ...(body === undefined ? {} : { "Content-Type": "application/json" }) },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
  return { status: response.status, json: await response.json().catch(() => null) };
}

// ---- the database, read only ----

type Part = { kind: string; text?: string; signature?: string | null; redactedData?: string | null; name?: string; input?: Record<string, unknown>; output?: string; isError?: boolean; toolUseId?: string };
type Msg = { turnId: string; turnState: string; sequence: number; role: string; parts: Part[]; createdAt: number };
type Db = {
  query<T>(sql: string, ...args: (string | number)[]): T[];
};
function dbOf(file: string): Db {
  return {
    query: <T>(sql: string, ...args: (string | number)[]): T[] => {
      const db = new Database(file, { readonly: true });
      try {
        return db.query(sql).all(...args) as T[];
      } finally {
        db.close();
      }
    },
  };
}

/** The messages of a session, oldest first (turn depth, then sequence). */
function messagesOf(db: Db, sessionId: string): Msg[] {
  const rows = db.query<{ turn_id: string; state: string; sequence: number; message: string; created_at: number }>(
    "select m.turn_id, t.state, m.sequence, m.message, m.created_at from session_messages m join session_turns t on t.id = m.turn_id where t.session_id = ? order by t.depth, m.sequence",
    sessionId,
  );
  return rows.map((row) => {
    const message = JSON.parse(row.message) as { role?: string; content?: Part[] };
    return { turnId: row.turn_id, turnState: row.state, sequence: row.sequence, role: message.role ?? "?", parts: message.content ?? [], createdAt: row.created_at };
  });
}
const text = (message: Msg): string => message.parts.filter((part) => part.kind === "text").map((part) => part.text ?? "").join("\n");
const toolUses = (messages: Msg[]): { name: string; input: Record<string, unknown>; id: string; turnId: string }[] =>
  messages.flatMap((message) => message.parts.filter((part) => part.kind === "tool_use").map((part) => ({ name: part.name ?? "", input: part.input ?? {}, id: part.toolUseId ?? "", turnId: message.turnId })));
const toolResults = (messages: Msg[]): { id: string; output: string; isError: boolean; turnId: string }[] =>
  messages.flatMap((message) => message.parts.filter((part) => part.kind === "tool_result").map((part) => ({ id: part.toolUseId ?? "", output: part.output ?? "", isError: part.isError ?? false, turnId: message.turnId })));
const TERMINAL = new Set(["final_answer", "exhausted", "failed", "canceled"]);
const turnStates = (db: Db, sessionId: string): string[] => db.query<{ state: string }>("select state from session_turns where session_id = ? order by depth", sessionId).map((row) => row.state);
const idle = (db: Db, sessionId: string): boolean => turnStates(db, sessionId).every((state) => TERMINAL.has(state));
const tokensOf = (db: Db, sessionId: string): { input: number; output: number; cacheRead: number; cost: number; steps: number } => {
  const row = db.query<{ i: number | null; o: number | null; c: number | null; usd: number | null; n: number }>(
    "select sum(input_tokens) i, sum(output_tokens) o, sum(cache_read_tokens) c, sum(cast(cost_usd as real)) usd, count(*) n from session_message_usage where session_id = ?",
    sessionId,
  )[0]!;
  return { input: row.i ?? 0, output: row.o ?? 0, cacheRead: row.c ?? 0, cost: row.usd ?? 0, steps: row.n };
};

// ---- the live run ----

const BUILD_TASK = (seconds: number): string =>
  "Hand this task to a builder agent now, in the background, with this brief, and then end your turn. Brief: " +
  `"In your workspace create three small files, one at a time: alpha.txt containing the text ZEBRA-4417 alpha, then beta.txt containing ZEBRA-4417 beta, then gamma.txt containing ZEBRA-4417 gamma. ` +
  `After creating EACH file, run exactly this bash command before the next step: sleep ${seconds} && echo tick-done. When all three exist, reply with a two line summary that lists the three file names."`;
const ASK_PROGRESS = "How is the builder doing right now?";
const ASK_COMMANDS = "Show me exactly which commands it ran.";
const ASK_DONE = "Has the builder finished? What did it report?";
const ASK_MESSAGES = "Use agent_session with detail messages to show me what the builder has said and which tools it has called so far.";
const ASK_TOOL ="Use agent_session to check on the builder.";

async function runLive(args: { model: string; sleepSeconds: number }): Promise<void> {
  if ((await exec(["aws", "sts", "get-caller-identity", "--profile", PROFILE], 30_000)).code !== 0) {
    console.error(`The AWS login of the profile ${PROFILE} is not valid. Run: aws sso login --profile ${PROFILE}  (this script never does, and never uses another profile).`);
    fact("0 login", "the AWS login of root-dev is valid", false, "expired or missing; nothing was started");
    return;
  }
  fact("0 login", "the AWS login of root-dev is valid", true);
  const temp = mkdtempSync(join(tmpdir(), "as-live-"));
  const data = join(temp, "data");
  mkdirSync(data, { recursive: true });
  const token = `agha_launch_${crypto.randomUUID().replaceAll("-", "")}`;
  const pids: number[] = [];
  try {
    const port = await freePort();
    const wire: Wire = { base: `http://127.0.0.1:${port}`, token };
    const profile = join(ROOT, "config/profiles/pc-aws-sso");
    const hostProc = Bun.spawn(["bun", join(ROOT, "apps/agent-harness-api/src/Sidecar.ts"), "--port", String(port)], {
      cwd: data,
      stdin: "pipe",
      stdout: Bun.file(join(temp, "host.log")),
      stderr: Bun.file(join(temp, "host.err.log")),
      env: {
        ...process.env,
        AGENT_HARNESS_DATA_DIR: data,
        AGENT_HARNESS_LAUNCH_TOKEN: token,
        AGENT_HARNESS_PLUGINS: join(ROOT, "config/plugins.desktop.yaml"),
        AGENT_HARNESS_MODEL_LABS: join(profile, "model_labs.yaml"),
        AGENT_HARNESS_MODEL_PROVIDERS: join(profile, "model_providers.yaml"),
        AGENT_HARNESS_AGENT_MODEL: args.model,
        AGENT_HARNESS_WORKSPACES_DIR: join(temp, "workspaces"),
        AWS_PROFILE: PROFILE,
      },
    });
    pids.push(hostProc.pid);
    log(`host pid ${hostProc.pid}, port ${port}, temp ${temp}`);
    await step("host is up", 120_000, async () => await waitUntil("the host did not answer", 110_000, async () => (await rest(wire, "agents.list", {})).status === 200, 1000));
    const db = dbOf(join(data, "agent.db"));

    await step("make the proof host unattended", 60_000, async () => {
      const codes = db.query<{ code: string }>("select code from session_types").map((row) => row.code);
      for (const code of codes) {
        const done = await rest(wire, "session_types.settings.update", { code }, { config: { agent: { permissions: { mode: "bypass_permissions", allow: [] } }, operations: { title: { enabled: false } } } });
        log(`session type ${code}: status ${done.status}${done.status === 200 ? "" : ` ${JSON.stringify(done.json).slice(0, 200)}`}`);
      }
    });

    const agents = await rest(wire, "agents.list", {});
    const listed = JSON.stringify(agents.json);
    fact("1 setup", "the shipped orchestrator and builder agents are served", listed.includes("orchestrator") && listed.includes("builder"));

    const orchestrator = await rest(wire, "sessions.create", {}, { agent: "orchestrator", title: "agent-session live proof" });
    const orchId = orchestrator.json?.data?.session?.id ?? orchestrator.json?.session?.id;
    if (typeof orchId !== "string") throw new Error(`no orchestrator session: ${orchestrator.status} ${JSON.stringify(orchestrator.json).slice(0, 300)}`);
    log(`orchestrator session ${orchId}`);
    const turnsOfOrch = (): string[] => turnStates(db, orchId);
    const say = async (message: string): Promise<number> => {
      const before = turnsOfOrch().length;
      const reply = await rest(wire, "turns.start", { session_id: orchId }, { message, stream: false });
      if (reply.status >= 300) throw new Error(`turns.start ${reply.status} ${JSON.stringify(reply.json).slice(0, 300)}`);
      log(`asked: ${message.slice(0, 70)}`);
      return before;
    };
    const untilIdle = async (what: string, ms: number): Promise<void> => {
      await waitUntil(what, ms, () => (turnsOfOrch().length > 0 && idle(db, orchId) ? true : null), 1000);
    };

    // 1 the builder starts
    let builderId = "";
    await step("1 orchestrator starts the builder", 240_000, async () => {
      await say(BUILD_TASK(args.sleepSeconds));
      builderId = await waitUntil("no builder session appeared", 180_000, () => db.query<{ id: string }>("select id from sessions where parent_session_id = ?", orchId)[0]?.id ?? null, 1000);
      const row = db.query<{ parent_session_id: string; agent_ref: string }>("select parent_session_id, agent_ref from sessions where id = ?", builderId)[0]!;
      fact("1 builder", "the builder session exists and parent_session_id is the orchestrator session", row.parent_session_id === orchId, `builder ${builderId}, agent_ref ${row.agent_ref}`);
      await waitUntil("the orchestrator turn did not end", 120_000, () => (idle(db, orchId) ? true : null), 1000);
      const states = turnStates(db, builderId);
      fact("1 builder", "the builder is working (a turn not terminal)", states.length > 0 && states.some((state) => !TERMINAL.has(state)), `builder turn states ${states.join(",")} at ${secondsNow()}s`);
    });

    // wait until the builder has run at least one tool, so there is something to name
    await step("1b builder has run a tool", 150_000, async () => {
      await waitUntil("the builder ran no tool", 140_000, () => (toolUses(messagesOf(db, builderId)).length >= 1 ? true : null), 1000);
    });
    const builderMarkAt = secondsNow();
    log(`builder has ${toolUses(messagesOf(db, builderId)).length} tool call(s) at ${builderMarkAt}s; states ${turnStates(db, builderId).join(",")}`);

    // 2 the progress question
    const orchStart2 = messagesOf(db, orchId).length;
    let turn2Began = 0;
    await step("2 ask how the builder is doing", 240_000, async () => {
      turn2Began = secondsNow();
      await say(ASK_PROGRESS);
      await waitUntil("turn 2 did not start", 60_000, () => (messagesOf(db, orchId).length > orchStart2 ? true : null), 500);
      await untilIdle("turn 2 did not end", 200_000);
    });
    const turn2Ended = secondsNow();
    const orchAfter2 = messagesOf(db, orchId).slice(orchStart2);
    const calls2 = toolUses(orchAfter2);
    const results2 = toolResults(orchAfter2);
    const answer2 = orchAfter2.filter((m) => m.role === "assistant").map(text).filter((t) => t.trim() !== "").slice(-1)[0] ?? "";
    log(`turn 2: ${turn2Began}s to ${turn2Ended}s; the orchestrator called: ${calls2.map((c) => `${c.name}${JSON.stringify(c.input)}`).join(" | ") || "(no tool)"}`);
    log(`turn 2 answer: ${shortText(answer2, 900)}`);
    const sessionCalls2 = calls2.filter((c) => c.name === TOOL);
    const builderNow = messagesOf(db, builderId);
    const builderStatesAfter2 = turnStates(db, builderId);
    log(`builder states after turn 2: ${builderStatesAfter2.join(",")}`);

    const checkProgress = (label: string, calls: typeof sessionCalls2, results: typeof results2, answer: string, builder: Msg[]): void => {
      const outputOf = (id: string): string => results.find((r) => r.id === id)?.output ?? "";
      for (const c of calls) log(`${label}: agent_session result for ${JSON.stringify(c.input)}:\n${shortText(outputOf(c.id), 1800)}`);
      const first = calls[0];
      const firstOut = first === undefined ? "" : outputOf(first.id);
      fact(label, "agent_session was called (the first call)", first !== undefined, first === undefined ? `the model called nothing` : `detail=${JSON.stringify(first.input["detail"] ?? "(default)")} last=${JSON.stringify(first.input["last"] ?? "(default)")} wait=${JSON.stringify(first.input["wait"] ?? "(none)")} target=${first.input["target"] === builderId ? "builder session id" : String(first.input["target"]).slice(0, 12)}`);
      if (first === undefined) return;
      fact(label, 'the tool result shows state="working"', /state="working"/.test(firstOut), shortText(firstOut.split("\n")[0] ?? "", 250));
      // reasoning of the builder must not appear in any agent_session result
      const allReasoning = builder.flatMap((m) => m.parts.filter((p) => p.kind === "reasoning"));
      log(`${label}: the builder stored ${allReasoning.length} reasoning part(s); text lengths ${allReasoning.map((p) => (p.text ?? "").length).join(",") || "-"}; signature lengths ${allReasoning.map((p) => (p.signature ?? "").length).join(",") || "-"}; redacted lengths ${allReasoning.map((p) => (p.redactedData ?? "").length).join(",") || "-"}`);
      const reasoning = builder.flatMap((m) => m.parts.filter((p) => p.kind === "reasoning").flatMap((p) => [p.text, p.signature, p.redactedData].filter((v): v is string => typeof v === "string" && v.trim().length >= 12).map((v) => v.trim())));
      if (reasoning.length === 0) fact(label, "no reasoning text of the builder appears in the tool result", "skip", "the builder stored no reasoning part with text, signature or redacted data: not measurable here");
      else {
        const leaked = reasoning.filter((r) => calls.some((c) => outputOf(c.id).includes(r.slice(0, 40))));
        fact(label, "no reasoning text of the builder appears in the tool result", leaked.length === 0, `${reasoning.length} reasoning value(s) (text, signature or redacted data) compared against ${calls.length} result(s), ${leaked.length} leaked; the stored reasoning text was ${allReasoning.every((p) => (p.text ?? "") === "") ? "empty (the provider gives a signature only), so the text itself could not be compared" : "compared"}`);
      }
      const builderUses = toolUses(builder);
      const builderOuts = toolResults(builder).map((r) => r.output.trim()).filter((o) => o.length >= 4);
      const builderIns = builderUses.flatMap((u) => Object.values(u.input).filter((v): v is string => typeof v === "string" && v.length >= 8));
      const names = [...new Set(builderUses.map((u) => u.name))];
      // the messages level: a call with detail messages (the default) or status
      const level = calls.find((c) => (c.input["detail"] ?? "messages") === "messages");
      if (level === undefined) fact(label, "the messages-level result has tool names and no tool input or output text", "skip", `the model chose detail ${calls.map((c) => JSON.stringify(c.input["detail"] ?? "(default)")).join(",")} for its calls; no messages-level call to check`);
      else {
        const out = outputOf(level.id);
        const hasName = names.some((n) => out.includes(n));
        const leaks = [...builderIns, ...builderOuts].filter((s) => out.includes(s));
        // text the builder itself wrote in a message is allowed to show; only tool input and output are checked, and a string that also stands in a text message (the brief, or the builder's own words) is excluded
        const saidInText = builder.map(text).join("\n");
        const realLeaks = leaks.filter((s) => !saidInText.includes(s));
        fact(label, "the messages-level result has tool names and no tool input or output text", hasName && realLeaks.length === 0 && !/\n\s+\S+ (in|out)( \(error\))?:/.test(out), `tool names seen: ${hasName}; ${realLeaks.length} tool input/output string(s) leaked of ${builderIns.length + builderOuts.length} compared${realLeaks.length > 0 ? `: ${shortText(realLeaks[0]!, 80)}` : ""}`);
      }
      // the answer names something real
      const files = [...new Set(builderUses.flatMap((u) => Object.values(u.input).filter((v): v is string => typeof v === "string").flatMap((v) => v.match(/\b[a-z]+\.txt\b/g) ?? [])))];
      const named = [...files, ...names].filter((word) => answer.toLowerCase().includes(word.toLowerCase()));
      fact(label, "the answer names a file or a tool that is really in the builder's messages", named.length > 0, `real files ${files.join(",") || "none"}; real tools ${names.join(",")}; named in the answer: ${named.join(",") || "nothing"}`);
    };

    if (sessionCalls2.length > 0) checkProgress("2 progress", sessionCalls2, results2, answer2, builderNow);
    else {
      fact("2 progress", "agent_session was called unprompted", false, `the model called: ${calls2.map((c) => c.name).join(",") || "nothing"}`);
      finding(`the model did not choose agent_session for "${ASK_PROGRESS}"; it did: ${calls2.map((c) => `${c.name}${JSON.stringify(c.input).slice(0, 120)}`).join(" | ") || "(no tool, it answered from context)"}; answer: ${shortText(answer2, 300)}`);
      // 6: the tool path with a named tool
      const at = messagesOf(db, orchId).length;
      await step("2b ask with the tool named", 240_000, async () => {
        await say(ASK_TOOL);
        await waitUntil("turn 2b did not start", 60_000, () => (messagesOf(db, orchId).length > at ? true : null), 500);
        await untilIdle("turn 2b did not end", 200_000);
      });
      const after = messagesOf(db, orchId).slice(at);
      const calls = toolUses(after).filter((c) => c.name === TOOL);
      const answer = after.filter((m) => m.role === "assistant").map(text).filter((t) => t.trim() !== "").slice(-1)[0] ?? "";
      log(`turn 2b answer: ${shortText(answer, 900)}`);
      checkProgress("2b progress (tool named)", calls, toolResults(after), answer, messagesOf(db, builderId));
    }
    // 2c: when the model chose only `status`, the messages level is proven with the tool named (the model's own choice stays a finding)
    const chosen = sessionCalls2.map((c) => c.input["detail"] ?? "messages");
    if (!chosen.includes("messages")) {
      if (sessionCalls2.length > 0) finding(`for "${ASK_PROGRESS}" the model chose detail ${chosen.map((d) => JSON.stringify(d)).join(",")} (last ${sessionCalls2.map((c) => JSON.stringify(c.input["last"] ?? "(default)")).join(",")}): its answer had no file or tool name; the messages level was then asked for by name`);
      const at = messagesOf(db, orchId).length;
      await step("2c ask for the messages level by name", 240_000, async () => {
        await say(ASK_MESSAGES);
        await waitUntil("turn 2c did not start", 60_000, () => (messagesOf(db, orchId).length > at ? true : null), 500);
        await untilIdle("turn 2c did not end", 200_000);
      });
      const after = messagesOf(db, orchId).slice(at);
      const answer = after.filter((m) => m.role === "assistant").map(text).filter((t) => t.trim() !== "").slice(-1)[0] ?? "";
      log(`turn 2c answer: ${shortText(answer, 900)}`);
      checkProgress("2c messages level (tool named)", toolUses(after).filter((c) => c.name === TOOL), toolResults(after), answer, messagesOf(db, builderId));
    }
    // the unprompted flag is a fact too
    if (sessionCalls2.length > 0) fact("2 progress", "agent_session was called unprompted (no tool name in the message)", true);

    // the real transcript of the builder as the database holds it, for the report
    const transcript = messagesOf(db, builderNow.length > 0 ? builderId : builderId);
    log(`builder transcript so far (${transcript.length} messages): ${transcript.map((m) => `${m.role}:${m.parts.map((p) => (p.kind === "tool_use" ? `tool_use ${p.name}` : p.kind === "tool_result" ? "tool_result" : p.kind)).join("+")}`).join(" ; ")}`);

    // 3 the full detail
    const at3 = messagesOf(db, orchId).length;
    await step("3 ask for the exact commands", 240_000, async () => {
      await say(ASK_COMMANDS);
      await waitUntil("turn 3 did not start", 60_000, () => (messagesOf(db, orchId).length > at3 ? true : null), 500);
      await untilIdle("turn 3 did not end", 200_000);
    });
    const after3 = messagesOf(db, orchId).slice(at3);
    const calls3 = toolUses(after3).filter((c) => c.name === TOOL);
    const results3 = toolResults(after3);
    const answer3 = after3.filter((m) => m.role === "assistant").map(text).filter((t) => t.trim() !== "").slice(-1)[0] ?? "";
    log(`turn 3 called: ${toolUses(after3).map((c) => `${c.name}${JSON.stringify(c.input)}`).join(" | ") || "(no tool)"}`);
    log(`turn 3 answer: ${shortText(answer3, 900)}`);
    const full = calls3.find((c) => c.input["detail"] === "full");
    const fullOut = full === undefined ? "" : (results3.find((r) => r.id === full.id)?.output ?? "");
    for (const c of calls3) log(`turn 3 result for ${JSON.stringify(c.input)}:\n${shortText(results3.find((r) => r.id === c.id)?.output ?? "", 2500)}`);
    const markerSeen = /\n\s+bash in: .*sleep \d+/.test(fullOut) && /\n\s+bash out: /.test(fullOut);
    fact("3 full", "a second call at detail full has the tool input and output lines", full !== undefined && markerSeen, full === undefined ? `no call at full; calls: ${calls3.map((c) => JSON.stringify(c.input)).join(" | ") || "none"}` : `in line with the command and out line: ${markerSeen}`);
    if (full === undefined && calls3.length > 0) finding(`for "${ASK_COMMANDS}" the model called ${TOOL} with ${calls3.map((c) => JSON.stringify(c.input)).join(" | ")} (not detail full)`);
    if (calls3.length === 0) finding(`for "${ASK_COMMANDS}" the model did not call ${TOOL}`);

    // 4 the builder finishes
    await step("4 builder finishes", 300_000, async () => {
      await waitUntil("the builder did not finish", 280_000, () => (idle(db, builderId) ? true : null), 2000);
    });
    const builderEnd = secondsNow();
    const builderFinal = turnStates(db, builderId);
    log(`builder finished at ${builderEnd}s; states ${builderFinal.join(",")}`);
    await untilIdle("the orchestrator did not settle", 120_000).catch(() => undefined);
    const at4 = messagesOf(db, orchId).length;
    await step("4b ask whether it finished", 240_000, async () => {
      await say(ASK_DONE);
      await waitUntil("turn 4 did not start", 60_000, () => (messagesOf(db, orchId).length > at4 ? true : null), 500);
      await untilIdle("turn 4 did not end", 200_000);
    });
    const after4 = messagesOf(db, orchId).slice(at4);
    const calls4 = toolUses(after4).filter((c) => c.name === TOOL);
    const results4 = toolResults(after4);
    const answer4 = after4.filter((m) => m.role === "assistant").map(text).filter((t) => t.trim() !== "").slice(-1)[0] ?? "";
    log(`turn 4 called: ${toolUses(after4).map((c) => `${c.name}${JSON.stringify(c.input)}`).join(" | ") || "(no tool)"}`);
    log(`turn 4 answer: ${shortText(answer4, 700)}`);
    const doneOut = calls4.map((c) => results4.find((r) => r.id === c.id)?.output ?? "").find((o) => /state="done"/.test(o)) ?? "";
    fact("4 done", 'after the builder finished, agent_session returns state="done" with a <result> block (the model\'s own choice)', calls4.length === 0 ? "skip" : /state="done"/.test(doneOut) && /<result>[\s\S]+<\/result>/.test(doneOut), calls4.length === 0 ? `the model did not call ${TOOL} in this turn (the finished builder's result may already have been delivered to it)` : `states seen: ${calls4.map((c) => (results4.find((r) => r.id === c.id)?.output ?? "").match(/state="(\w+)"/)?.[1] ?? "?").join(",")}`);
    if (!/state="done"/.test(doneOut)) {
      finding(`for "${ASK_DONE}" the model did not read a done state through ${TOOL} (calls: ${calls4.map((c) => JSON.stringify(c.input)).join(" | ") || "none"}); the tool path was then asked for by name`);
      for (const c of calls4) log(`turn 4 result for ${JSON.stringify(c.input)}:\n${shortText(results4.find((r) => r.id === c.id)?.output ?? "", 1500)}`);
      const at = messagesOf(db, orchId).length;
      await step("4c ask for the finished builder by name", 240_000, async () => {
        await say(ASK_TOOL);
        await waitUntil("turn 4c did not start", 60_000, () => (messagesOf(db, orchId).length > at ? true : null), 500);
        await untilIdle("turn 4c did not end", 200_000);
      });
      const after = messagesOf(db, orchId).slice(at);
      const calls = toolUses(after).filter((c) => c.name === TOOL);
      const results = toolResults(after);
      const out = calls.map((c) => results.find((r) => r.id === c.id)?.output ?? "").find((o) => /state="done"/.test(o)) ?? "";
      for (const c of calls) log(`turn 4c result for ${JSON.stringify(c.input)}:\n${shortText(results.find((r) => r.id === c.id)?.output ?? "", 1500)}`);
      fact("4c done (tool named)", 'a finished builder: agent_session returns state="done" with a <result> block', /state="done"/.test(out) && /<result>[\s\S]+<\/result>/.test(out), calls.length === 0 ? "the tool was not called" : `calls ${calls.map((c) => JSON.stringify(c.input)).join(" | ")}`);
    } else log(`turn 4 result (done):\n${shortText(doneOut, 1500)}`);
    fact("4 done", "the builder's three files are in its messages as tool calls (real work happened)", toolUses(messagesOf(db, builderId)).filter((u) => u.name === BuiltinTool.FileWrite || u.name === BuiltinTool.Bash).length >= 3, `tool calls: ${toolUses(messagesOf(db, builderId)).map((u) => u.name).join(",")}`);

    const asks = db.query<{ n: number }>("select count(*) as n from session_approval_asks where root_session_id = ?", orchId)[0]!.n;
    fact("5 unattended", "no approval ask exists for the run (nothing blocked an agent)", asks === 0, `${asks} ask row(s)`);

    const o = tokensOf(db, orchId);
    const b = tokensOf(db, builderId);
    log(`TOKENS orchestrator: ${o.steps} model call(s), input ${o.input}, output ${o.output}, cache read ${o.cacheRead}, cost ${o.cost.toFixed(4)} USD; builder: ${b.steps} call(s), input ${b.input}, output ${b.output}, cache read ${b.cacheRead}, cost ${b.cost.toFixed(4)} USD`);
    log(`TIMING builder had a tool at ${builderMarkAt}s; progress question ${turn2Began}s to ${turn2Ended}s (${turn2Ended - turn2Began}s); builder finished at ${builderEnd}s; model ${args.model}`);
    log(`DB file ${join(data, "agent.db")} (deleted at the end); host log ${join(temp, "host.log")}`);
  } finally {
    for (const pid of pids.reverse()) killTree(pid);
    await sleep(800);
    try {
      rmSync(temp, { recursive: true, force: true, maxRetries: 5, retryDelay: 300 });
    } catch {
      // a file the OS still holds is a temp file: left for it
    }
  }
}

// ---- the direct check: no model, the tool runtime of the plugin on a real store ----

async function runDirect(): Promise<void> {
  const { createHost } = await import("@agent-harness/host");
  const { AiCallerSchema } = await import("@agent-harness/core");
  const { delegateTalkTools } = await import("@agent-harness/sessions");
  const { AiToolInvocationSchema, aiToolListEverything } = await import("@agent-harness/agent/tools/Contract");
  const temp = mkdtempSync(join(tmpdir(), "as-direct-"));
  const slash = temp.replaceAll("\\", "/");
  const ann = AiCallerSchema.parse({ id: "ann" });
  const host = await createHost({
    plugins: [
      { id: "clock", module: "@agent-harness/plugin-clock/System" },
      { id: "storage", module: "@agent-harness/plugin-storage/Storage", options: { url: `libsql:${slash}/direct.db` } },
      { id: "fake", module: "@agent-harness/plugin-providers/Fake", options: { replies: ["reply of the unrelated session"], cycle: true } },
      { id: "own", module: "@agent-harness/plugin-harnesses/AgentHarness" },
      { id: "router", module: "@agent-harness/plugin-harnesses/Router" },
    ] as never,
    agent: { model: "fake:scripted" },
    embedding: "none",
    loops: { embedding: false, files: false, recovery: false, turns: false } as never,
  });
  try {
    const { session: caller } = await host.createSession({ caller: ann });
    const { session: other } = await host.createSession({ caller: ann });
    const started = await host.startTurn({ caller: ann, sessionId: other.id, message: "an unrelated question of the same person" });
    await waitUntil("the unrelated turn did not end", 30_000, async () => {
      const got = await host.getTurn({ caller: ann, sessionId: other.id, turnId: started.turn!.id });
      return TERMINAL.has(got.turn.state) ? true : null;
    }, 200);
    const storage = (host as any).kernel.root.storage as { unitOfWork(): Promise<any> };
    const runtimes = delegateTalkTools({ open: async () => { const uow = await storage.unitOfWork(); return { uow, release: async () => await uow.commit() }; }, pollMilliseconds: 50 });
    const invoke = async (input: Record<string, unknown>): Promise<{ kind: string; output: string; code: string }> => {
      const runtime = runtimes.find((one) => (one as any).spec.tool.name === TOOL)!;
      const out: any = await runtime.invoke(AiToolInvocationSchema.parse({ callId: "c1", tool: TOOL, input, enabled: aiToolListEverything(), caller: ann, conversationId: caller.id.replaceAll("-", "") }));
      return { kind: out.kind, output: String(out.output ?? out.message ?? JSON.stringify(out)), code: String(out.error?.code ?? out.code ?? "") };
    };
    const readable = await invoke({ target: other.id });
    fact("6 direct", "an unrelated session of the same person is readable by another session (any-session rule)", readable.kind === "completed" && readable.output.includes(`session="${other.id}"`) && /state="done"/.test(readable.output) && readable.output.includes("an unrelated question"), `${readable.kind}: ${shortText(readable.output.split("\n")[0] ?? "", 200)}`);
    const missing = await invoke({ target: "s_does_not_exist" });
    fact("6 direct", "a session id that does not exist is refused session_not_found", missing.kind !== "completed" && JSON.stringify(missing).includes("session_not_found"), `${missing.kind}: ${shortText(missing.output, 200)}`);
    // a session of ANOTHER person gives the same refusal, not a different one (no existence leak)
    const bob = AiCallerSchema.parse({ id: "bob" });
    const { session: secret } = await host.createSession({ caller: bob });
    const hidden = await invoke({ target: secret.id });
    fact("6 direct", "a session of another person gives the same session_not_found refusal as a missing one", hidden.kind !== "completed" && JSON.stringify(hidden).includes("session_not_found"), `${hidden.kind}: ${shortText(hidden.output, 200)}`);
  } finally {
    await host.dispose();
    try {
      rmSync(temp, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
    } catch {
      // a temp file the OS still holds
    }
  }
}

function summary(): number {
  console.log("---- FACTS ----");
  for (const f of facts) console.log(`${f.ok === true ? "PASS" : f.ok === "skip" ? "SKIP" : "FAIL"} [${f.step}] ${f.name}${f.detail === "" ? "" : ` (${shortText(f.detail, 400)})`}`);
  for (const text of findings) console.log(`FINDING ${text}`);
  const failed = facts.filter((f) => f.ok === false).length;
  log(`${facts.length} facts, ${failed} failed, ${facts.filter((f) => f.ok === "skip").length} skipped, ${findings.length} finding(s)`);
  return failed === 0 ? 0 : 1;
}

if (import.meta.main) {
  const args = process.argv.slice(2);
  const arg = (name: string, fallback: string): string => {
    const at = args.indexOf(`--${name}`);
    return at >= 0 ? (args[at + 1] ?? fallback) : fallback;
  };
  try {
    if (!args.includes("--live-only")) await step("direct check (no model)", 120_000, runDirect).catch((error) => fact("6 direct", "the direct check ran", false, error instanceof Error ? error.message : String(error)));
    if (!args.includes("--direct-only")) await runLive({ model: arg("model", DEFAULT_MODEL), sleepSeconds: Number(arg("sleep", "15")) }).catch((error) => fact("live", "the live run finished", false, error instanceof Error ? error.message : String(error)));
  } finally {
    const code = summary();
    process.exit(code);
  }
}
