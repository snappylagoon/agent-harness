import { afterAll, beforeAll, describe, expect, test } from "bun:test";

import { HARNESS_PREFIX } from "@agent-harness/protocol";

import { ANN, call, cleanup, startServer } from "./Support";
import type { Running } from "./Support";


const DIGEST = "d".repeat(64);
let running: Running;
let sessionId: string;
let turnIds: string[];

beforeAll(async () => {
  running = await startServer();
  sessionId = (await running.host.createSession({ caller: ANN })).session.id;
  turnIds = [];
  for (const message of ["one", "two"]) {
    turnIds.push((await running.host.generate({ caller: ANN, sessionId, message })).turn.id);
  }
  await running.host.withEnv(async (env) => {
    const context = (await env.uow.usage.contextsOfTurns([turnIds[0]!]))[0]!;
    const usage = (await env.uow.usage.callsOfTurns([turnIds[0]!])).find((row) => row.messageId === context.messageId)!;
    await env.uow.usage.remove(turnIds[0]!, context.messageId);
    await env.uow.usage.record(usage, []);
    await env.uow.usage.recordContext({ ...context, promptDigest: DIGEST });
    await env.uow.usage.recordPromptSnapshot({ tenant: context.tenant, digest: DIGEST, systemParts: [{ kind: "system", name: "system", text: "Be brief." }], tools: [], createdAt: null });
    await env.uow.commit();
  });
}, 60_000);
afterAll(cleanup);

const inspectPath = () => `${HARNESS_PREFIX}/sessions/${sessionId}/inspect`;
const snapshotPath = (digest: string) => `${HARNESS_PREFIX}/sessions/${sessionId}/prompt-snapshots/${digest}`;

describe("sessions.inspect over HTTP", () => {
  test("a session with two turns gives its turns in order, with their steps and the stored digest", async () => {
    const { status, json } = await call(running, "GET", inspectPath());
    expect(status).toBe(200);
    expect(json.data.turns.map((turn: { id: string }) => turn.id)).toEqual(turnIds);
    expect(json.data.turns.every((turn: { steps: unknown[] }) => turn.steps.length > 0)).toBe(true);
    expect(json.data.turns[0].steps.map((step: { prompt_digest: string | null }) => step.prompt_digest)).toContain(DIGEST);
  });

  test("a token without the sessions:read scope is refused", async () => {
    const { status, json } = await call(running, "GET", inspectPath(), { token: "agha_notifier_secret" });
    expect([status, json.error.code]).toEqual([403, "forbidden_scope"]);
  });
});

describe("sessions.prompt_snapshot.get over HTTP", () => {
  test("the digest a step names gives its system parts and tools", async () => {
    const { status, json } = await call(running, "GET", snapshotPath(DIGEST));
    expect([status, json.data.digest, json.data.system_parts]).toEqual([200, DIGEST, [{ kind: "system", name: "system", text: "Be brief." }]]);
  });

  test("a missing digest is prompt_snapshot_not_found", async () => {
    const { status, json } = await call(running, "GET", snapshotPath("0".repeat(64)));
    expect([status, json.error.code]).toEqual([404, "prompt_snapshot_not_found"]);
  });

  test("a token without the sessions:read scope is refused", async () => {
    const { status } = await call(running, "GET", snapshotPath("0".repeat(64)), { token: "agha_notifier_secret" });
    expect(status).toBe(403);
  });
});
