import { goldenLabel } from "../support/Titles";
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";

import { HARNESS_NAME } from "@agent-harness/core/Identity";
import { AiAgentEventKind } from "@agent-harness/agent/events/Kinds";
import { AiTurnOutcome } from "@agent-harness/agent/records/Outcome";
import { SHUTDOWN_PATH } from "@agent-harness/api";
import { V1Path } from "@agent-harness/api/v1/Paths";
import { createAiClient, createClient } from "@agent-harness/client-sdk";
import type { AgentClient } from "@agent-harness/client-sdk";
import { AiCallerSchema } from "@agent-harness/core";
import { ASPECT_IDS } from "@agent-harness/core/operations/Names";
import { SessionEventKind } from "@agent-harness/sessions/Events";
import { META_PATH } from "@agent-harness/protocol";

import { LIVE_ENV, LiveHost, unallowed } from "../../../scripts/Golden";
import { launchToken, spawnSidecar } from "../../../scripts/golden/SpawnSidecar";
import type { SpawnedSidecar } from "../../../scripts/golden/SpawnSidecar";
import { assertJournal } from "../support/JournalVerifier";
import type { JournalHost } from "../support/JournalVerifier";
import { defineManifest } from "../support/Manifest";
import { BEDROCK_MODELS } from "../support/Settings";

// G41 (tier live, cost cents): the API as a client sees it, against a real sidecar process (the source entry, or the compiled exe when
// GOLDEN_SIDECAR_EXE is set): REST, the model API over SSE, a session turn followed over the WebSocket, the two ways to stop it, and the
// journal verifier over the sessions it made. The offline part runs the scripted fake model; the live part (LIVE=1) a Bedrock model and
// asserts on structure only (ids, counts, event kinds), never on wording.
// Each test has its own temp dir and its own sidecar on a free port, stopped in `finally`; the read-only endpoint table shares one.

export const manifest = defineManifest({
  id: "G41",
  tier: "live",
  cost: "cents",
  lane: "parallel",
  events: [
    { kind: AiAgentEventKind.ModelRequested, min: 1 },
    { kind: AiAgentEventKind.ModelGenerated, min: 1 },
    { kind: AiAgentEventKind.TurnEnded, min: 1, where: { field: "state", value: AiTurnOutcome.Completed } },
    { kind: SessionEventKind.TurnPersisted, min: 1 },
  ],
});

const ROOT = join(import.meta.dir, "..", "..", "..");
const VERSION = (JSON.parse(readFileSync(join(ROOT, "apps", `${HARNESS_NAME}-api`, "package.json"), "utf8")) as { version: string }).version;
const CALLER = AiCallerSchema.parse({ id: "launch" });
const TURN_TIMEOUT_MS = 60_000;
const SHUTDOWN_OK = 202;

const live = new LiveHost(process.env).enabled();
const liveTest = live ? test : test.skip;

/** Run `work` against a fresh sidecar and always stop it; returns what the sidecar printed on stderr and its exit code with the result. */
async function withSidecar<T>(work: (sidecar: SpawnedSidecar) => Promise<T>, options: { agentModel?: string; bedrock?: boolean; env?: Record<string, string> } = {}): Promise<T> {
  const sidecar = await spawnSidecar({ id: "G41", ...options });
  try {
    return await work(sidecar);
  } finally {
    await sidecar.stop();
  }
}

function clientOf(sidecar: SpawnedSidecar): AgentClient {
  return createClient({ baseUrl: sidecar.url, token: sidecar.token });
}

/** Fail with `STALE:` instead of hanging when a step does not finish. */
async function within<T>(what: string, work: Promise<T>, ms = TURN_TIMEOUT_MS): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const stale = new Promise<never>((_resolve, reject) => {
    timer = setTimeout(() => reject(new Error(`STALE: ${what} did not finish in ${ms} ms`)), ms);
  });
  try {
    return await Promise.race([work, stale]);
  } finally {
    clearTimeout(timer);
  }
}

type TurnRun = { readonly sessionId: string; readonly turnId: string; readonly events: readonly { kind: string; state?: unknown }[] };

