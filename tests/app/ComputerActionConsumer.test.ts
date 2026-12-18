import { expect, test } from "bun:test";
import { EventType } from "@agent-harness/event-bus";
import type { AgentClient } from "@agent-harness/client-sdk";
import type { ComputerActionReceipt, ComputerControllerRequest } from "@agent-harness/protocol/ComputerAutomation";
import { ComputerActionEvent, ComputerActionState, connectComputerActions, nextComputerActionState } from "@agent-harness/app/features/computer/Automation";
import type { ComputerAutomationPort } from "@agent-harness/app/features/computer/Automation";
import { until } from "./CountingClient";

const identity = { tenant: "t", sessionId: "s", targetId: "g", controllerInstanceId: "i", controllerEpoch: 1, leaseEpoch: 1, grantId: "grant", expiresAt: 9_999_999_999_999 };
const request = (actionId: string, deadlineAt = Date.now() + 60_000): ComputerControllerRequest => ({ identity, actionId, deadlineAt, authority: { mode: "observe", screenshots: false, window: { windowId: "w", processId: 1, processCreationTime: 2 } }, action: { kind: "apps" } } as ComputerControllerRequest);
const closed = (actionId: string): ComputerActionReceipt => ({ kind: "closed", identity, actionId });

function world(options: { claim?: (id: string) => ComputerControllerRequest | null; perform?: (r: ComputerControllerRequest) => Promise<ComputerActionReceipt>; capture?: (id: string) => Promise<string | null>; upload?: (p: unknown) => Promise<unknown>; receipt?: () => Promise<unknown> } = {}) {
  const log = { binds: [] as unknown[], claims: [] as string[], performed: [] as string[], receipts: [] as ComputerActionReceipt[], cancelled: [] as string[], resets: 0, unbinds: 0, order: [] as string[], uploads: [] as unknown[], releases: [] as string[], consent: [] as unknown[] };
  const port: ComputerAutomationPort = {
    bind: async () => undefined,
    perform: options.perform ?? (async (r) => { log.performed.push(r.actionId); return closed(r.actionId); }),
    cancel: async (id) => { log.cancelled.push(id); },
    reset: async () => { log.resets++; },
    capture: options.capture ?? (async () => "UE5H"),
    releaseCapture: async (id) => { log.order.push("release"); log.releases.push(id); },
  };
  const client = {
    computer: {
      consent: { screenshots: async (p: unknown) => { log.consent.push(p); return {}; } },
      captures: { upload: async (p: unknown) => { log.order.push("upload"); log.uploads.push(p); return options.upload ? options.upload(p) : {}; } },
      controller: { bind: async (r: unknown) => { log.binds.push(r); return {}; }, unbind: async () => { log.unbinds++; return {}; } },
      actions: {
        pending: async () => ({ items: [] }),
        claim: async ({ actionId }: { actionId: string }) => { log.claims.push(actionId); return options.claim ? options.claim(actionId) : request(actionId); },
        receipt: async ({ receipt }: { receipt: ComputerActionReceipt }) => { log.order.push("receipt"); log.receipts.push(receipt); if (options.receipt) await options.receipt(); return {}; },
      },
    },
  } as unknown as AgentClient;
  const feed = connectComputerActions(client, port);
  const fact = (revision: number, state: string, outcome?: string, id = "one") => feed.fact({ type: EventType.ComputerActionChanged, data: { session_id: "s", action_id: id, revision, state, outcome } });
  return { log, feed, fact };
}

test("a queued fact binds once, claims, performs and posts one receipt; a duplicate or replayed revision does nothing", async () => {
  const w = world();
  try {
    w.fact(1, "queued"); w.fact(1, "queued");
    await until(() => w.log.receipts.length === 1, "one receipt");
    w.fact(1, "queued"); w.fact(2, "queued");
    w.fact(2, "queued", undefined, "two");
    await until(() => w.log.receipts.length === 2, "second action receipt");
    expect(w.log.binds).toHaveLength(1);
    expect(w.log.claims).toEqual(["one", "two"]);
    expect(w.log.performed).toEqual(["one", "two"]);
  } finally { w.feed.stop(); }
});

test("a null claim performs nothing and posts nothing", async () => {
  const w = world({ claim: () => null });
  try {
    w.fact(1, "queued");
    await until(() => w.log.claims.length === 1, "the claim");
    await new Promise((r) => setTimeout(r, 20));
    expect(w.log.performed).toEqual([]);
    expect(w.log.receipts).toEqual([]);
  } finally { w.feed.stop(); }
});

test("a shell error posts a refused native_unavailable receipt", async () => {
  const w = world({ perform: async () => { throw new Error("shell down"); } });
  try {
    w.fact(1, "queued");
    await until(() => w.log.receipts.length === 1, "a receipt");
    expect(w.log.receipts[0]).toMatchObject({ kind: "refused", code: "native_unavailable", actionId: "one" });
  } finally { w.feed.stop(); }
});

