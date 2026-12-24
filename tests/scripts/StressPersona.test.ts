import { expect, test } from "bun:test";

import {
  DEFAULT_PERSONA_OPTIONS,
  INITIAL_SNAPSHOT,
  ORCH_ANSWERER_POLLS,
  PersonaCommandKind,
  PersonaEventKind,
  PersonaName,
  PersonaState,
  StopReason,
  drawMs,
  parsePersonaTable,
  personaRng,
  runPersona,
  stepPersona,
} from "../../scripts/stress/Persona";
import type { PersonaEvent, PersonaSnapshot } from "../../scripts/stress/Persona";
import type { Driver } from "../../scripts/stress/Driver";
import { parseArgs, personaRowsOf } from "../../scripts/stress/Stress";

const c = { failures: 0, cycles: 0 };
const sent = (turnId: string | null): PersonaEvent => ({ kind: PersonaEventKind.Sent, turnId });
const opts = { ...DEFAULT_PERSONA_OPTIONS, spammer: { ...DEFAULT_PERSONA_OPTIONS.spammer, burst: 2 }, answerer: { ...DEFAULT_PERSONA_OPTIONS.answerer, maxPolls: 2 } };
const step = (name: PersonaName, snapshot: PersonaSnapshot, event: PersonaEvent) => stepPersona(name, opts[name], snapshot, event);