/** One session turn: create, start (REST), follow the feed over the WebSocket until `feed.end`. */
async function runTurnOverWs(client: AgentClient, message: string): Promise<TurnRun> {
  const created = await client.sessions.create({});
  const sessionId = created.session.id;
  // The aspects (title, memory, ...) are off: this test is about the API, and a run of an aspect on the scripted model is another test's subject.
  const off = Object.fromEntries(ASPECT_IDS.map((id) => [id, { enabled: false }]));
  await client.sessions.settings.update({ sessionId, config: { operations: off } });
  const started = await client.turns.start({ sessionId, message });
  const turnId = started.turn?.id;
  if (turnId === undefined) {
    throw new Error("the turn was queued: a fresh session has no turn in flight");
  }
  const events: { kind: string; state?: unknown }[] = [];
  const follow = client.turns.follow({ sessionId, turnId });
  try {
    await within("the turn feed", (async () => {
      for await (const line of follow) {
        const kind = String((line.e as { kind?: unknown }).kind);
        events.push({ kind, state: (line.e as { state?: unknown }).state });
        if (kind === "feed.end") {
          break;
        }
      }
    })());
  } finally {
    await follow.close();
  }
  return { sessionId, turnId, events };
}

/**
 * The `JournalHost` of the verifier built over the client SDK, so the verifier reads the sessions through the API as a client does:
 * turns from `turns.list`, each turn's lines from the trace lines route (ndjson: `{ c, e }` as stored), the model calls from
 * `turns.calls`, the runs from `sessions.operations.*`, the problems from `traces.session.build`, the tokens from `sessions.usage`.
 * A trace route that answers `trace_not_configured` throws here, and the verifier turns that into a finding: a missing trace store fails the test.
 */
function journalHostOf(client: AgentClient): JournalHost {
  const host = {
    listTurns: async (input: { sessionId: string }) => client.turns.list({ sessionId: input.sessionId }),
    streamTurnTrace: (input: { sessionId: string; turnId: string; includeDeltas: boolean }) =>
      client.traces.turn.read({ sessionId: input.sessionId, turnId: input.turnId, includeDeltas: input.includeDeltas }),
    buildSessionTrace: async (input: { sessionId: string }) => client.traces.session.build({ sessionId: input.sessionId }),
    listOperationRuns: async (input: { sessionId: string }) => client.sessions.operations.list({ sessionId: input.sessionId }),
    getOperationRun: async (input: { sessionId: string; runId: string }) => client.sessions.operations.get({ sessionId: input.sessionId, runId: input.runId }),
    sessionUsage: async (input: { sessionId: string }) => client.sessions.usage({ sessionId: input.sessionId }),
    turnCalls: async (input: { sessionId: string; turnId: string }) => {
      const calls = await client.turns.calls({ sessionId: input.sessionId, turnId: input.turnId });
      return { items: calls.items.map((call) => ({ usage: { purpose: call.purpose, messageId: call.messageId } })) };
    },
  };
  return host as unknown as JournalHost;
}

const verify = (client: AgentClient, sessionIds: readonly string[]) => assertJournal({ host: journalHostOf(client), caller: CALLER, sessionIds, manifest });

const kindsOf = (run: TurnRun): string[] => run.events.map((event) => event.kind);

describe(`${goldenLabel("G41")}: the REST surface of the sidecar`, () => {
  let sidecar: SpawnedSidecar;

  beforeAll(async () => {
    sidecar = await spawnSidecar({ id: "G41" });
  }, 60_000);

  afterAll(async () => {
    await sidecar?.stop();
  }, 30_000);

  const WRONG = launchToken();
  // [what, path, token (none, wrong, launch), status]
  const rows: readonly (readonly [string, string, "none" | "wrong" | "launch", number])[] = [
    ["the health check needs no token", "/healthz", "none", 200],
    ["the meta route answers the launch token", META_PATH, "launch", 200],
    ["the meta route refuses no token", META_PATH, "none", 401],
    ["the meta route refuses a wrong token", META_PATH, "wrong", 401],
    ["the model list answers the launch token", V1Path.Models, "launch", 200],
    ["the model list refuses a wrong token", V1Path.Models, "wrong", 401],
  ];

  test.each(rows)("%s", async (_what, path, token, status) => {
    const headers: Record<string, string> = token === "none" ? {} : { Authorization: `Bearer ${token === "wrong" ? WRONG : sidecar.token}` };
    expect((await fetch(`${sidecar.url}${path}`, { headers })).status).toBe(status);
  });

  test("the meta route reports the package version", async () => {
    const { body } = await sidecar.fetchJson(META_PATH);
    expect((body as { data: { server_version: string } }).data.server_version).toBe(VERSION);
  });

  test("the model list has the documented shape (a data array)", async () => {
    const { body } = await sidecar.fetchJson(V1Path.Models);
    expect(Array.isArray((body as { data?: unknown }).data)).toBe(true);
  });
});

