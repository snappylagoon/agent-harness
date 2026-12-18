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

function world(options: { claim?: (id: string) => ComputerControllerRequest | null; perform?: (r: ComputerControllerRequest) => Promise<ComputerActionReceipt> } = {}) {
  const log = { binds: [] as unknown[], claims: [] as string[], performed: [] as string[], receipts: [] as ComputerActionReceipt[], cancelled: [] as string[], resets: 0, unbinds: 0 };
  const port: ComputerAutomationPort = {
    bind: async () => undefined,
    perform: options.perform ?? (async (r) => { log.performed.push(r.actionId); return closed(r.actionId); }),
    cancel: async (id) => { log.cancelled.push(id); },
    reset: async () => { log.resets++; },
  };
  const client = {
    computer: {
      controller: { bind: async (r: unknown) => { log.binds.push(r); return {}; }, unbind: async () => { log.unbinds++; return {}; } },
      actions: {
        pending: async () => ({ items: [] }),
        claim: async ({ actionId }: { actionId: string }) => { log.claims.push(actionId); return options.claim ? options.claim(actionId) : request(actionId); },
        receipt: async ({ receipt }: { receipt: ComputerActionReceipt }) => { log.receipts.push(receipt); return {}; },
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