type Row = [string, PersonaName, PersonaSnapshot, PersonaEvent, PersonaState, PersonaCommandKind];
const TABLE: Row[] = [
  ["typist starts by sending", PersonaName.Typist, INITIAL_SNAPSHOT, { kind: PersonaEventKind.Start }, PersonaState.Sending, PersonaCommandKind.Send],
  ["typist follows a started turn", PersonaName.Typist, { state: PersonaState.Sending, sent: 0, turnId: null, ...c }, sent("t1"), PersonaState.Following, PersonaCommandKind.Follow],
  ["typist does not wait for a queued turn", PersonaName.Typist, { state: PersonaState.Sending, sent: 0, turnId: null, ...c }, sent(null), PersonaState.Thinking, PersonaCommandKind.Think],
  ["typist thinks after the turn ended", PersonaName.Typist, { state: PersonaState.Following, turnId: "t1", ...c }, { kind: PersonaEventKind.Followed, timedOut: false }, PersonaState.Thinking, PersonaCommandKind.Think],
  ["typist sends again after thinking", PersonaName.Typist, { state: PersonaState.Thinking, ...c }, { kind: PersonaEventKind.Thought }, PersonaState.Sending, PersonaCommandKind.Send],
  ["spammer sends the next message of the burst", PersonaName.Spammer, { state: PersonaState.Sending, sent: 0, turnId: null, ...c }, sent("t1"), PersonaState.Sending, PersonaCommandKind.Send],
  ["spammer acts after the burst", PersonaName.Spammer, { state: PersonaState.Sending, sent: 1, turnId: "t1", ...c }, sent(null), PersonaState.Acting, PersonaCommandKind.Act],
  ["spammer goes on with the next action", PersonaName.Spammer, { state: PersonaState.Acting, done: 0, turnId: "t1", ...c }, { kind: PersonaEventKind.Acted, more: true }, PersonaState.Acting, PersonaCommandKind.Act],
  ["spammer thinks after its last action", PersonaName.Spammer, { state: PersonaState.Acting, done: 3, turnId: "t1", ...c }, { kind: PersonaEventKind.Acted, more: false }, PersonaState.Thinking, PersonaCommandKind.Think],
  ["fanout cancels children after the send", PersonaName.Fanout, { state: PersonaState.Sending, sent: 0, turnId: null, ...c }, sent("t1"), PersonaState.Acting, PersonaCommandKind.Act],
  ["fanout follows the parent after the cancels", PersonaName.Fanout, { state: PersonaState.Acting, done: 0, turnId: "t1", ...c }, { kind: PersonaEventKind.Acted, more: false }, PersonaState.Following, PersonaCommandKind.Follow],
  ["answerer polls after its question turn started", PersonaName.Answerer, { state: PersonaState.Sending, sent: 0, turnId: null, ...c }, sent("t1"), PersonaState.Acting, PersonaCommandKind.Poll],
  ["answerer polls again when nothing waits", PersonaName.Answerer, { state: PersonaState.Acting, done: 0, turnId: "t1", ...c }, { kind: PersonaEventKind.Polled, found: false }, PersonaState.Acting, PersonaCommandKind.Poll],
  ["answerer follows its turn after an answer", PersonaName.Answerer, { state: PersonaState.Acting, done: 0, turnId: "t1", ...c }, { kind: PersonaEventKind.Polled, found: true }, PersonaState.Following, PersonaCommandKind.Follow],
  ["answerer follows its turn after the last poll", PersonaName.Answerer, { state: PersonaState.Acting, done: 1, turnId: "t1", ...c }, { kind: PersonaEventKind.Polled, found: false }, PersonaState.Following, PersonaCommandKind.Follow],
  ["reader starts with an action, not a send", PersonaName.Reader, INITIAL_SNAPSHOT, { kind: PersonaEventKind.Start }, PersonaState.Acting, PersonaCommandKind.Act],
  ["reader goes on with the next action", PersonaName.Reader, { state: PersonaState.Acting, done: 0, turnId: null, ...c }, { kind: PersonaEventKind.Acted, more: true }, PersonaState.Acting, PersonaCommandKind.Act],
  ["reader thinks after its last action", PersonaName.Reader, { state: PersonaState.Acting, done: 2, turnId: null, ...c }, { kind: PersonaEventKind.Acted, more: false }, PersonaState.Thinking, PersonaCommandKind.Think],
  ["reader acts again after thinking", PersonaName.Reader, { state: PersonaState.Thinking, ...c }, { kind: PersonaEventKind.Thought }, PersonaState.Acting, PersonaCommandKind.Act],
  ["tabber starts with an action", PersonaName.Tabber, INITIAL_SNAPSHOT, { kind: PersonaEventKind.Start }, PersonaState.Acting, PersonaCommandKind.Act],
  ["tabber reconnects after it dropped the streams", PersonaName.Tabber, { state: PersonaState.Acting, done: 0, turnId: null, ...c }, { kind: PersonaEventKind.Acted, more: true }, PersonaState.Acting, PersonaCommandKind.Act],
  ["tabber thinks after the reconnect", PersonaName.Tabber, { state: PersonaState.Acting, done: 1, turnId: null, ...c }, { kind: PersonaEventKind.Acted, more: false }, PersonaState.Thinking, PersonaCommandKind.Think],
  ["gitter starts with an action", PersonaName.Gitter, INITIAL_SNAPSHOT, { kind: PersonaEventKind.Start }, PersonaState.Acting, PersonaCommandKind.Act],
  ["gitter polls after it made the workspaces", PersonaName.Gitter, { state: PersonaState.Acting, done: 0, turnId: null, ...c }, { kind: PersonaEventKind.Acted, more: true }, PersonaState.Acting, PersonaCommandKind.Act],
  ["gitter thinks after it removed the workspaces", PersonaName.Gitter, { state: PersonaState.Acting, done: 2, turnId: null, ...c }, { kind: PersonaEventKind.Acted, more: false }, PersonaState.Thinking, PersonaCommandKind.Think],
  ["churner starts by sending", PersonaName.Churner, INITIAL_SNAPSHOT, { kind: PersonaEventKind.Start }, PersonaState.Sending, PersonaCommandKind.Send],
  ["churner deletes the session after a started turn", PersonaName.Churner, { state: PersonaState.Sending, sent: 0, turnId: null, ...c }, sent("t1"), PersonaState.Acting, PersonaCommandKind.Act],
  ["churner does not delete for a queued turn", PersonaName.Churner, { state: PersonaState.Sending, sent: 0, turnId: null, ...c }, sent(null), PersonaState.Thinking, PersonaCommandKind.Think],
  ["churner thinks after the delete", PersonaName.Churner, { state: PersonaState.Acting, done: 0, turnId: "t1", ...c }, { kind: PersonaEventKind.Acted, more: false }, PersonaState.Thinking, PersonaCommandKind.Think],
  ["orch starts by sending", PersonaName.Orch, INITIAL_SNAPSHOT, { kind: PersonaEventKind.Start }, PersonaState.Sending, PersonaCommandKind.Send],
  ["orch follows the lead turn", PersonaName.Orch, { state: PersonaState.Sending, sent: 0, turnId: null, ...c }, sent("t1"), PersonaState.Following, PersonaCommandKind.Follow],
  ["orch waits for the children after the lead turn ended", PersonaName.Orch, { state: PersonaState.Following, turnId: "t1", ...c }, { kind: PersonaEventKind.Followed, timedOut: false }, PersonaState.Acting, PersonaCommandKind.Act],
  ["orch stops when the lead turn did not end", PersonaName.Orch, { state: PersonaState.Following, turnId: "t1", ...c }, { kind: PersonaEventKind.Followed, timedOut: true }, PersonaState.Stopped, PersonaCommandKind.None],
  ["orch stops after the children ended", PersonaName.Orch, { state: PersonaState.Acting, done: 0, turnId: "t1", ...c }, { kind: PersonaEventKind.Acted, more: false }, PersonaState.Stopped, PersonaCommandKind.None],
  ["orch never sends a second lead turn after a failure", PersonaName.Orch, { state: PersonaState.Following, turnId: "t1", ...c }, { kind: PersonaEventKind.Failed }, PersonaState.Stopped, PersonaCommandKind.None],
  ["churner sends again after thinking", PersonaName.Churner, { state: PersonaState.Thinking, ...c }, { kind: PersonaEventKind.Thought }, PersonaState.Sending, PersonaCommandKind.Send],
];

