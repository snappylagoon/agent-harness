import { describe, expect, test } from "bun:test";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { ManualClock } from "@agent-harness/core/Clock";
import type { AiAgentConfig } from "@agent-harness/agent/records/AgentConfig";
import { SessionEventKind } from "@agent-harness/sessions/Events";
import { SeparatorKind, calendarDay, describeSeparator, separatorsFor } from "@agent-harness/sessions/Separators";
import type { IWorkspaceProbe, SeparatorFacts, WorkspaceFolderFact } from "@agent-harness/sessions/Separators";
import { LocalTraceStore } from "@agent-harness/sessions/Trace";
import { branchFromMessage } from "@agent-harness/sessions/services/SessionBranching";
import { generate } from "@agent-harness/sessions/services/SessionGeneration";
import { getTranscript } from "@agent-harness/sessions/services/SessionReads";
import { streamTurnTrace } from "@agent-harness/sessions/services/SessionTrace";
import { SessionRun } from "@agent-harness/sessions/services/Run";
import { delegatesOf } from "@agent-harness/sessions/services/SessionTurns";
import { createSessionEnv } from "@agent-harness/sessions/services/Support";
import { executeClaimed } from "@agent-harness/sessions/services/TurnExecute";
import { ScriptedGenerator, answer } from "../agent/EngineSupport";
import { fresh, seedSession } from "../db/support";
import { ann, sourceOf } from "./ServicesCSupport";

const at = (iso: string): Date => new Date(iso);
const facts = (model: string | null, reasoning: string | null, arrived: string): SeparatorFacts => ({ model, reasoning, arrivedAt: at(arrived) });
const NOON = "2026-02-11T12:00:00Z";

