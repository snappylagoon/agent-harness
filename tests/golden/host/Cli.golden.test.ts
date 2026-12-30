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
import { goldenBunCommand } from "../../../scripts/golden/BunCommand";
import { spawnSidecar } from "../../../scripts/golden/SpawnSidecar";
import type { SpawnedSidecar } from "../../../scripts/golden/SpawnSidecar";
import { describeFindings, verifyJournal } from "../support/JournalVerifier";
import type { JournalHost } from "../support/JournalVerifier";
import { defineManifest } from "../support/Manifest";
import { BEDROCK_MODELS } from "../support/Settings";
import { g40FakeEnv, g40FakeRows } from "./G40Fake";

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
const live = new LiveHost(process.env).enabled();

type Ran = { readonly code: number; readonly out: string; readonly err: string };
type Target = { readonly url: string; readonly tokenPath: string; readonly live?: boolean };

const dirs: string[] = [];
const sidecars: SpawnedSidecar[] = [];

function tempDir(): string {
  const dir = mkdtempSync(join(tmpdir(), `${PROCESS_PREFIX}g40-cli-`));
  dirs.push(dir);
  return dir;
}

function tokenFile(token: string): string {
  const path = join(tempDir(), "token.txt");
  writeFileSync(path, `${token}\n`);
  return path;
}

async function agha(args: readonly string[], target: Target): Promise<Ran> {
  const home = tempDir();
  const clean = { ...process.env } as Record<string, string | undefined>;
  delete clean["AGENT_HARNESS_TOKEN"];
  delete clean["AGENT_HARNESS_URL"];
  const proc = Bun.spawn(goldenBunCommand([process.execPath, BIN, ...args, "--url", target.url, "--token-file", target.tokenPath], target.live === true), {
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

async function spawnCliSidecar(agentModel: string, env: Record<string, string> = {}): Promise<SpawnedSidecar> {
  const liveRun = env["LIVE"] === "1";
  return spawnSidecar({
    id: "G40",
    agentModel,
    env: liveRun ? env : g40FakeEnv(env),
    bedrock: liveRun,
    ...(liveRun ? {} : { pluginsRows: g40FakeRows }),
  });
}

async function host(agentModel: string, env: Record<string, string> = {}): Promise<{ sidecar: SpawnedSidecar; target: Target }> {
  const sidecar = await spawnCliSidecar(agentModel, env);
  sidecars.push(sidecar);
  return { sidecar, target: { url: sidecar.url, tokenPath: tokenFile(sidecar.token), live: env["LIVE"] === "1" } };
}

afterEach(async () => {
  for (const sidecar of sidecars.splice(0)) await sidecar.stop();
});
afterAll(() => {
  for (const dir of dirs) rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
});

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

async function expectCleanJournal(sidecar: SpawnedSidecar, sessionId: string): Promise<void> {
  const result = await verifyJournal({ host: journalHostOver(sidecar), caller: CALLER, sessionIds: [sessionId], manifest });
  expect(result.findings, describeFindings(result.findings)).toHaveLength(0);
}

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
    const sidecar = await spawnCliSidecar("fake:scripted");
    shared = { sidecar, target: { url: sidecar.url, tokenPath: tokenFile(sidecar.token) } };
    sessionId = await newSessionId(shared.target);
  }, TEST_TIMEOUT_MS);
  afterAll(async () => {
    await shared?.sidecar.stop();
  });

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
    await expectCleanJournal(sidecar, sessionId);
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
    const probe = Bun.serve({ hostname: "127.0.0.1", port: 0, fetch: () => new Response("") });
    const url = probe.url.origin;
    expect(new URL(url).hostname).toBe("127.0.0.1");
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
