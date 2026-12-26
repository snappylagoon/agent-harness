import { describe, expect, test } from "bun:test";

import { AttentionTier } from "@agent-harness/client-sdk";
import { SortMode, groupSessions, matchesQuery, ownerLabel, rowTierLabel } from "@agent-harness/app/features/sidebar/Grouping";
import type { AttentionItem, SessionRow } from "@agent-harness/app/features/sidebar/Grouping";
import { formatShort } from "@agent-harness/app/lib/Format";


const NOW = Date.parse("2026-05-10T12:00:00Z");
const ago = (seconds: number): string => new Date(NOW - seconds * 1000).toISOString();
const row = (id: string, title: string | null, secondsAgo: number, agentRef = "assistant", model?: string, state = "active"): SessionRow => ({ id, title, agentRef, state, updatedAt: ago(secondsAgo), labels: model === undefined ? {} : { model } });

describe("groupSessions", () => {
  const rows = [row("a", "Alpha", 300), row("b", "Beta", 60), row("c", "Gamma", 3600), row("d", "Delta", 10), row("e", "Old", 5, "assistant", undefined, "closed"), row("f", "Older", 50, "assistant", undefined, "closed"), row("g", "Waiting", 20, "assistant", undefined, "suspended")];

  test.each([
    ["no approval and no query: one flat list, newest first, the archived left out", new Set<string>(), "", [], ["d", "g", "b", "a", "c"]],
    ["an approval moves a session up, each part newest first", new Set(["c", "a"]), "", ["a", "c"], ["d", "g", "b"]],
    ["the query filters both parts", new Set(["c"]), "gamma delta", [], []],
    ["the query keeps a waiting match first", new Set(["c"]), "gamma", ["c"], []],
    ["nothing matches", new Set(["c"]), "zzz", [], []],
    ["an archived session is never listed, even when it matches", new Set(["e"]), "older", [], []],
  ] as [string, Set<string>, string, string[], string[]][])("%s", (_name, waiting, query, attention, rest) => {
    const groups = groupSessions(rows, waiting, query);
    expect(groups.attention.map((item) => item.id)).toEqual(attention);
    expect(groups.rest.map((item) => item.id)).toEqual(rest);
  });

  test.each([
    ["pinned sessions leave rest in the sorted order", new Set<string>(), "", new Set(["a", "d"]), [], ["d", "a"], ["g", "b", "c"]],
    ["an approval takes priority over a pin and appears once", new Set(["a"]), "", new Set(["a", "c"]), ["a"], ["c"], ["d", "g", "b"]],
    ["the query filters the pinned part too", new Set<string>(), "gamma", new Set(["a", "c"]), [], ["c"], []],
    ["an archived pinned session is never listed, even when it matches", new Set(["e"]), "older", new Set(["e", "f"]), [], [], []],
  ] as [string, Set<string>, string, Set<string>, string[], string[], string[]][])("%s", (_name, waiting, query, pinned, attention, pinnedIds, rest) => {
    const groups = groupSessions(rows, waiting, query, { pinned });
    expect(groups.attention.map((item) => item.id)).toEqual(attention);
    expect(groups.pinned.map((item) => item.id)).toEqual(pinnedIds);
    expect(groups.rest.map((item) => item.id)).toEqual(rest);
  });
});