test.each(TABLE)("%s", (_title, name, snapshot, event, state, command) => {
  const next = step(name, snapshot, event);
  expect(next.snapshot.state).toBe(state);
  expect(next.command.kind).toBe(command);
});

const ALL = Object.values(PersonaName);

test.each(ALL)("%s: a stale event changes nothing", (name) => {
  const thinking: PersonaSnapshot = { state: PersonaState.Thinking, ...c };
  const next = step(name, thinking, { kind: PersonaEventKind.Followed, timedOut: false });
  expect(next.snapshot).toBe(thinking);
  expect(next.command.kind).toBe(PersonaCommandKind.None);
});

test.each(ALL)("%s: a stop event is final and every later event is stale", (name) => {
  const stopped = step(name, { state: PersonaState.Thinking, ...c }, { kind: PersonaEventKind.Stop });
  expect(stopped.snapshot).toMatchObject({ state: PersonaState.Stopped, reason: StopReason.Requested });
  const later = step(name, stopped.snapshot, { kind: PersonaEventKind.Thought });
  expect(later.snapshot).toBe(stopped.snapshot);
  expect(later.command.kind).toBe(PersonaCommandKind.None);
});

test.each(ALL.filter((name) => name !== PersonaName.Orch))("%s: a failure retries after thinking, and enough failures in a row stop it", (name) => {
  const retry = step(name, { state: PersonaState.Sending, sent: 0, turnId: null, failures: 0, cycles: 0 }, { kind: PersonaEventKind.Failed });
  expect(retry.snapshot).toMatchObject({ state: PersonaState.Thinking, failures: 1 });
  expect(retry.command.kind).toBe(PersonaCommandKind.Think);
  const last = step(name, { state: PersonaState.Thinking, failures: opts[name].maxFailures - 1, cycles: 0 }, { kind: PersonaEventKind.Failed });
  expect(last.snapshot).toMatchObject({ state: PersonaState.Stopped, reason: StopReason.TooManyFailures });
});

test("a turn that timed out counts as a failure, a good one clears the failures", () => {
  const following: PersonaSnapshot = { state: PersonaState.Following, turnId: "t1", failures: 2, cycles: 1 };
  expect(step(PersonaName.Typist, following, { kind: PersonaEventKind.Followed, timedOut: true }).snapshot).toMatchObject({ failures: 3, cycles: 1 });
  expect(step(PersonaName.Typist, following, { kind: PersonaEventKind.Followed, timedOut: false }).snapshot).toMatchObject({ failures: 0, cycles: 2 });
});

test("the same seed and id draw the same think times", () => {
  const draws = (seed: string) => Array.from({ length: 4 }, ((rng) => () => drawMs(rng, { minMs: 10, maxMs: 1000 }))(personaRng(seed, "typist-1")));
  expect(draws("7")).toEqual(draws("7"));
  expect(draws("7")).not.toEqual(draws("8"));
});

test("the persona table parses counts, a bare name and bad input", () => {
  expect(parsePersonaTable("typist=2,spammer").map((r) => [r.name, r.count])).toEqual([["typist", 2], ["spammer", 1]]);
  expect(() => parsePersonaTable("ghost=1")).toThrow("unknown persona");
  expect(() => parsePersonaTable("typist=-1")).toThrow("bad count");
});

test("--sessions is the typist count and --personas rows replace rows of the same name", () => {
  expect(personaRowsOf({ sessions: 8, personas: undefined, children: 0 }).map((r) => [r.name, r.count])).toEqual([["typist", 8]]);
  expect(personaRowsOf({ sessions: 1, personas: "typist=2,answerer=1", children: 0 }).map((r) => [r.name, r.count])).toEqual([["typist", 2], ["answerer", 1]]);
});