test("an expired deadline posts a refused expired receipt and does not perform", async () => {
  const w = world({ claim: (id) => request(id, Date.now() - 1) });
  try {
    w.fact(1, "queued");
    await until(() => w.log.receipts.length === 1, "a receipt");
    expect(w.log.receipts[0]).toMatchObject({ kind: "refused", code: "expired" });
    expect(w.log.performed).toEqual([]);
  } finally { w.feed.stop(); }
});

test("disconnect aborts a queued action before its claim", async () => {
  let release!: () => void;
  const gate = new Promise<void>((r) => { release = r; });
  const w = world({ perform: async (r) => { await gate; return closed(r.actionId); } });
  try {
    w.fact(1, "queued"); w.fact(1, "queued", undefined, "two");
    await until(() => w.log.claims.length === 1, "the first claim");
    w.feed.disconnect();
    release();
    await until(() => w.log.receipts.length === 1, "the first receipt");
    await new Promise((r) => setTimeout(r, 20));
    expect(w.log.claims).toEqual(["one"]);
    expect(w.log.resets).toBe(1);
  } finally { release(); w.feed.stop(); }
});

test("a terminal refused or uncertain fact cancels once; a completed one does not", async () => {
  let release!: () => void;
  const gate = new Promise<void>((r) => { release = r; });
  const w = world({ perform: async (r) => { await gate; return closed(r.actionId); } });
  try {
    w.fact(1, "queued");
    await until(() => w.log.claims.length === 1, "the claim");
    w.fact(2, "terminal", "completed");
    expect(w.log.cancelled).toEqual([]);
    w.fact(3, "terminal", "uncertain");
    expect(w.log.cancelled).toEqual(["one"]);
  } finally { release(); w.feed.stop(); }
});

test("stop unbinds the controller", () => {
  const w = world();
  w.feed.stop();
  expect(w.log.unbinds).toBe(1);
});

const S = ComputerActionState;
const E = ComputerActionEvent;
test.each([
  [S.Queued, E.Claimed, S.Claimed],
  [S.Queued, E.ClaimEmpty, S.Dropped],
  [S.Queued, E.Aborted, S.Dropped],
  [S.Queued, E.Failed, S.Dropped],
  [S.Queued, E.Dispatched, S.Queued],
  [S.Queued, E.ReceiptPosted, S.Queued],
  [S.Claimed, E.Dispatched, S.Performing],
  [S.Claimed, E.ReceiptPosted, S.Reported],
  [S.Claimed, E.Aborted, S.Dropped],
  [S.Performing, E.ReceiptPosted, S.Reported],
  [S.Performing, E.Failed, S.Dropped],
  [S.Performing, E.Claimed, S.Performing],
  [S.Reported, E.Aborted, S.Reported],
  [S.Reported, E.Claimed, S.Reported],
  [S.Dropped, E.Claimed, S.Dropped],
  [S.Dropped, E.ReceiptPosted, S.Dropped],
])("transition %s + %s -> %s", (from, event, to) => {
  expect(nextComputerActionState(from, event)).toBe(to);
});

// The person's controls on the native facts (features/computer/Facts.ts).
import { connectComputerFacts } from "@agent-harness/app/features/computer/Facts";
import { ComputerShellFactKind, parseShellFact } from "@agent-harness/app/features/computer/Shell";
import type { ComputerShellPort } from "@agent-harness/app/features/computer/Shell";

function factsWorld(status: unknown) {
  const log = { reports: [] as unknown[], revokes: [] as unknown[], released: 0, statusOf: [] as string[] };
  let emit: (kind: ComputerShellFactKind) => void = () => undefined;
  const shell: ComputerShellPort = { onFact: (l) => { emit = l; return () => undefined; }, releaseAll: async () => { log.released++; }, resume: async () => undefined };
  const client = { computer: {
    status: async ({ sessionId }: { sessionId: string }) => { log.statusOf.push(sessionId); return status; },
    takeover: { report: async (p: unknown) => { log.reports.push(p); return {}; } },
    grants: { revoke: async (p: unknown) => { log.revokes.push(p); return {}; } },
  } } as unknown as AgentClient;
  connectComputerFacts(client, shell, () => ["s"]);
  return { log, emit: (kind: ComputerShellFactKind) => emit(kind) };
}
const live = { available: true, grant: { id: "g1", sessionId: "s", revision: 3, mode: "drive", state: "approved" }, target: { id: "t1", phase: "ready" } };

test.each([
  [ComputerShellFactKind.TakeoverDetected, "user_takeover"],
  [ComputerShellFactKind.ElevatedWindowFocused, "elevated_window"],
])("%s reports %s for the attached target", async (kind, reason) => {
  const w = factsWorld(live);
  w.emit(kind);
  await until(() => w.log.reports.length === 1, "one report");
  expect(w.log.reports).toEqual([{ targetId: "t1", reason }]);
  expect(w.log.revokes).toEqual([]);
});

