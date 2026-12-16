import { describe, expect, test } from "bun:test";

import {
  ATTENTION_DECAY_SECONDS,
  ATTENTION_STAMP_MIN_SECONDS,
  AttentionTier,
  ATTENTION_TIER_ORDER,
  attentionTier,
  compareAttention,
  stampNext,
} from "@agent-harness/protocol/AttentionTier";
import { STALE_LIMIT_SECONDS, WireTurnState } from "@agent-harness/protocol/DelegateState";

const NOW = new Date("2026-01-01T12:00:00.000Z");
const at = (secondsAgo: number): Date => new Date(NOW.getTime() - secondsAgo * 1000);
const base = { pendingApprovals: 0, endedAt: null, viewedAt: null, lastActivityAt: at(1), restored: false, now: NOW } as const;
const ended = { endedAt: at(60), lastActivityAt: at(60) } as const;

describe("attentionTier", () => {
  test.each([
    { name: "no turn", input: { ...base, turnState: null }, tier: AttentionTier.Idle },
    { name: "pending", input: { ...base, turnState: WireTurnState.Pending }, tier: AttentionTier.Working },
    { name: "running", input: { ...base, turnState: WireTurnState.Running }, tier: AttentionTier.Working },
    { name: "awaiting_tool", input: { ...base, turnState: WireTurnState.AwaitingTool }, tier: AttentionTier.Working },
    { name: "awaiting_approval", input: { ...base, turnState: WireTurnState.AwaitingApproval }, tier: AttentionTier.NeedsInput },
    { name: "awaiting_input", input: { ...base, turnState: WireTurnState.AwaitingInput }, tier: AttentionTier.NeedsInput },
    { name: "pending approval beats running", input: { ...base, turnState: WireTurnState.Running, pendingApprovals: 1 }, tier: AttentionTier.NeedsInput },
    { name: "quiet running turn", input: { ...base, turnState: WireTurnState.Running, lastActivityAt: at(STALE_LIMIT_SECONDS + 1) }, tier: AttentionTier.Stale },
    { name: "final answer unseen", input: { ...base, ...ended, turnState: WireTurnState.FinalAnswer }, tier: AttentionTier.RecentlyDone },
    { name: "final answer seen", input: { ...base, ...ended, turnState: WireTurnState.FinalAnswer, viewedAt: at(30) }, tier: AttentionTier.Idle },
    { name: "final answer ended before the viewer looked", input: { ...base, ...ended, turnState: WireTurnState.FinalAnswer, viewedAt: at(60) }, tier: AttentionTier.Idle },
    { name: "final answer unseen but old", input: { ...base, endedAt: at(ATTENTION_DECAY_SECONDS), lastActivityAt: at(ATTENTION_DECAY_SECONDS), turnState: WireTurnState.FinalAnswer }, tier: AttentionTier.Idle },
    { name: "failed", input: { ...base, ...ended, turnState: WireTurnState.Failed }, tier: AttentionTier.Idle },
    { name: "exhausted", input: { ...base, ...ended, turnState: WireTurnState.Exhausted }, tier: AttentionTier.Idle },
    { name: "timed_out", input: { ...base, ...ended, turnState: WireTurnState.TimedOut }, tier: AttentionTier.Idle },
    { name: "canceled", input: { ...base, ...ended, turnState: WireTurnState.Canceled }, tier: AttentionTier.Idle },
  ])("$name is $tier", ({ input, tier }) => {
    expect(attentionTier(input)).toBe(tier);
  });

  test.each([
    { quiet: ATTENTION_DECAY_SECONDS - 1, tier: AttentionTier.NeedsInput },
    { quiet: ATTENTION_DECAY_SECONDS, tier: AttentionTier.Stale },
    { quiet: ATTENTION_DECAY_SECONDS + 1, tier: AttentionTier.Stale },
  ])("a restored row waiting for input, quiet for $quiet s, is $tier", ({ quiet, tier }) => {
    const input = { ...base, turnState: WireTurnState.AwaitingInput, lastActivityAt: at(quiet), restored: true };
    expect(attentionTier(input)).toBe(tier);
  });

  test.each([
    { name: "restored and old", restored: true, tier: AttentionTier.Stale },
    { name: "confirmed and old", restored: false, tier: AttentionTier.NeedsInput },
  ])("$name", ({ restored, tier }) => {
    const input = { ...base, turnState: WireTurnState.AwaitingInput, lastActivityAt: at(ATTENTION_DECAY_SECONDS * 2), restored };
    expect(attentionTier(input)).toBe(tier);
  });

  test("moments may be ISO strings", () => {
    const input = { ...base, ...ended, turnState: WireTurnState.FinalAnswer, endedAt: at(60).toISOString(), now: NOW.toISOString() };
    expect(attentionTier(input)).toBe(AttentionTier.RecentlyDone);
  });
});

describe("compareAttention", () => {
  test("sorts by tier, then newest activity, then id", () => {
    const row = (id: string, tier: AttentionTier, secondsAgo: number) => ({ id, tier, lastActivityAt: at(secondsAgo) });
    const rows = [
      row("e", AttentionTier.Idle, 1),
      row("c", AttentionTier.Working, 5),
      row("b2", AttentionTier.RecentlyDone, 9),
      row("b1", AttentionTier.RecentlyDone, 9),
      row("b0", AttentionTier.RecentlyDone, 2),
      row("a", AttentionTier.NeedsInput, 100),
      row("d", AttentionTier.Stale, 1),
    ];
    expect([...rows].sort(compareAttention).map((r) => r.id)).toEqual(["a", "b0", "b1", "b2", "c", "d", "e"]);
  });

  test("the order lists every tier once", () => {
    expect([...ATTENTION_TIER_ORDER].sort()).toEqual(Object.values(AttentionTier).sort());
  });
});

describe("stampNext", () => {
  const prev = { tier: AttentionTier.Working, stampedAt: at(0) };
  const later = (seconds: number): Date => new Date(NOW.getTime() + seconds * 1000);
  test.each([
    { name: "null prev", prev: null, tier: AttentionTier.Working, seconds: 0, keeps: false },
    { name: "same tier at 9 s", prev, tier: AttentionTier.Working, seconds: ATTENTION_STAMP_MIN_SECONDS - 1, keeps: true },
    { name: "same tier at 10 s", prev, tier: AttentionTier.Working, seconds: ATTENTION_STAMP_MIN_SECONDS, keeps: false },
    { name: "changed tier at 1 s", prev, tier: AttentionTier.Idle, seconds: 1, keeps: false },
  ])("$name", ({ prev: p, tier, seconds, keeps }) => {
    const next = stampNext(p, tier, later(seconds));
    expect(next.tier).toBe(tier);
    expect(next === p).toBe(keeps);
    if (!keeps) {
      expect(next.stampedAt).toEqual(later(seconds));
    }
  });
});
