import { describe, expect, test } from "bun:test";

import {
  FORCE_FLAG, GuardEventKind as E, GuardState as S, POLL_MS, RefusalReason, SCANNING, holdsTurns, parseGuardOptions, proceed, runGuard, stepGuard,
} from "../../apps/agent-harness-app/scripts/RebuildGuard";
import type { GuardEvent, GuardPorts, GuardStatus, LiveTurn } from "../../apps/agent-harness-app/scripts/RebuildGuard";

const turn = (id: string): LiveTurn => ({ id, sessionId: `session-${id}-0000`, title: `Chat ${id}`, state: "running", harness: "claude", model: "opus", startedAt: 0 });
const T = [turn("a")];
const blocked: GuardStatus = { state: S.Blocked, turns: T };
const waiting: GuardStatus = { state: S.Waiting, turns: T, until: 1000 };
const unknown: GuardStatus = { state: S.Unknown, why: "locked" };

describe("the guard's transitions", () => {
  test.each<[string, GuardStatus, GuardEvent, GuardStatus["state"]]>([
    ["no turn is clear", SCANNING, { kind: E.Scanned, turns: [] }, S.Clear],
    ["turns block", SCANNING, { kind: E.Scanned, turns: T }, S.Blocked],
    ["an unreadable list is unknown, not clear", SCANNING, { kind: E.ScanFailed, why: "x" }, S.Unknown],
    ["force from blocked", blocked, { kind: E.Force }, S.Forced],
    ["wait from blocked", blocked, { kind: E.Wait, until: 5 }, S.Waiting],
    ["declined from blocked", blocked, { kind: E.Declined }, S.Canceled],
    ["nobody to ask from blocked", blocked, { kind: E.NoOneToAsk }, S.Refused],
    ["the turns end while waiting", waiting, { kind: E.Tick, turns: [], now: 10 }, S.Clear],
    ["still running in time", waiting, { kind: E.Tick, turns: T, now: 999 }, S.Waiting],
    ["still running out of time", waiting, { kind: E.Tick, turns: T, now: 1000 }, S.Refused],
    ["force while waiting", waiting, { kind: E.Force }, S.Forced],
    ["force from unknown", unknown, { kind: E.Force }, S.Forced],
    ["nobody to ask from unknown", unknown, { kind: E.NoOneToAsk }, S.Refused],
    ["wait does not fit unknown", unknown, { kind: E.Wait, until: 5 }, S.Unknown],
    ["a scan after the answer is stale", blocked, { kind: E.Scanned, turns: [] }, S.Blocked],
  ])("%s", (_name, from, event, to) => {
    expect(stepGuard(from, event).state).toBe(to);
  });

  test.each<[GuardStatus]>([[{ state: S.Clear }], [{ state: S.Forced, turns: T }], [{ state: S.Canceled, turns: T }], [{ state: S.Refused, reason: RefusalReason.WaitTimeout, turns: T, why: "" }]])(
    "an end state ignores every later event: %p",
    (end) => {
      for (const event of [{ kind: E.Force }, { kind: E.Declined }, { kind: E.Tick, turns: [], now: 0 }, { kind: E.Scanned, turns: [] }] as GuardEvent[]) expect(stepGuard(end, event)).toBe(end);
    },
  );

  test("only clear and forced let the caller stop the app", () => {
    expect([SCANNING, { state: S.Clear }, blocked, waiting, unknown, { state: S.Forced, turns: T }, { state: S.Canceled, turns: T }].map(proceed)).toEqual([false, true, false, false, false, true, false]);
  });
});

/** Ports with a clock that moves only when the guard sleeps, and the turns the test hands out one read at a time. */
function world(reads: (readonly LiveTurn[] | Error)[], answers: (string | null)[] = [], extra: Partial<GuardPorts> = {}) {
  let clock = 0;
  let at = 0;
  const lines: string[] = [];
  const asked: string[] = [];
  const ports: GuardPorts = {
    engineAlive: () => true,
    readTurns: () => {
      const read = reads[Math.min(at++, reads.length - 1)]!;
      if (read instanceof Error) throw read;
      return read;
    },
    ask: async (question) => (asked.push(question), answers.shift() ?? null),
    sleep: async (ms) => void (clock += ms),
    now: () => clock,
    log: (line) => void lines.push(line),
    ...extra,
  };
  return { ports, lines, asked, reads: () => at };
}
const options = (over: Partial<Parameters<typeof runGuard>[0]> = {}) => ({ force: false, waitMs: null, interactive: false, ...over });

