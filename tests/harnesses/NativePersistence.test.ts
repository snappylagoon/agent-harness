import { afterAll, expect, test } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { CliHarness } from "@agent-harness/agent/Authoring";
import { Normaliser } from "@agent-harness/agent/harness/cli/Normaliser";
import { AiHarnessSignalSchema } from "@agent-harness/agent/harness/Signals";
import { ClaudeCodeBinding, CodexAppServerHarness, CodexBinding, PiBinding } from "@agent-harness/harnesses";
import { BEDROCK_CONVERSE } from "@agent-harness/core/Authoring";
import { servicesOf } from "../agent/harnessSupport";
import { agentContext, user } from "../agent/EngineSupport";
import { nativeSessionFile } from "@agent-harness/harnesses/NativeSession";

const root = mkdtempSync(join(tmpdir(), "native-persistence-"));
const cwd = join(root, "workspace");
const id = "11111111-1111-4111-8111-111111111111";
afterAll(() => rmSync(root, { recursive: true, force: true }));
function put(path: string, value = ""): string {
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, value);
  return path;
}

test.each([
  { name: "Claude", binding: () => new ClaudeCodeBinding(), variable: "CLAUDE_CONFIG_DIR", relative: join("projects", "workspace", `${id}.jsonl`) },
  { name: "Codex", binding: () => new CodexBinding(), variable: "CODEX_HOME", relative: join("sessions", "2026", "12", "29", `rollout-time-${id}.jsonl`) },
])("$name checks the selected native store, without redirecting account home", ({ name, binding, variable, relative }) => {
  const selected = join(root, name, "selected");
  const other = join(root, name, "other");
  put(join(other, relative));
  const env = { [variable]: selected };
  const stale: Record<string, unknown> = { persist: true, resume: id };
  binding().prepareSession(stale, env, join(root, "scope"), cwd);
  expect(stale.resume).toBeUndefined();
  put(join(selected, relative));
  const valid = { persist: true, resume: id };
  binding().prepareSession(valid, env, join(root, "scope"), cwd);
  expect(valid.resume).toBe(id);
  expect(env[variable]).toBe(selected);
});

test.each(["resumeCwd", "resume_cwd"])("CLI %s mismatch clears resume before prompt selection", key => {
  const harness = new CliHarness(new CodexBinding(), { cwd, stateDir: join(root, "scope"), options: { resume: id, [key]: join(root, "old") } });
  expect(harness.options.resume).toBeUndefined();
});

test("routed Claude config lives under durable scope", () => {
  const scope = join(root, "claude-route");
  const route = new ClaudeCodeBinding().route({ provider: { id: "aws", protocol: BEDROCK_CONVERSE, connection: { region: "eu-west-1" } }, model: { id: "anthropic.claude" } } as never, scope);
  expect("env" in route && route.env.CLAUDE_CONFIG_DIR).toBe(join(scope, "claude"));
});

test("Codex gateway restarts keep native files and refresh transient gateway config", async () => {
  const scope = join(root, "codex-gateway");
  const binding = new CodexBinding();
  const first = await binding.startModelEndpoint({} as never, "p:m", scope);
  const home = first.env.CODEX_HOME!;
  expect(home).toBe(join(scope, "codex"));
  const session = put(join(home, "sessions", `rollout-time-${id}.jsonl`), "native data");
  const config = readFileSync(join(home, "config.toml"), "utf8");
  await first.stop();
  const next = await binding.startModelEndpoint({} as never, "p:m", scope);
  try {
    expect(next.env.CODEX_HOME).toBe(home);
    expect(readFileSync(session, "utf8")).toBe("native data");
    expect(readFileSync(join(home, "config.toml"), "utf8")).not.toBe(config);
  } finally { await next.stop(); }
  expect(existsSync(session)).toBe(true);
  const ephemeral = await binding.startModelEndpoint({} as never, "p:m");
  const ephemeralHome = ephemeral.env.CODEX_HOME!;
  await ephemeral.stop();
  expect(existsSync(ephemeralHome)).toBe(false);
});

test.each(["valid", "missing", "wrong id", "wrong cwd", "corrupt"])("Pi %s resume uses an exact native file or the fresh prompt path", mode => {
  const scope = join(root, "pi-" + mode);
  const sessions = join(scope, "pi", "sessions");
  const file = join(sessions, `2026-12-29T00-00-00-000Z_${id}.jsonl`);
  if (mode !== "missing") put(file, mode === "corrupt" ? "not json" : JSON.stringify({ type: "session", id: mode === "wrong id" ? "other" : id, cwd: mode === "wrong cwd" ? root : cwd }) + "\n");
  const options: Record<string, unknown> = { persist: true, resume: id, sessionId: "host-id" };
  const env = { PI_CODING_AGENT_DIR: join(root, "user-pi") };
  const binding = new PiBinding();
  binding.prepareSession(options, env, scope, cwd);
  const argv = binding.argv({} as never, {} as never, options);
  expect(argv.slice(2, 4)).toEqual(["--session-dir", resolve(sessions)]);
  expect(argv.includes("--session")).toBe(mode === "valid");
  expect(binding.replayRequest({} as never, undefined, options) === null).toBe(mode === "valid");
  if (mode === "valid") expect(argv[argv.indexOf("--session") + 1]).toBe(file);
  expect(argv).not.toContain("--session-id");
  expect(env.PI_CODING_AGENT_DIR).toBe(join(root, "user-pi"));
});