describe("separatorsFor", () => {
  const previous = facts("test:a", "high", NOON);
  test.each([
    ["the first turn has none", null, facts("test:a", "high", NOON), []],
    ["the same model, reasoning and day: none", previous, facts("test:a", "high", "2026-02-11T23:59:59Z"), []],
    [
      "another model",
      previous,
      facts("test:b", "high", NOON),
      [{ kind: SeparatorKind.SettingsChanged, model: { from: "test:a", to: "test:b" }, reasoning: null, harness: null }],
    ],
    [
      "another reasoning",
      previous,
      facts("test:a", "low", NOON),
      [{ kind: SeparatorKind.SettingsChanged, model: null, reasoning: { from: "high", to: "low" }, harness: null }],
    ],
    [
      "both in one separator",
      previous,
      facts("test:b", "low", NOON),
      [{ kind: SeparatorKind.SettingsChanged, model: { from: "test:a", to: "test:b" }, reasoning: { from: "high", to: "low" }, harness: null }],
    ],
    [
      "reasoning set where there was none",
      facts("test:a", null, NOON),
      facts("test:a", "high", NOON),
      [{ kind: SeparatorKind.SettingsChanged, model: null, reasoning: { from: null, to: "high" }, harness: null }],
    ],
    [
      "another harness only",
      { ...facts("test:a", "high", NOON), harness: "claude_code" },
      { ...facts("test:a", "high", NOON), harness: "agent_harness" },
      [{ kind: SeparatorKind.SettingsChanged, model: null, reasoning: null, harness: { from: "claude_code", to: "agent_harness" } }],
    ],
    [
      "a harness with no earlier record tells nothing",
      facts("test:a", "high", NOON),
      { ...facts("test:a", "high", NOON), harness: "agent_harness" },
      [],
    ],
    ["the next day", previous, facts("test:a", "high", "2026-02-12T08:00:00Z"), [{ kind: SeparatorKind.DayGap, fromDay: "2026-02-11", toDay: "2026-02-12", days: 1 }]],
    [
      "an hour across UTC midnight is the next day",
      facts("test:a", "high", "2026-02-11T23:30:00Z"),
      facts("test:a", "high", "2026-02-12T00:30:00Z"),
      [{ kind: SeparatorKind.DayGap, fromDay: "2026-02-11", toDay: "2026-02-12", days: 1 }],
    ],
    ["months apart", previous, facts("test:a", "high", "2026-05-12T09:00:00Z"), [{ kind: SeparatorKind.DayGap, fromDay: "2026-02-11", toDay: "2026-05-12", days: 90 }]],
    [
      "across a year",
      facts("test:a", "high", "2026-12-30T10:00:00Z"),
      facts("test:a", "high", "2027-01-02T10:00:00Z"),
      [{ kind: SeparatorKind.DayGap, fromDay: "2026-12-30", toDay: "2027-01-02", days: 3 }],
    ],
  ] as const)("%s", (_name, before, now, expected) => {
    expect(separatorsFor(before, now, null, "UTC")).toEqual(expected as never);
  });

  const day = (fromDay: string, toDay: string, days: number) => [{ kind: SeparatorKind.DayGap, fromDay, toDay, days }];
  test.each([
    ["Tokyo: 23:30 and 00:30 local, the same UTC day, are the next day", "Asia/Tokyo", "2026-02-11T14:30:00Z", "2026-02-11T15:30:00Z", day("2026-02-11", "2026-02-12", 1)],
    ["New York: 21:00 and 16:00 local across UTC midnight are one day", "America/New_York", "2026-02-11T21:00:00Z", "2026-02-12T02:00:00Z", []],
    ["New York: another local day inside one UTC day", "America/New_York", "2026-02-12T03:00:00Z", "2026-02-12T20:00:00Z", day("2026-02-11", "2026-02-12", 1)],
    ["Tokyo: across the new year", "Asia/Tokyo", "2026-12-31T14:59:00Z", "2026-12-31T15:00:00Z", day("2026-12-31", "2027-01-01", 1)],
    ["Tokyo: across a month end, three days", "Asia/Tokyo", "2026-02-27T10:00:00Z", "2026-03-02T10:00:00Z", day("2026-02-27", "2026-03-02", 3)],
    ["New York, spring forward (23 hours): still the next day", "America/New_York", "2026-03-08T04:30:00Z", "2026-03-09T03:30:00Z", day("2026-03-07", "2026-03-08", 1)],
    ["New York, fall back (25 hours, 00:30 to 23:30 local): the same day", "America/New_York", "2026-11-01T04:30:00Z", "2026-11-02T04:30:00Z", []],
  ] as const)("%s", (_name, zone, before, after, expected) => {
    expect(separatorsFor(facts("m", null, before), facts("m", null, after), null, zone)).toEqual(expected as never);
  });

  test("a branch comes first, then the day, then the settings", () => {
    const branch = { sessionId: "s1", timelineId: "t1", messageId: "m1" };
    const out = separatorsFor(previous, facts("test:b", "high", "2026-02-13T00:00:00Z"), branch, "UTC");
    expect(out.map((one) => one.kind)).toEqual([SeparatorKind.Branched, SeparatorKind.DayGap, SeparatorKind.SettingsChanged]);
  });

  test("a calendar day is the UTC day", () => {
    expect(calendarDay(at("2026-12-31T23:59:59.999Z"), "UTC")).toBe("2026-12-31");
    expect(calendarDay(at("2026-12-31T23:59:59.999Z"), "Asia/Tokyo")).toBe("2027-01-01");
    expect(describeSeparator({ kind: SeparatorKind.DayGap, fromDay: "2026-02-11", toDay: "2026-05-12", days: 90 })).toBe("90 days later: 2026-02-11 to 2026-05-12");
  });
});

const withFolders = (folders: readonly WorkspaceFolderFact[] | null): SeparatorFacts => ({ ...facts("test:a", "high", NOON), folders });
const repoA = { path: "C:\\work\\a", branch: "main" };