describe("the guard run", () => {
  test("no running turn goes on without a word", async () => {
    const w = world([[]]);
    expect((await runGuard(options(), w.ports)).state).toBe(S.Clear);
    expect(w.lines).toEqual([]);
  });

  test("a non-interactive run with turns fails and names the force flag and the turns", async () => {
    const w = world([T]);
    const end = await runGuard(options(), w.ports);
    expect(end).toMatchObject({ state: S.Refused, reason: RefusalReason.NonInteractive });
    expect(w.asked).toEqual([]);
    expect(w.lines.join("\n")).toContain(FORCE_FLAG);
    expect(w.lines.join("\n")).toContain("Chat a");
  });

  test("force goes on and says what it stops", async () => {
    const w = world([T]);
    const end = await runGuard(options({ force: true }), w.ports);
    expect(proceed(end)).toBe(true);
    expect(w.lines.join("\n")).toContain("Chat a");
    expect(w.lines.join("\n")).toContain("stopping the app and 1 running turn");
  });

  test.each([
    ["w", S.Clear],
    ["f", S.Forced],
    ["c", S.Canceled],
    ["", S.Canceled],
    [null, S.Canceled],
  ])("an interactive answer %p ends %s", async (answer, state) => {
    const w = world([T, []], [answer]);
    expect((await runGuard(options({ interactive: true }), w.ports)).state).toBe(state);
    expect(w.asked).toHaveLength(1);
  });

  test("waiting ends clear when the turns end, and sleeps between reads", async () => {
    const w = world([T, T, []]);
    const end = await runGuard(options({ waitMs: 60 * POLL_MS }), w.ports);
    expect(end.state).toBe(S.Clear);
    expect(w.reads()).toBe(3);
  });

  test("waiting that runs out refuses with the wait flag in the message", async () => {
    const w = world([T]);
    const end = await runGuard(options({ waitMs: 3 * POLL_MS }), w.ports);
    expect(end).toMatchObject({ state: S.Refused, reason: RefusalReason.WaitTimeout });
    expect(w.lines.join("\n")).toContain("--wait-for-turns");
  });

  test("a cancel while waiting stops the wait and nothing is stopped", async () => {
    let polls = 0;
    const w = world([T], [], { canceled: () => ++polls > 1 });
    expect((await runGuard(options({ waitMs: 60 * POLL_MS }), w.ports)).state).toBe(S.Canceled);
  });

  test("a force asked while waiting goes on", async () => {
    let polls = 0;
    const w = world([T], [], { forced: () => ++polls > 1 });
    expect((await runGuard(options({ waitMs: 60 * POLL_MS }), w.ports)).state).toBe(S.Forced);
  });

  test("a read that fails while waiting is tried again", async () => {
    const w = world([T, new Error("busy"), []]);
    expect((await runGuard(options({ waitMs: 60 * POLL_MS }), w.ports)).state).toBe(S.Clear);
  });

  test("turns that cannot be listed are not taken for none: non-interactive refuses, force goes on", async () => {
    const refused = await runGuard(options(), world([new Error("locked")]).ports);
    expect(refused).toMatchObject({ state: S.Refused, reason: RefusalReason.Unreadable });
    expect((await runGuard(options({ force: true }), world([new Error("locked")]).ports)).state).toBe(S.Forced);
  });

  test("a leftover row with no engine alive is not a running turn", async () => {
    const w = world([T], [], { engineAlive: () => false });
    expect((await runGuard(options(), w.ports)).state).toBe(S.Clear);
  });
});

describe("the options", () => {
  test.each([
    [[FORCE_FLAG], {}, true, null],
    [[], { AGENT_HARNESS_FORCE_STOP_TURNS: "1" }, true, null],
    [[], {}, false, null],
    [["--wait-for-turns"], {}, false, 30 * 60_000],
    [[], { AGENT_HARNESS_WAIT_FOR_TURNS: "5" }, false, 300_000],
    [["--wait-for-turns=abc"], {}, false, null],
  ])("%p %p", (argv, env, force, waitMs) => {
    expect(parseGuardOptions(argv, env, false)).toEqual({ force, waitMs, interactive: false });
  });

  test("only a process that can hold an engine counts as alive", () => {
    const one = (name: string) => ({ id: 1, name, path: null, command: null });
    expect(holdsTurns([one("node.exe")])).toBe(false);
    expect(holdsTurns([one("Agent-Harness-API.exe")])).toBe(true);
  });
});

describe("reading the live turns", () => {
  test("lists running, tool-waiting and approval-waiting turns and no ended one, from a real file", async () => {
    const { Database } = await import("bun:sqlite");
    const { mkdtempSync, rmSync } = await import("node:fs");
    const { tmpdir } = await import("node:os");
    const { join } = await import("node:path");
    const { readLiveTurns } = await import("../../apps/agent-harness-app/scripts/RebuildGuard");
    const dir = mkdtempSync(join(tmpdir(), "guard-turns-"));
    try {
      expect(readLiveTurns(dir, (file) => new Database(file, { readonly: true }))).toEqual([]);
      const db = new Database(join(dir, "agent.db"));
      db.run("create table sessions (id text primary key, title text)");
      db.run("create table session_turns (id text primary key, session_id text, state text, harness text, model text, started_at integer)");
      db.run("insert into sessions values ('s1', 'Fix the build')");
      for (const [id, state] of [["t1", "running"], ["t2", "awaiting_tool"], ["t3", "awaiting_approval"], ["t4", "final_answer"], ["t5", "awaiting_input"], ["t6", "pending"], ["t7", "failed"]] as [string, string][]) {
        db.run("insert into session_turns values (?, 's1', ?, 'claude', 'opus', 5)", [id!, state!]);
      }
      db.close();
      const turns = readLiveTurns(dir, (file) => new Database(file, { readonly: true }));
      expect(turns.map((one) => one.id)).toEqual(["t1", "t2", "t3"]);
      expect(turns[0]).toMatchObject({ title: "Fix the build", sessionId: "s1", harness: "claude" });
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
