import { goldenLabel } from "../support/Titles";
import { afterAll, afterEach, beforeAll, describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { HARNESS_NAME } from "@agent-harness/core/Identity";
import { AiAgentEventKind } from "@agent-harness/agent/events/Kinds";
import { EXIT } from "@agent-harness/cli";
import { createClient } from "@agent-harness/client-sdk";
import type { AiCaller } from "@agent-harness/core/Caller";
import { SessionEventKind } from "@agent-harness/sessions/Events";

import { LIVE_ENV, LiveHost, PROCESS_PREFIX } from "../../../scripts/Golden";
import { spawnSidecar } from "../../../scripts/golden/SpawnSidecar";
import type { SpawnedSidecar } from "../../../scripts/golden/SpawnSidecar";
import { describeFindings, verifyJournal } from "../support/JournalVerifier";
import type { JournalHost } from "../support/JournalVerifier";
import { defineManifest } from "../support/Manifest";
import { BEDROCK_MODELS } from "../support/Settings";

/**
 * G40: the CLI against a real host (plan section 2). The CLI runs as a child process (`bun .../bin.ts`), the host is the real
 * sidecar program from `spawnSidecar` (own data dir, `--port 0`, launch token). The token goes through a token file, never `--token`.
 * The offline part uses the fake provider; the live part (LIVE=1) runs one real Bedrock turn.
 */
export const manifest = defineManifest({
  id: "G40",
  tier: "live",
  cost: "cents",
  lane: "parallel",
  events: [
    { kind: AiAgentEventKind.ModelRequested, min: 1 },
    { kind: AiAgentEventKind.ModelGenerated, min: 1 },
    { kind: SessionEventKind.TurnPersisted, min: 1 },
  ],
});

const ROOT = join(import.meta.dir, "..", "..", "..");
const BIN = join(ROOT, "apps", `${HARNESS_NAME}-cli`, "src", "bin.ts");
const CLI_TIMEOUT_MS = 60_000;
const TEST_TIMEOUT_MS = 110_000;
const CALLER = {} as AiCaller;
const FAKE_OPERATIONS = /title\.generate|memory\.extract/;
const live = new LiveHost(process.env).enabled();

type Ran = { readonly code: number; readonly out: string; readonly err: string };
type Target = { readonly url: string; readonly tokenPath: string };

const dirs: string[] = [];
const sidecars: SpawnedSidecar[] = [];

function tempDir(): string {
  const dir = mkdtempSync(join(tmpdir(), `${PROCESS_PREFIX}g40-cli-`));
  dirs.push(dir);
  return dir;
}

/** A token file in its own temp dir. */
function tokenFile(token: string): string {
  const path = join(tempDir(), "token.txt");
  writeFileSync(path, `${token}\n`);
  return path;
}

/**
 * The CLI as a child process. The environment has no token and no url of the person, and the config and home folders point at a
 * temp dir, so the person's own profile is never read.
 */
async function agha(args: readonly string[], target: Target): Promise<Ran> {
  const home = tempDir();
  const clean = { ...process.env } as Record<string, string | undefined>;
  delete clean["AGENT_HARNESS_TOKEN"];
  delete clean["AGENT_HARNESS_URL"];
  const proc = Bun.spawn([process.execPath, BIN, ...args, "--url", target.url, "--token-file", target.tokenPath], {
    cwd: ROOT,
    env: { ...clean, HOME: home, USERPROFILE: home, APPDATA: home, XDG_CONFIG_HOME: home } as Record<string, string>,
    stdin: "ignore",
    stdout: "pipe",
    stderr: "pipe",
    timeout: CLI_TIMEOUT_MS,
  });
  const [out, err, code] = await Promise.all([new Response(proc.stdout).text(), new Response(proc.stderr).text(), proc.exited]);
  return { code, out, err };
}

/** A sidecar of its own (stopped in afterEach), and where the CLI finds it. */
async function host(agentModel: string, env: Record<string, string> = {}): Promise<{ sidecar: SpawnedSidecar; target: Target }> {
  // a live model needs the Bedrock provider; the scripted one is the consumer set's
  const sidecar = await spawnSidecar({ id: "G40", agentModel, env, bedrock: env["LIVE"] === "1" });
  sidecars.push(sidecar);
  return { sidecar, target: { url: sidecar.url, tokenPath: tokenFile(sidecar.token) } };
}

afterEach(async () => {
  for (const sidecar of sidecars.splice(0)) await sidecar.stop();
});
afterAll(() => {
  for (const dir of dirs) rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
});

/**
 * The verifier reads the stored journal through a client of the same host. `JournalHost` is the in-process host interface; over
 * the API the same records come from the SDK's trace, turn, operation and usage calls, so this adapter maps one to the other.
 */
function journalHostOver(sidecar: SpawnedSidecar): JournalHost {
  const client = createClient({ baseUrl: sidecar.url, token: sidecar.token });
  return {
    listTurns: ({ sessionId }: { sessionId: string }) => client.turns.list({ sessionId }),
    streamTurnTrace: ({ sessionId, turnId }: { sessionId: string; turnId: string }) => client.traces.turn.read({ sessionId, turnId, includeDeltas: false }),
    buildSessionTrace: ({ sessionId }: { sessionId: string }) => client.traces.session.build({ sessionId }),
    listOperationRuns: ({ sessionId }: { sessionId: string }) => client.sessions.operations.list({ sessionId }),
    getOperationRun: ({ sessionId, runId }: { sessionId: string; runId: string }) => client.sessions.operations.get({ sessionId, runId }),
    sessionUsage: ({ sessionId }: { sessionId: string }) => client.sessions.usage({ sessionId }),
    turnCalls: async ({ sessionId, turnId }: { sessionId: string; turnId: string }) => {
      const calls = await client.turns.calls({ sessionId, turnId });
      return { items: calls.items.map((call) => ({ usage: { purpose: call.purpose, messageId: call.messageId } })) };
    },
  } as unknown as JournalHost;
}

async function newSessionId(target: Target): Promise<string> {
  const created = await agha(["sessions", "new", "--json"], target);
  expect(created.code, created.err).toBe(EXIT.ok);
  return (JSON.parse(created.out) as { session: { id: string } }).session.id;
}

/** The journal of the session against the manifest; `ignore` leaves out the findings whose text matches it. */
async function expectCleanJournal(sidecar: SpawnedSidecar, sessionId: string, ignore?: RegExp): Promise<void> {
  const result = await verifyJournal({ host: journalHostOver(sidecar), caller: CALLER, sessionIds: [sessionId], manifest });
  const findings = ignore === undefined ? result.findings : result.findings.filter((finding) => !ignore.test(finding.message));
  expect(findings, describeFindings(findings)).toHaveLength(0);
}

/** One turn from the CLI in a new session; returns the session id. */
async function runTurn(target: Target): Promise<string> {
  const sessionId = await newSessionId(target);
  const ran = await agha(["run", "--session", sessionId, "Say hello in one short sentence."], target);
  expect(ran.code, ran.err).toBe(EXIT.ok);
  return sessionId;
}

describe(`${goldenLabel("G40")}: offline: the CLI against the sidecar with the fake provider`, () => {
  let shared: { sidecar: SpawnedSidecar; target: Target };
  let sessionId = "";

  beforeAll(async () => {
    const sidecar = await spawnSidecar({ id: "G40", agentModel: "fake:scripted" });
    shared = { sidecar, target: { url: sidecar.url, tokenPath: tokenFile(sidecar.token) } };
    sessionId = await newSessionId(shared.target);
  }, TEST_TIMEOUT_MS);
  afterAll(async () => {
    await shared?.sidecar.stop();
  });

  // in this order: the session is closed last
  const commands: readonly (readonly [string, (id: string) => string[]])[] = [
    ["health", () => ["health"]],
    ["doctor", () => ["doctor"]],
    ["models", () => ["models"]],
    ["ai capabilities", () => ["ai", "capabilities"]],
    ["sessions ls", () => ["sessions", "ls"]],
    ["sessions show", (id) => ["sessions", "show", id]],
    ["sessions transcript", (id) => ["sessions", "transcript", id]],
    ["sessions rename", (id) => ["sessions", "rename", id, "Renamed by G40"]],
    ["usage", () => ["usage"]],
    ["trace session", (id) => ["trace", "session", id]],
    ["sessions close", (id) => ["sessions", "close", id]],
  ];
  test.each(commands)("%s exits ok", async (_name, argv) => {
    const ran = await agha(argv(sessionId), shared.target);
    expect(ran.code, ran.err).toBe(EXIT.ok);
  }, TEST_TIMEOUT_MS);
});

describe(`${goldenLabel("G40")}: offline: one turn from the CLI`, () => {
  test("ends in a final answer and its journal has no findings", async () => {
    const { sidecar, target } = await host("fake:scripted");
    const sessionId = await runTurn(target);
    // the fake provider cannot answer the background operations of the consumer plugin set (title, memory): their failures are not the CLI's
    await expectCleanJournal(sidecar, sessionId, FAKE_OPERATIONS);
  }, TEST_TIMEOUT_MS);

  test("trace read --no-deltas prints the stored lines of the turn", async () => {
    const { target } = await host("fake:scripted");
    const sessionId = await runTurn(target);
    const turns = await agha(["turns", "ls", sessionId, "--json"], target);
    const turnId = (JSON.parse(turns.out) as { items: { id: string }[] }).items[0]!.id;
    const ran = await agha(["trace", "read", sessionId, turnId, "--no-deltas"], target);
    expect(ran.code, ran.err).toBe(EXIT.ok);
    expect(ran.out.trim().length).toBeGreaterThan(0);
  }, TEST_TIMEOUT_MS);
});

describe(`${goldenLabel("G40")}: offline: error classes`, () => {
  // Exit.ts maps a wrong token (401) to `auth`; `refused` is a known request the server forbids. The plan's word "refused" for a
  // wrong token is the person's; this asserts what Exit.ts maps.
  test("a wrong token is the auth class", async () => {
    const { target } = await host("fake:scripted");
    const wrong = { url: target.url, tokenPath: tokenFile("agha_launch_wrongwrongwrongwrongwrongwrongwrongwrong0") };
    expect((await agha(["sessions", "ls"], wrong)).code).toBe(EXIT.auth);
  }, TEST_TIMEOUT_MS);

  test("an unknown session id is the notFound class", async () => {
    const { target } = await host("fake:scripted");
    expect((await agha(["sessions", "show", "ses_does_not_exist"], target)).code).toBe(EXIT.notFound);
  }, TEST_TIMEOUT_MS);

  test("no server is the network class", async () => {
    // a port that was free a moment ago and has nothing listening now
    const probe = Bun.serve({ port: 0, fetch: () => new Response("") });
    const url = `http://127.0.0.1:${probe.port}`;
    await probe.stop(true);
    const ran = await agha(["health"], { url, tokenPath: tokenFile("agha_launch_0123456789abcdefghijklmnopqrstuvwxyzABCDEFG") });
    expect(ran.code).toBe(EXIT.network);
  }, TEST_TIMEOUT_MS);
});

describe.skipIf(!live)(`${goldenLabel("G40")}: live: one real turn from the CLI on Bedrock`, () => {
  test("the turn ends ok and the journal has no findings", async () => {
    const { sidecar, target } = await host(BEDROCK_MODELS.Haiku45, { ...LIVE_ENV });
    const sessionId = await runTurn(target);
    await expectCleanJournal(sidecar, sessionId);
  }, 5 * 60_000);
});