describe("separatorsFor, folders and branches", () => {
  test.each([
    ["nothing changed", withFolders([repoA]), withFolders([{ path: "c:/work/a/", branch: "main" }]), []],
    ["a branch moved (a path spelled another way is the same folder)", withFolders([repoA]), withFolders([{ path: "c:/work/a", branch: "dev" }]), [{ kind: SeparatorKind.BranchChanged, path: "c:/work/a", from: "main", to: "dev" }]],
    ["a detached head", withFolders([repoA]), withFolders([{ ...repoA, branch: null }]), [{ kind: SeparatorKind.BranchChanged, path: repoA.path, from: "main", to: null }]],
    ["a folder added", withFolders([repoA]), withFolders([repoA, { path: "/b", branch: "dev" }]), [{ kind: SeparatorKind.FolderAdded, path: "/b", branch: "dev" }]],
    ["a folder removed tells nothing", withFolders([repoA, { path: "/b", branch: "dev" }]), withFolders([repoA]), []],
    ["the previous turn had no record", withFolders(null), withFolders([repoA]), []],
    ["the probe could not read", withFolders([repoA]), withFolders(null), []],
  ] as const)("%s", (_name, before, now, expected) => {
    expect(separatorsFor(before, now, null, "UTC")).toEqual(expected as never);
  });

  test("the first turn has none, and describeSeparator says both", () => {
    expect(separatorsFor(null, withFolders([repoA]), null, "UTC")).toEqual([]);
    expect(describeSeparator({ kind: SeparatorKind.FolderAdded, path: "/b", branch: null })).toBe("folder added: /b (branch none)");
    expect(describeSeparator({ kind: SeparatorKind.BranchChanged, path: "/b", from: "main", to: "dev" })).toBe("branch changed in /b: main to dev");
  });
});

const model = (name: string, reasoning?: string): AiAgentConfig => ({ generation: { text: { model: name, ...(reasoning === undefined ? {} : { reasoning }) } } }) as AiAgentConfig;

async function world(timeZone = "UTC", workspaceProbe: IWorkspaceProbe | null = null) {
  const made = fresh();
  const seeded = await seedSession(made.uow, { ownerId: "ann" });
  await made.uow.commit();
  const generator = new ScriptedGenerator(answer("one"), answer("two"), answer("three"), answer("four"));
  const trace = { store: new LocalTraceStore(mkdtempSync(join(tmpdir(), "separators-"))), flushSeconds: 0 };
  const clock = new ManualClock(made.clock.now(), timeZone);
  const env = createSessionEnv({ uow: made.uow, clock, agents: sourceOf(generator, { clock }), heartbeatSeconds: 0, trace, workspaceProbe });
  const send = async (sessionId: string, settings: AiAgentConfig | null = null): Promise<string> => {
    let turnId = "";
    for await (const item of generate(env, { caller: ann, sessionId, message: "hello", settings })) {
      if (typeof item === "object" && item !== null && "turn" in item) {
        turnId = (item as { turn: { id: string } }).turn.id;
      }
    }
    return turnId;
  };
  const separators = async (sessionId: string) => (await getTranscript(env, { caller: ann, sessionId })).items.map((item) => item.separators);
  const traced = async (sessionId: string, turnId: string) => {
    const lines = [];
    for await (const line of streamTurnTrace(env, { caller: ann, sessionId, turnId, includeDeltas: false })) {
      lines.push(line.e);
    }
    return lines;
  };
  return { ...made, clock, ...seeded, env, generator, send, separators, traced };
}

