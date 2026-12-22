import { describe, expect, test } from "bun:test";

import { TurnStage } from "@agent-harness/app/feed/TurnStage";
import { describeActiveTurnLabel, describeTurnStatus, formatActiveTurnLabel, formatTurnStatus } from "@agent-harness/app/feed/TurnStatus";
import { turnSpinnerStatus } from "@agent-harness/app/feed/TurnWork";

describe("describeTurnStatus and formatTurnStatus", () => {
  const settled = { live: false, startedAt: 1000, endedAt: 13_000 };

  test.each([
    ["a running turn counts up to now", { live: true, startedAt: 1000, endedAt: null }, 13_000, { running: true }, "Working for 12s"],
    ["a running turn with no start shows no length", { live: true, startedAt: null, endedAt: null }, 13_000, { running: true }, "Working"],
    ["a clock ahead of now never goes negative", { live: true, startedAt: 20_000, endedAt: null }, 13_000, { running: true }, "Working for 0s"],
    ["an ended section of a running turn keeps its length", settled, 99_999, { running: true }, "Working for 12s"],
    ["an answered turn", settled, 0, { running: false, settledAs: TurnStage.FinalAnswer }, "Worked for 12s"],
    ["a canceled turn", settled, 0, { running: false, settledAs: TurnStage.Canceled }, "Interrupted after 12s"],
    ["a failed turn", settled, 0, { running: false, settledAs: TurnStage.Failed }, "Failed after 12s"],
    ["a timed out turn", settled, 0, { running: false, settledAs: TurnStage.TimedOut }, "Failed after 12s"],
    ["a turn out of budget", settled, 0, { running: false, settledAs: TurnStage.Exhausted }, "Failed after 12s"],
    ["a settled turn with no length says Worked", { live: false, startedAt: null, endedAt: null }, 0, { running: false }, "Worked"],
    ["a canceled turn with no length says Interrupted", { live: false, startedAt: null, endedAt: null }, 0, { running: false, settledAs: TurnStage.Canceled }, "Interrupted"],
    ["a failed turn with no length says Failed", { live: false, startedAt: 1000, endedAt: null }, 0, { running: false, settledAs: TurnStage.Failed }, "Failed"],
  ])("%s", (_name, span, now, mode, expected) => {
    expect(formatTurnStatus(describeTurnStatus(span, now, mode))).toBe(expected);
  });
});

describe("describeActiveTurnLabel and formatActiveTurnLabel", () => {
  test.each([
    ["a stop in flight outranks everything", { cancelling: true, retrying: "rate limited", activity: "Thinking", waitingFor: "Codex" }, "Stopping", "Stopping\u2026"],
    ["a retry outranks activity", { retrying: "retrying the model call", activity: "Thinking", waitingFor: "Codex" }, "Retrying the model call", "Retrying the model call"],
    ["activity outranks waiting", { activity: "Running ls", waitingFor: "Codex" }, "Running ls", "Running ls"],
    ["waiting names the agent", { waitingFor: "Codex" }, "Waiting for Codex", "Waiting for Codex\u2026"],
    ["an empty agent name is plain working", { waitingFor: "" }, "Working", "Working\u2026"],
    ["nothing known is plain working", {}, "Working", "Working\u2026"],
  ])("%s", (_name, input, header, spinner) => {
    const label = describeActiveTurnLabel(input);
    expect(formatActiveTurnLabel(label).label).toBe(header);
    expect(formatActiveTurnLabel(label, true).label).toBe(spinner);
  });

  test("the spinner row says Stopping while a stop is in flight", () => {
    const view = { parts: [], streaming: "", reasoning: "", cancelling: true };
    expect(turnSpinnerStatus(view, "Codex")).toEqual({ label: "Stopping\u2026", aria: "Stopping" });
  });
});