describe("groupSessions with Smart sort", () => {
  const item = (sessionId: string, tier: AttentionTier, secondsAgo: number, restored = false): AttentionItem => ({ sessionId, tier, stampedAt: ago(0), lastActivityAt: ago(secondsAgo), restored });
  const rows = [row("a", "Alpha", 10), row("b", "Beta", 20), row("c", "Gamma", 30), row("d", "Delta", 40), row("e", "Epsilon", 50), row("f", "Zeta", 5), row("g", "Eta", 60)];
  const tiers = new Map([
    item("a", AttentionTier.Idle, 100),
    item("b", AttentionTier.NeedsInput, 500),
    item("c", AttentionTier.Working, 50),
    item("d", AttentionTier.Working, 20),
    item("e", AttentionTier.RecentlyDone, 900),
    item("g", AttentionTier.Stale, 10),
  ].map((one) => [one.sessionId, one] as const));

  test.each([
    ["tier order, the newest activity first inside a tier, a row with no tier last", SortMode.Smart, new Set<string>(), [], ["b", "e", "d", "c", "g", "a", "f"]],
    ["approvals stay first, then the tier order", SortMode.Smart, new Set(["a"]), ["a"], ["b", "e", "d", "c", "g", "f"]],
    ["Recent keeps the order of the update time", SortMode.Recent, new Set<string>(), [], ["f", "a", "b", "c", "d", "e", "g"]],
  ] as [string, SortMode, Set<string>, string[], string[]][])("%s", (_name, sort, waiting, attention, rest) => {
    const groups = groupSessions(rows, waiting, "", { sort, tiers });
    expect(groups.attention.map((one) => one.id)).toEqual(attention);
    expect(groups.rest.map((one) => one.id)).toEqual(rest);
  });

  test("Smart sort also applies within pinned sessions", () => {
    const groups = groupSessions(rows, new Set(), "", { sort: SortMode.Smart, tiers, pinned: new Set(["a", "b"]) });
    expect(groups.pinned.map((one) => one.id)).toEqual(["b", "a"]);
  });

  test("Smart without tiers yet keeps the Recent order", () => {
    expect(groupSessions(rows, new Set(), "", { sort: SortMode.Smart }).rest.map((one) => one.id)).toEqual(["f", "a", "b", "c", "d", "e", "g"]);
  });

  test.each([
    [item("a", AttentionTier.Working, 5), "Working"],
    [item("a", AttentionTier.NeedsInput, 5, true), "Needs input · Unconfirmed"],
    [item("a", AttentionTier.Stale, 5, true), "Stale · Unconfirmed"],
  ] as [AttentionItem, string][])("the tier label of %#", (one, label) => {
    expect(rowTierLabel(one)).toBe(label);
  });
});

describe("matchesQuery", () => {
  const item = row("session-7", "Budget review", 5, "example-project", "demo:fast");

  test.each([
    ["", true],
    ["budget", true],
    ["REVIEW budget", true],
    ["demo:fast", true],
    ["example", true],
    ["session-7", true],
    ["budget travel", false],
  ])("%j gives %p", (query, fits) => {
    expect(matchesQuery(item, query)).toBe(fits);
  });

  test("an untitled session is found as such", () => {
    expect(matchesQuery(row("x", null, 1), "untitled")).toBe(true);
  });
});

describe("formatShort", () => {
  test.each([
    [ago(5), "now"],
    [ago(60 * 5), "5m"],
    [ago(3600), "1h"],
    [ago(3600 * 19), "19h"],
    [ago(86_400), "1d"],
    [ago(86_400 * 14), "2w"],
    [ago(86_400 * 90), "3mo"],
    [ago(86_400 * 800), "2y"],
    [ago(-60), "now"],
    ["not a date", "-"],
  ])("%s reads %s", (iso, text) => {
    expect(formatShort(iso, NOW)).toBe(text);
  });
});

describe("ownerLabel", () => {
  const owned = (ownerId: string | undefined): SessionRow => ({ ...row("s", "Shared", 5), ...(ownerId === undefined ? {} : { ownerId }) });

  test.each([
    ["your own session shows no owner", owned("me"), "me", null],
    ["a team member's session shows a short owner id", owned("alice-the-reviewer-01"), "me", "alice-the-re"],
    ["an owner the list does not say shows nothing", owned(undefined), "me", null],
    ["before the host says who you are, nothing shows", owned("alice"), null, null],
  ] as [string, SessionRow, string | null, string | null][])("%s", (_name, item, me, expected) => {
    expect(ownerLabel(item, me)).toBe(expected);
  });
});