test.each([
  { binding: new ClaudeCodeBinding(), line: JSON.stringify({ type: "system", subtype: "init", session_id: id }) },
  { binding: new CodexBinding(), line: JSON.stringify({ method: "thread/started", params: { thread: { id } } }) },
  { binding: new PiBinding(), line: JSON.stringify({ type: "session", id }) },
])("$binding.name reports the actual native id before a message or process exit", ({ binding, line }) => {
  const normaliser = new Normaliser({ address: "p:m" });
  const signals = normaliser.feed(binding.parse(line));
  expect(signals).toContainEqual(expect.objectContaining({ signal: "harness_reported", sessionId: id }));
  for (const signal of signals) expect(AiHarnessSignalSchema.safeParse(signal).success).toBe(true);
});

test("native lookup refuses path-shaped ids", () => {
  expect(nativeSessionFile(root, "../escape")).toBeNull();
});

test("native lookup accepts UUIDs containing zeroes and rejects separators", () => {
  const zeroId = "00000000-0000-4000-8000-000000000000";
  const directory = join(root, "zero-id");
  const file = put(join(directory, `${zeroId}.jsonl`));
  expect(nativeSessionFile(directory, zeroId)).toBe(file);
  expect(nativeSessionFile(directory, "bad\id")).toBeNull();
  expect(nativeSessionFile(directory, "bad\0id")).toBeNull();
});

test.each([
  { route: "account", present: true },
  { route: "account", present: false },
  { route: "gateway", present: true },
  { route: "gateway", present: false },
])("Codex $route with native file present=$present sends the correct RPC in the selected home", async ({ route, present }) => {
  const scope = join(root, `rpc-${route}-${present}`);
  const home = route === "gateway" ? join(scope, "codex") : join(scope, "user-home");
  mkdirSync(scope, { recursive: true });
  if (present) put(join(home, "sessions", `rollout-time-${id}.jsonl`));
  const record = join(scope, "rpc.json");
  const stub = put(join(scope, "stub.ts"), String.raw`
import { writeFileSync } from "node:fs";
if (process.argv.includes("--version")) { console.log("codex-cli 0.178.0"); process.exit(0); }
const send = value => process.stdout.write(JSON.stringify(value) + "\n");
let buffer = "";
process.stdin.on("data", chunk => {
  buffer += chunk;
  for (let nl; (nl = buffer.indexOf("\n")) !== -1;) {
    const message = JSON.parse(buffer.slice(0, nl)); buffer = buffer.slice(nl + 1);
    if (message.id === undefined) continue;
    if (message.method === "initialize") send({ id: message.id, result: {} });
    if (message.method === "account/read") send({ id: message.id, result: { account: { type: "chatgpt", email: "test@example.test" } } });
    if (message.method === "thread/start" || message.method === "thread/resume") {
      writeFileSync(process.env.RECORD, JSON.stringify({ method: message.method, params: message.params, home: process.env.CODEX_HOME }));
      send({ id: message.id, result: { thread: { id: "active-native-id" } } });
    }
    if (message.method === "turn/start") {
      send({ id: message.id, result: { turn: { id: "turn-1" } } });
      send({ method: "turn/completed", params: { threadId: "active-native-id", turn: { id: "turn-1", status: "completed" } } });
    }
  }
});
`);
  const harness = new CodexAppServerHarness({
    cwd: scope, stateDir: scope, command: [process.execPath, stub], deadline: 10,
    env: { CODEX_HOME: home, RECORD: record }, model: route === "gateway" ? "p:m" : null,
    options: { resume: id, resumeCwd: scope, ...(route === "account" ? { codexRoute: { kind: "account", modelId: "native-model" } } : {}) },
  });
  const services = await servicesOf();
  const resolved = { provider: { id: "p" }, model: { id: "m", providerId: "p" }, capabilities: { input: { maxTokens: null } } };
  const out = [];
  try {
    for await (const signal of harness.signals(agentContext([user("u1", "hello")], { turnLength: 1 }), { ...services, generator: { resolve: async () => resolved } as never })) out.push(signal);
    expect(out.at(-1)).toMatchObject({ signal: "harness_end", status: "completed" });
    expect(JSON.parse(readFileSync(record, "utf8"))).toMatchObject({ method: present ? "thread/resume" : "thread/start", home, ...(present ? { params: { threadId: id } } : {}) });
    expect(out[0]).toMatchObject({ signal: "harness_reported", sessionId: "active-native-id" });
  } finally { harness.stop(); }
}, 15_000);
