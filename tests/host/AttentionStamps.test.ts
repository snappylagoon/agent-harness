import { afterEach, describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { AiCallerSchema } from "@agent-harness/core/Caller";
import { ATTENTION_DECAY_SECONDS, ATTENTION_STAMP_MIN_SECONDS, AttentionTier, WireTurnState } from "@agent-harness/core";
import { EventType } from "@agent-harness/event-bus";
import type { BusEvent } from "@agent-harness/event-bus";
import { createHost } from "@agent-harness/host";
import type { IHost } from "@agent-harness/host";
import { AttentionStamps } from "../../packages/host/src/AttentionStamps";
import type { AttentionSeed } from "@agent-harness/sessions/services";

const T0 = Date.parse("2026-12-16T10:00:00.000Z");
const at = (seconds: number): Date => new Date(T0 + seconds * 1000);

let clock = at(0);
const stamps = (): AttentionStamps => new AttentionStamps(() => clock);

let seq = 0;
const event = (type: string, seconds: number, data: Record<string, unknown> = {}, sessionId = "ses_1"): BusEvent => ({
  seq: ++seq,
  id: `evt_${seq}`,
  type,
  source: "host",
  subject: sessionId,
  time: at(seconds).toISOString(),
  data: { session_id: sessionId, ...data },
});

const seed = (over: Partial<AttentionSeed> = {}): AttentionSeed => ({ turnState: null, pendingApprovals: 0, endedAt: null, lastActivityAt: at(0), viewedAt: null, ...over });
const loadOf = (one: AttentionSeed) => async (ids: readonly string[]) => new Map(ids.map((id) => [id, one] as const));

async function tierAfter(events: BusEvent[], now: number, viewedAt: Date | null = null) {
  const s = stamps();
  for (const e of events) {
    s.onEvent(e);
  }
  clock = at(now);
  const [item] = await s.read(["ses_1"], loadOf(seed({ viewedAt })));
  return item;
}

describe("attention stamps: event to tier", () => {
  const started = event(EventType.TurnStarted, 0, { state: WireTurnState.Running });
  test.each([
    ["turn started", [started], 1, null, AttentionTier.Working],
    ["approval asked", [started, event(EventType.ApprovalAsked, 1)], 2, null, AttentionTier.NeedsInput],
    ["approval settled", [started, event(EventType.ApprovalAsked, 1), event(EventType.ApprovalSettled, 2)], 3, null, AttentionTier.Working],
    ["turn waiting for input", [started, event(EventType.TurnWaiting, 1, { state: WireTurnState.AwaitingInput })], 2, null, AttentionTier.NeedsInput],
    ["turn ended, unseen", [started, event(EventType.TurnEnded, 5, { state: WireTurnState.FinalAnswer })], 6, null, AttentionTier.RecentlyDone],
    ["turn ended, seen after", [started, event(EventType.TurnEnded, 5, { state: WireTurnState.FinalAnswer })], 20, at(10), AttentionTier.Idle],
    ["turn ended, older than 30 min", [started, event(EventType.TurnEnded, 5, { state: WireTurnState.FinalAnswer })], 5 + ATTENTION_DECAY_SECONDS, null, AttentionTier.Idle],
    ["turn failed", [started, event(EventType.TurnFailed, 5, { state: WireTurnState.Failed })], 6, null, AttentionTier.Idle],
    ["turn cancelled", [started, event(EventType.TurnCancelled, 5, { state: WireTurnState.Canceled })], 6, null, AttentionTier.Idle],
  ] as const)("%s", async (_name, events, now, viewedAt, tier) => {
    const item = await tierAfter([...events], now, viewedAt);
    expect(item?.tier).toBe(tier);
    expect(item?.restored).toBe(false);
  });

  test("session deleted drops the entry", () => {
    const s = stamps();
    s.onEvent(event(EventType.TurnStarted, 0, { state: WireTurnState.Running }));
    expect(s.has("ses_1")).toBe(true);
    s.onEvent(event(EventType.SessionDeleted, 1));
    expect(s.has("ses_1")).toBe(false);
  });

  test("a session event of a session with no entry is ignored", () => {
    const s = stamps();
    s.onEvent(event(EventType.SessionUpdated, 1));
    s.onEvent(event(EventType.ApprovalAsked, 1));
    expect(s.has("ses_1")).toBe(false);
  });

  test("a live running turn stays working past 10 minutes while storage heartbeats advance lastActivityAt", async () => {
    const s = stamps();
    s.onEvent(event(EventType.TurnStarted, 0, { state: WireTurnState.Running }));
    clock = at(700);
    const [item] = await s.read(["ses_1"], loadOf(seed({ turnState: WireTurnState.Running, lastActivityAt: at(695) })));
    expect(item).toMatchObject({ tier: AttentionTier.Working, restored: false, lastActivityAt: at(695) });
  });

  test("a held ask answered via turns.answer reconciles back to working when turn.started resumes it or storage reports running", async () => {
    const s = stamps();
    s.onEvent(event(EventType.TurnStarted, 0, { state: WireTurnState.Running }));
    s.onEvent(event(EventType.SessionApprovalAsked, 5, { state: WireTurnState.AwaitingApproval }));
    clock = at(6);
    expect((await s.read(["ses_1"], loadOf(seed({ turnState: WireTurnState.AwaitingApproval, lastActivityAt: at(5) }))))[0]?.tier).toBe(AttentionTier.NeedsInput);

    s.onEvent(event(EventType.TurnStarted, 10, { state: WireTurnState.Running }));
    clock = at(11);
    expect((await s.read(["ses_1"], loadOf(seed({ turnState: WireTurnState.Running, lastActivityAt: at(10) }))))[0]?.tier).toBe(AttentionTier.Working);
  });
});

describe("attention stamps: restored rows", () => {
  test("a seed is restored, and the first live event clears it", async () => {
    const s = stamps();
    clock = at(1);
    const [first] = await s.read(["ses_1"], loadOf(seed({ turnState: WireTurnState.Running, lastActivityAt: at(0) })));
    expect(first).toMatchObject({ restored: true, tier: AttentionTier.Working });
    s.onEvent(event(EventType.SessionUpdated, 2));
    clock = at(3);
    const [second] = await s.read(["ses_1"], loadOf(seed()));
    expect(second?.restored).toBe(false);
  });

  test.each([
    ["29:59 is not stale", ATTENTION_DECAY_SECONDS - 1, AttentionTier.Working],
    ["30:00 is stale", ATTENTION_DECAY_SECONDS, AttentionTier.Stale],
  ] as const)("a restored row decays: %s", async (_name, quiet, tier) => {
    const s = stamps();
    clock = at(0);
    await s.read(["ses_1"], loadOf(seed({ turnState: WireTurnState.Pending, lastActivityAt: at(0) })));
    clock = at(quiet);
    const [item] = await s.read(["ses_1"], loadOf(seed()));
    expect(item).toMatchObject({ tier, restored: true });
  });
});

describe("attention stamps: stamp rewrite", () => {
  test.each([
    ["within 10 s the stamp is kept", ATTENTION_STAMP_MIN_SECONDS - 1, 0],
    ["at 10 s the stamp is rewritten", ATTENTION_STAMP_MIN_SECONDS, ATTENTION_STAMP_MIN_SECONDS],
  ] as const)("same tier: %s", async (_name, later, stampedSeconds) => {
    const s = stamps();
    s.onEvent(event(EventType.TurnStarted, 0, { state: WireTurnState.Running }));
    s.onEvent(event(EventType.SessionUpdated, later));
    clock = at(later);
    const [item] = await s.read(["ses_1"], loadOf(seed()));
    expect(item?.tier).toBe(AttentionTier.Working);
    expect(item?.stampedAt.getTime()).toBe(at(stampedSeconds).getTime());
  });

  test("a changed tier is rewritten at once", async () => {
    const s = stamps();
    s.onEvent(event(EventType.TurnStarted, 0, { state: WireTurnState.Running }));
    s.onEvent(event(EventType.ApprovalAsked, 1));
    clock = at(1);
    const [item] = await s.read(["ses_1"], loadOf(seed()));
    expect(item).toMatchObject({ tier: AttentionTier.NeedsInput });
    expect(item?.stampedAt.getTime()).toBe(at(1).getTime());
  });
});

describe("sessions.attention on a host", () => {
  const ann = AiCallerSchema.parse({ id: "ann" });
  const bob = AiCallerSchema.parse({ id: "bob" });
  const dirs: string[] = [];
  const hosts: IHost[] = [];

  afterEach(async () => {
    await Promise.all(hosts.splice(0).map((host) => host.dispose()));
    for (const dir of dirs.splice(0)) {
      try {
        rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
      } catch {
      }
    }
  });

  test("lists the caller's sessions as restored, and hides them from another caller", async () => {
    const dir = mkdtempSync(join(tmpdir(), "host-attention-"));
    dirs.push(dir);
    const host = await createHost({
      plugins: [
        { id: "storage", module: "@agent-harness/plugin-storage/Storage", options: { url: `libsql:${dir.replaceAll("\\", "/")}/host.db` } },
        { id: "fake", module: "@agent-harness/plugin-providers/Fake", options: { replies: ["hello"] } },
        { id: "own", module: "@agent-harness/plugin-harnesses/AgentHarness" },
        { id: "router", module: "@agent-harness/plugin-harnesses/Router" },
      ] as never,
      agent: { model: "fake:scripted" },
    });
    hosts.push(host);
    const { session } = await host.createSession({ caller: ann });
    const mine = await host.listSessionAttention({ caller: ann });
    expect(mine.map((item) => item.sessionId)).toEqual([session.id]);
    expect(mine[0]).toMatchObject({ tier: AttentionTier.Idle });
    expect(await host.listSessionAttention({ caller: bob })).toEqual([]);
  });
});
