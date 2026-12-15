import { describe, expect, test } from "bun:test";

import { groupSessions, matchesQuery, ownerLabel } from "@agent-harness/app/features/sidebar/Grouping";
import type { SessionRow } from "@agent-harness/app/features/sidebar/Grouping";
import { formatShort } from "@agent-harness/app/lib/Format";

// The sidebar's session list as data: the filter, the two groups, the order, the short time.

const NOW = Date.parse("2026-05-10T12:00:00Z");
const ago = (seconds: number): string => new Date(NOW - seconds * 1000).toISOString();
const row = (id: string, title: string | null, secondsAgo: number, agentRef = "assistant", model?: string, state = "active"): SessionRow => ({ id, title, agentRef, state, updatedAt: ago(secondsAgo), labels: model === undefined ? {} : { model } });

describe("groupSessions", () => {
  const rows = [row("a", "Alpha", 300), row("b", "Beta", 60), row("c", "Gamma", 3600), row("d", "Delta", 10), row("e", "Old", 5, "assistant", undefined, "closed"), row("f", "Older", 50, "assistant", undefined, "closed"), row("g", "Waiting", 20, "assistant", undefined, "suspended")];

  test.each([
    ["no approval and no query: one flat list, newest first, the archived left out", new Set<string>(), "", "live", [], ["d", "g", "b", "a", "c"]],
    ["an approval moves a session up, each part newest first", new Set(["c", "a"]), "", "live", ["a", "c"], ["d", "g", "b"]],
    ["the query filters both parts", new Set(["c"]), "gamma delta", "live", [], []],
    ["the query keeps a waiting match first", new Set(["c"]), "gamma", "live", ["c"], []],
    ["nothing matches", new Set(["c"]), "zzz", "live", [], []],
    ["the archived view lists only the archived, newest first, with no attention part", new Set(["e"]), "", "archived", [], ["e", "f"]],
    ["the archived view filters by the query", new Set<string>(), "older", "archived", [], ["f"]],
  ] as [string, Set<string>, string, "live" | "archived", string[], string[]][])("%s", (_name, waiting, query, view, attention, rest) => {
    const groups = groupSessions(rows, waiting, query, view);
    expect(groups.attention.map((item) => item.id)).toEqual(attention);
    expect(groups.rest.map((item) => item.id)).toEqual(rest);
  });
});

describe("matchesQuery", () => {
  const item = row("session-7", "Budget review", 5, "agent-harness", "demo:fast");

  test.each([
    ["", true],
    ["budget", true],
    ["REVIEW budget", true],
    ["demo:fast", true],
    ["atlas", true],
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
  const owned = (ownerId: string | null | undefined): SessionRow => ({ ...row("s", "Shared", 5), ...(ownerId === undefined ? {} : { ownerId }) });

  test.each([
    ["your own session shows no owner", owned("me"), "me", null],
    ["a team member's session shows a short owner id", owned("alice-the-reviewer-01"), "me", "alice-the-re"],
    ["an owner the list does not say shows nothing", owned(undefined), "me", null],
    ["before the host says who you are, nothing shows", owned("alice"), null, null],
  ] as [string, SessionRow, string | null, string | null][])("%s", (_name, item, me, expected) => {
    expect(ownerLabel(item, me)).toBe(expected);
  });
});