describe("a turn's separators in a running session", () => {
  test("a changed model and reasoning, a day gap: stored on the turn, told in its trace once, absent when nothing changed", async () => {
    const w = await world();
    const id = w.session.id;
    await w.send(id, model("test:a", "high"));
    await w.send(id, model("test:a", "high"));
    w.clock.advance(3 * 86_400);
    const third = await w.send(id, model("test:b", "low"));
    expect(await w.separators(id)).toEqual([
      [],
      [],
      [
        { kind: SeparatorKind.DayGap, fromDay: "2026-01-01", toDay: "2026-01-04", days: 3 },
        { kind: SeparatorKind.SettingsChanged, model: { from: "test:a", to: "test:b" }, reasoning: { from: "high", to: "low" }, harness: null },
      ],
    ]);
    const told = (await w.traced(id, third)).filter((e) => e["kind"] === SessionEventKind.TurnSeparator);
    expect(told.map((e) => (e["separator"] as { kind: string }).kind)).toEqual([SeparatorKind.DayGap, SeparatorKind.SettingsChanged]);
  });

  test("folders are recorded on each turn; a moved branch and a new folder are told at the next turn, once, and a probe that fails tells nothing", async () => {
    const answers: (readonly WorkspaceFolderFact[] | null)[] = [
      [{ path: "/a", branch: "main" }],
      [{ path: "/a", branch: "main" }],
      [{ path: "/a", branch: "dev" }, { path: "/b", branch: "main" }],
      null,
    ];
    const w = await world("UTC", { folders: async () => answers.shift() ?? null });
    const id = w.session.id;
    for (let turn = 0; turn < 4; turn += 1) {
      await w.send(id, model("test:a"));
    }
    expect(await w.separators(id)).toEqual([
      [],
      [],
      [
        { kind: SeparatorKind.BranchChanged, path: "/a", from: "main", to: "dev" },
        { kind: SeparatorKind.FolderAdded, path: "/b", branch: "main" },
      ],
      [],
    ]);
  });

  test("a turn run again (a retry, a takeover) keeps its separators and tells nothing twice", async () => {
    const w = await world();
    const id = w.session.id;
    await w.send(id, model("test:a"));
    const second = await w.send(id, model("test:b"));
    const turn = (await w.env.uow.turns.get(second))!;
    turn.state = "running";
    turn.claimedBy = "inline";
    turn.endedAt = null;
    await w.env.uow.turns.save(turn);
    await w.env.uow.commit();
    const session = (await w.env.uow.sessions.get(id))!;
    const timeline = (await w.env.uow.timelines.get(session.activeTimelineId as string))!;
    const again = new SessionRun<void>(async function* () {});
    for await (const _item of executeClaimed(w.env, session, timeline, turn, { run: again, delegates: delegatesOf })) {
    }
    const told = (await w.traced(id, second)).filter((e) => e["kind"] === SessionEventKind.TurnSeparator);
    expect(told).toHaveLength(1);
    expect((await w.separators(id))[1]).toEqual([{ kind: SeparatorKind.SettingsChanged, model: { from: "test:a", to: "test:b" }, reasoning: null, harness: null }]);
  });

  test("the day is the clock's local one: 21:00 and 01:00 in Tokyo are the next day, though one UTC day", async () => {
    const w = await world("Asia/Tokyo");
    const id = w.session.id;
    await w.send(id, model("test:a"));
    w.clock.advance(4 * 3600);
    await w.send(id, model("test:a"));
    expect(await w.separators(id)).toEqual([[], [{ kind: SeparatorKind.DayGap, fromDay: "2026-01-01", toDay: "2026-01-02", days: 1 }]]);
  });

  test("a separator is not a message: no model call saw one, and the turn's tokens and messages are the conversation's", async () => {
    const w = await world();
    const id = w.session.id;
    await w.send(id, model("test:a"));
    w.clock.advance(2 * 86_400);
    await w.send(id, model("test:b"));
    const seen = JSON.stringify(w.generator.requests);
    expect(seen).not.toMatch(/day_gap|settings_changed|Model changed|days later/);
    const items = (await getTranscript(w.env, { caller: ann, sessionId: id })).items;
    expect(items[1]!.messages.map((entry) => entry.message.role.value)).toEqual(["user", "step", "assistant", "step"]);
  });

  test("branching a session: its first turn of its own says where from, once", async () => {
    const w = await world();
    const id = w.session.id;
    await w.send(id, model("test:a"));
    const transcript = await getTranscript(w.env, { caller: ann, sessionId: id });
    const answerId = transcript.items[0]!.messages.findLast((entry) => entry.message.role.value === "assistant")!.id;
    const branch = await branchFromMessage(w.env, { caller: ann, sessionId: id, messageId: answerId });
    await w.env.uow.commit();
    expect(await w.separators(branch.session.id)).toEqual([[]]);
    const own = await w.send(branch.session.id, model("test:a"));
    await w.send(branch.session.id, model("test:a"));
    expect(await w.separators(branch.session.id)).toEqual([
      [],
      [{ kind: SeparatorKind.Branched, sessionId: id, timelineId: transcript.timeline.id, messageId: answerId }],
      [],
    ]);
    const told = (await w.traced(branch.session.id, own)).filter((e) => e["kind"] === SessionEventKind.TurnSeparator);
    expect(told).toHaveLength(1);
  });
});