describe(`${goldenLabel("G41")}: turns against the scripted model`, () => {
  test("a streamed completion over SSE ends with its last frame and carries chunks", async () => {
    await withSidecar(async (sidecar) => {
      const ai = createAiClient({ baseUrl: sidecar.url, token: sidecar.token });
      const stream = await ai.chat.completions.stream({ model: "fake:scripted", messages: [{ role: "user", content: "hi" }] });
      const chunks: unknown[] = [];
      await within("the SSE stream", (async () => {
        for await (const chunk of stream) {
          chunks.push(chunk);
        }
      })());
      expect(chunks.length).toBeGreaterThan(0);
      expect(stream.generationId).not.toBeNull();
    });
  }, 90_000);

  test("a session turn followed over the WebSocket ends with the final-answer events", async () => {
    await withSidecar(async (sidecar) => {
      const client = clientOf(sidecar);
      try {
        const run = await runTurnOverWs(client, "hello");
        const kinds = kindsOf(run);
        expect(kinds).toContain(AiAgentEventKind.ModelGenerated);
        expect(kinds).toContain(SessionEventKind.TurnPersisted);
        expect(run.events.find((event) => event.kind === AiAgentEventKind.TurnEnded)?.state).toBe(AiTurnOutcome.Completed);
      } finally {
        await client.close();
      }
    });
  }, 90_000);

  test("the journal of the turn passes the verifier (trace store present, events and pairs complete)", async () => {
    await withSidecar(async (sidecar) => {
      const client = clientOf(sidecar);
      try {
        const run = await runTurnOverWs(client, "hello");
        await verify(client, [run.sessionId]);
      } finally {
        await client.close();
      }
    });
  }, 90_000);
});

describe(`${goldenLabel("G41")}: stopping the sidecar`, () => {
  test("exits 0 with a clean stderr when its standard input closes", async () => {
    const sidecar = await spawnSidecar({ id: "G41" });
    const { exitCode } = await sidecar.stop();
    expect(exitCode).toBe(0);
    expect(unallowed(sidecar.stderrLines(), [])).toEqual([]);
  }, 90_000);

  test("exits 0 after the shutdown route answers the launch token", async () => {
    const sidecar = await spawnSidecar({ id: "G41" });
    try {
      const { status } = await sidecar.fetchJson(SHUTDOWN_PATH, { method: "POST" });
      expect(status).toBe(SHUTDOWN_OK);
    } finally {
      // the process leaves by itself; `stop` only waits for it (and kills it by its own pid when it does not)
      const { exitCode } = await sidecar.stop();
      expect(exitCode).toBe(0);
    }
    expect(unallowed(sidecar.stderrLines(), [])).toEqual([]);
  }, 90_000);
});

describe(`${goldenLabel("G41")}: against a real model (LIVE=1)`, () => {
  const options = { agentModel: BEDROCK_MODELS.Haiku45, bedrock: true, env: { ...LIVE_ENV } };

  liveTest("one completion and one streamed completion carry ids, choices and usage", async () => {
    await withSidecar(async (sidecar) => {
      const ai = createAiClient({ baseUrl: sidecar.url, token: sidecar.token });
      const request = { model: BEDROCK_MODELS.Haiku45, messages: [{ role: "user" as const, content: "Say hi." }], max_tokens: 20 };
      const { data, generationId } = await ai.chat.completions.create(request);
      expect(data.id).toBeTruthy();
      expect(data.choices.length).toBeGreaterThan(0);
      expect(data.usage).toBeDefined();
      expect(generationId).not.toBeNull();

      const stream = await ai.chat.completions.stream(request);
      const chunks: unknown[] = [];
      await within("the live SSE stream", (async () => {
        for await (const chunk of stream) {
          chunks.push(chunk);
        }
      })());
      expect(chunks.length).toBeGreaterThan(0);
    }, options);
  }, 180_000);

  liveTest("a real session turn over the WebSocket ends with final answer events and passes the verifier", async () => {
    await withSidecar(async (sidecar) => {
      const client = clientOf(sidecar);
      try {
        const run = await runTurnOverWs(client, "Reply with one short sentence.");
        expect(kindsOf(run)).toContain(AiAgentEventKind.ModelRequested);
        expect(run.events.find((event) => event.kind === AiAgentEventKind.TurnEnded)?.state).toBe(AiTurnOutcome.Completed);
        await verify(client, [run.sessionId]);
      } finally {
        await client.close();
      }
    }, options);
  }, 240_000);
});
