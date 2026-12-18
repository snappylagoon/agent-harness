import { createHash } from "node:crypto";
import { describe, expect, test } from "bun:test";
import { AiCallerKind, ComputerActionKind, ComputerReceiptKind, COMPUTER_CONTROLLER_LIMITS, type AiCaller, type ComputerActionReceipt, type ComputerWindowIdentity } from "@agent-harness/core";
import type { ComputerAutomationRecord, IComputerAutomationRepository } from "@agent-harness/sessions";
import { acceptComputerReceipt, advanceComputerCapture, cancelComputerAction, claimComputerAction, ComputerCaptureService, prepareComputerAction, readComputerCapture, type ComputerServiceAuthority } from "@agent-harness/sessions/services";
import { OWNER_ONLY } from "@agent-harness/sessions/Access";
import type { SessionEnv } from "@agent-harness/sessions/services/Support";

const TENANT = "t";
const controller = { controllerInstanceId: "c1", controllerEpoch: 1 };
const scope: ComputerServiceAuthority = { tenant: TENANT, controller };
const agent: AiCaller = { id: "ann", name: null, kind: AiCallerKind.Service };
const window = { windowId: "w1", processId: 7, processCreationTime: 100 } satisfies ComputerWindowIdentity;
const operation = { signal: new AbortController().signal, assertCurrent: async () => undefined };

/** A PNG with a real signature and IHDR, 3 x 2 pixels; the rest is filler (the service never decodes pixels). */
function png(width = 3, height = 2): Uint8Array {
  const data = Buffer.alloc(40);
  Buffer.from("89504e470d0a1a0a", "hex").copy(data, 0);
  data.writeUInt32BE(13, 8); data.write("IHDR", 12, "ascii"); data.writeUInt32BE(width, 16); data.writeUInt32BE(height, 20);
  return new Uint8Array(data);
}
const sha = (data: Uint8Array) => createHash("sha256").update(data).digest("hex");

function repository(): IComputerAutomationRepository {
  const rows = new Map<string, ComputerAutomationRecord>();
  const of = <K extends ComputerAutomationRecord["kind"]>(kind: K) => [...rows.values()].filter((row): row is Extract<ComputerAutomationRecord, { kind: K }> => row.kind === kind);
  const byRequest = async (kind: string, tenant: string, sessionId: string, callerId: string, requestId: string) => [...rows.values()].find(row => row.kind === kind && row.tenant === tenant && row.sessionId === sessionId && row.callerId === callerId && row.requestId === requestId) ?? null;
  return {
    get: async id => rows.get(id) ?? null,
    byRequest,
    list: async (kind, sessionId, limit) => [...rows.values()].filter(row => row.kind === kind && row.sessionId === sessionId).slice(0, limit),
    approvedGrants: async (tenant, limit) => of("grant").filter(row => row.tenant === tenant && row.state.phase === "approved").slice(0, limit),
    pendingCaptures: async () => [],
    pendingActions: async tenant => of("action").filter(row => row.tenant === tenant && row.state.phase !== "terminal"),
    add: async record => (await byRequest(record.kind, record.tenant, record.sessionId, record.callerId, record.requestId)) ?? (rows.set(record.id, record), record),
    replace: async (record, expected) => { if (rows.get(record.id)?.revision !== expected) return false; rows.set(record.id, record); return true; },
    deleteForSession: async sessionId => { for (const [id, row] of rows) if (row.sessionId === sessionId) rows.delete(id); },
  };
}