test("a closed target is not reported", async () => {
  const w = factsWorld({ ...live, target: { id: "t1", phase: "closed" } });
  w.emit(ComputerShellFactKind.TakeoverDetected);
  await until(() => w.log.statusOf.length === 1, "status read");
  await new Promise((r) => setTimeout(r, 20));
  expect(w.log.reports).toEqual([]);
});

test("stop_all releases the held input and revokes the active grant", async () => {
  const w = factsWorld(live);
  w.emit(ComputerShellFactKind.StopAll);
  await until(() => w.log.revokes.length === 1, "one revoke");
  expect(w.log.revokes).toEqual([{ grantId: "g1", expectedRevision: 3 }]);
  expect(w.log.released).toBe(1);
});

test("parseShellFact accepts the three facts and nothing else", () => {
  expect(Object.values(ComputerShellFactKind).map((kind) => parseShellFact({ kind }))).toEqual(Object.values(ComputerShellFactKind));
  expect(parseShellFact({ kind: "connected" })).toBeNull();
  expect(parseShellFact(null)).toBeNull();
});

const shot = (actionId: string): ComputerActionReceipt => ({ kind: "screenshot", identity, actionId, targetEpoch: 1, capture: { artifactId: `cc_${actionId}`, sha256: "a".repeat(64), bytes: 10, width: 2, height: 2, mediaType: "image/png" } });

test("a screenshot receipt is posted first, then the bytes are uploaded, then the shell buffer is released", async () => {
  const w = world({ perform: async (r) => shot(r.actionId) });
  try {
    w.fact(1, "queued");
    await until(() => w.log.releases.length === 1, "the release");
    expect(w.log.order).toEqual(["receipt", "upload", "release"]);
    expect(w.log.uploads).toEqual([{ actionId: "one", controllerInstanceId: (w.log.binds[0] as { controllerInstanceId: string }).controllerInstanceId, controllerEpoch: 1, artifactId: "cc_one", dataBase64: "UE5H" }]);
  } finally { w.feed.stop(); }
});

test.each([
  ["the upload fails", { upload: async () => { throw new Error("refused"); } }],
  ["the shell holds no bytes", { capture: async () => null }],
  ["the shell cannot read the bytes", { capture: async () => { throw new Error("gone"); } }],
])("when %s the buffer is released and the receipt stays a screenshot receipt", async (_name, options) => {
  const w = world({ perform: async (r) => shot(r.actionId), ...options });
  try {
    w.fact(1, "queued");
    await until(() => w.log.releases.length === 1, "the release");
    expect(w.log.receipts.map((r) => r.kind)).toEqual(["screenshot"]);
  } finally { w.feed.stop(); }
});

test("a receipt the host did not take uploads nothing and still releases the buffer", async () => {
  const w = world({ perform: async (r) => shot(r.actionId), receipt: async () => { throw new Error("offline"); } });
  try {
    w.fact(1, "queued");
    await until(() => w.log.releases.length === 1, "the release");
    expect(w.log.uploads).toEqual([]);
  } finally { w.feed.stop(); }
});

test("a cancel before the bytes are read uploads nothing and releases the buffer", async () => {
  let abortNow!: () => void;
  const w = world({ perform: async (r) => shot(r.actionId), receipt: async () => { abortNow(); } });
  abortNow = () => w.feed.disconnect();
  try {
    w.fact(1, "queued");
    await until(() => w.log.releases.length === 1, "the release");
    expect(w.log.uploads).toEqual([]);
  } finally { w.feed.stop(); }
});

test("a receipt of another kind uploads and releases nothing", async () => {
  const w = world();
  try {
    w.fact(1, "queued");
    await until(() => w.log.receipts.length === 1, "a receipt");
    await new Promise((r) => setTimeout(r, 20));
    expect(w.log.order).toEqual(["receipt"]);
  } finally { w.feed.stop(); }
});

test("the person's flag is sent to the host after the bind", async () => {
  const w = world();
  try {
    w.fact(1, "queued");
    await until(() => w.log.receipts.length === 1, "a receipt");
    expect(w.log.consent).toEqual([{ enabled: false }]);
  } finally { w.feed.stop(); }
});

test("the feed binds the controller at the first reconcile when the window owns the chats, with no action needed; a window with no chats never binds", async () => {
  for (const [bindWhen, binds] of [[true, 1], [false, 0]] as const) {
    const log = { binds: 0 };
    const client = { computer: { consent: { screenshots: async () => ({}) }, controller: { bind: async () => { log.binds++; return {}; }, unbind: async () => ({}) }, actions: { pending: async () => ({ items: [] }) } } } as unknown as AgentClient;
    const feed = connectComputerActions(client, { bind: async () => undefined, perform: async () => { throw new Error("none"); }, cancel: async () => undefined, reset: async () => undefined } as unknown as ComputerAutomationPort, { bindWhen: () => bindWhen });
    feed.reconcile();
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(log.binds).toBe(binds);
    feed.stop();
  }
});