test.each([
  ["with an orch lead the answerer only answers", "orch=1,answerer=1", false],
  ["without an orch lead the answerer keeps its checks", "typist=1,answerer=1", true],
])("%s", (_name, personas, checks) => {
  const answerer = personaRowsOf({ sessions: 1, personas, children: 0 }).find((r) => r.name === "answerer");
  expect(answerer?.options.answerChecks).toBe(checks);
});

test("beside an orch lead the answerer polls on after an answer (the asks of the sub-agents come later)", () => {
  const beside = { ...opts.answerer, answerChecks: false };
  const from: PersonaSnapshot = { state: PersonaState.Acting, done: 0, turnId: "t1", ...c };
  const next = stepPersona(PersonaName.Answerer, beside, from, { kind: PersonaEventKind.Polled, found: true });
  expect([next.snapshot.state, next.command.kind]).toEqual([PersonaState.Acting, PersonaCommandKind.Poll]);
});

test("the answerer of an orch run polls for a minute, not 2 s", () => {
  const answerer = personaRowsOf({ sessions: 1, personas: "orch=1,answerer=1", children: 0 }).find((r) => r.name === "answerer");
  expect(answerer?.options.maxPolls).toBe(ORCH_ANSWERER_POLLS);
});

test("--children sets the lead child count of the orch row only", () => {
  const rows = personaRowsOf({ sessions: 0, personas: "orch=1,answerer=1", children: 12 });
  expect(rows.map((r) => [r.name, r.options.children])).toEqual([["orch", 12], ["answerer", 0]]);
  expect(parseArgs(["--children", "5"]).children).toBe(5);
  expect(parseArgs([]).children).toBe(0);
});

test("the arguments parse with defaults and refuse an unknown flag", () => {
  expect(parseArgs([])).toMatchObject({ sessions: 1, durationS: 30, seed: "1", profile: "stress-mock-wide" });
  expect(parseArgs(["--sessions", "8", "--duration=12"])).toMatchObject({ sessions: 8, durationS: 12 });
  expect(() => parseArgs(["--nope", "1"])).toThrow("unknown argument");
});

test("a persona that starts with an action ignores a stale sent event", () => {
  const acting: PersonaSnapshot = { state: PersonaState.Acting, done: 0, turnId: null, ...c };
  expect(step(PersonaName.Reader, acting, { kind: PersonaEventKind.Polled, found: true }).snapshot).toBe(acting);
  const sending: PersonaSnapshot = { state: PersonaState.Sending, sent: 0, turnId: null, ...c };
  expect(step(PersonaName.Gitter, sending, sent("t1")).snapshot).toBe(sending);
});

test.each([PersonaName.Reader, PersonaName.Gitter])("%s: without what the run prepares it stops as broken and logs it", async (name) => {
  const lines: string[] = [];
  const report = await runPersona(`${name}-1`, name, DEFAULT_PERSONA_OPTIONS[name], { driver: {} as Driver, signal: new AbortController().signal, seed: 1, log: (line) => lines.push(line), world: { transcriptSessionIds: [], repoPaths: [] } });
  expect(report.final).toMatchObject({ state: PersonaState.Stopped, reason: StopReason.Broken });
  expect(lines.join("\n")).toContain("needs");
});

test("the new persona options have ranges that make sense", () => {
  expect(DEFAULT_PERSONA_OPTIONS.tabber.streams).toEqual({ min: 3, max: 30 });
  expect(DEFAULT_PERSONA_OPTIONS.gitter).toMatchObject({ pollMs: 1000, workspacesMax: 10 });
  expect(parsePersonaTable("reader,tabber=2,gitter,churner").map((r) => [r.name, r.count])).toEqual([["reader", 1], ["tabber", 2], ["gitter", 1], ["churner", 1]]);
});

test("the transcript and repo flags parse with defaults and refuse a bad value", () => {
  expect(parseArgs([])).toMatchObject({ transcriptMessages: 1000, transcriptSessions: 2, repoFiles: 1000 });
  expect(parseArgs(["--transcript-messages", "10000", "--transcript-sessions=3", "--repo-files", "20000"])).toMatchObject({ transcriptMessages: 10000, transcriptSessions: 3, repoFiles: 20000 });
  expect(() => parseArgs(["--repo-files", "0"])).toThrow("whole number");
});