/** A session, a ready target, and a screenshot action that has reported its receipt for `shot`: the PNG is awaited. */
async function waiting(shot: Uint8Array = png()) {
  const repo = repository();
  const blobs = new Map<string, Uint8Array>();
  const files = {
    put: async (input: { data: Uint8Array; sha256: string }) => { const key = `k_${input.sha256}`; blobs.set(key, input.data); return { key, bytes: input.data.byteLength, sha256: input.sha256 }; },
    get: async (_tenant: string, key: string) => new ReadableStream<Uint8Array>({ start(c) { c.enqueue(blobs.get(key)!); c.close(); } }),
  };
  const env = { uow: { computerAutomation: repo, sessions: { get: async (id: string) => ({ id, tenant: TENANT, ownerId: "ann" }) }, sessionProjects: { get: async () => null } }, clock: { now: () => new Date(1_000_000) }, access: OWNER_ONLY, files } as unknown as SessionEnv;
  const attach = await prepareComputerAction(env, { caller: agent, sessionId: "s1", requestId: "r1", action: { kind: ComputerActionKind.Attach, windowId: "w1", mode: "drive" }, implicitConsent: true, window }, scope);
  await claimComputerAction(env, attach.id, controller, scope);
  await acceptComputerReceipt(env, { kind: "attached", identity: attach.request.identity, actionId: attach.id, targetEpoch: 1, window, title: "Notes" }, scope);
  const action = await prepareComputerAction(env, { caller: agent, sessionId: "s1", requestId: "r2", targetId: attach.request.identity.targetId, action: { kind: ComputerActionKind.Screenshot, expectedTargetEpoch: 1 } }, scope);
  await claimComputerAction(env, action.id, controller, scope);
  const receipt: ComputerActionReceipt = { kind: ComputerReceiptKind.Screenshot, identity: action.request.identity, actionId: action.id, targetEpoch: 1, capture: { artifactId: "art1", sha256: sha(shot), bytes: shot.byteLength, width: 3, height: 2, mediaType: "image/png" } };
  await acceptComputerReceipt(env, receipt, scope);
  const service = new ComputerCaptureService(work => work(env), () => scope);
  const reference = { ...controller, actionId: action.id, artifactId: "art1" };
  const captureId = `cc_${action.id}`;
  const release = () => advanceComputerCapture(env, { captureId, nativeRelease: "released" }, scope);
  const state = async () => ({ capture: (await env.uow.computerAutomation.get(captureId) as { state: { phase: string } }).state.phase, action: (await env.uow.computerAutomation.get(action.id) as { state: { phase: string; receipt?: { kind: string } } }).state });
  return { env, service, reference, release, state, shot, action, captureId };
}

describe("the capture service refuses bytes that differ from the receipt", () => {
  const tampered = (edit: (data: Buffer) => Buffer) => (shot: Uint8Array) => new Uint8Array(edit(Buffer.from(shot)));
  test.each([
    ["a bad signature", tampered(data => { data[0] = 0; return data; }), /differs/],
    ["a wrong size", tampered(data => Buffer.concat([data, Buffer.from([0])])), /differs/],
    ["a wrong hash", tampered(data => { data[30] ^= 1; return data; }), /differs/],
    ["wrong dimensions", tampered(data => { data.writeUInt32BE(9, 16); return data; }), /differs/],
    ["an oversize body", () => new Uint8Array(COMPUTER_CONTROLLER_LIMITS.captureBytes + 1), /ceiling/],
  ])("%s", async (_name, change, message) => {
    const w = await waiting();
    await expect(w.service.capture(w.reference, change(w.shot), operation)).rejects.toThrow(message);
    expect((await w.state()).capture).toBe("awaiting_bytes");
  });

  test("a body for another artifact is a conflict", async () => {
    const w = await waiting();
    await expect(w.service.capture({ ...w.reference, artifactId: "other" }, w.shot, operation)).rejects.toThrow(/changed/);
  });
});

describe("the capture service keeps a good PNG", () => {
  test.each([["the bytes, then the native release", false], ["the native release, then the bytes", true]])("%s ends ready and commits the action", async (_name, releaseFirst) => {
    const w = await waiting();
    if (releaseFirst) await w.release();
    await w.service.capture(w.reference, w.shot, operation);
    if (!releaseFirst) await w.release();
    expect(await w.state()).toMatchObject({ capture: "ready", action: { phase: "terminal", receipt: { kind: "screenshot" } } });
    const read = await readComputerCapture(w.env, { caller: agent, captureId: w.captureId }, scope);
    expect(Buffer.from(read.data).equals(Buffer.from(w.shot))).toBe(true);
  });

  test("a late release after a cancel does not undo the cancel", async () => {
    const w = await waiting();
    await w.service.capture(w.reference, w.shot, operation);
    await cancelComputerAction(w.env, { caller: agent, actionId: w.action.id }, scope);
    await w.release();
    expect((await w.state()).action).toMatchObject({ phase: "terminal", receipt: { kind: "uncertain" } });
  });

  test("bytes after a cancel are refused", async () => {
    const w = await waiting();
    await cancelComputerAction(w.env, { caller: agent, actionId: w.action.id }, scope);
    await expect(w.service.capture(w.reference, w.shot, operation)).rejects.toThrow(/changed/);
  });
});
