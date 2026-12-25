import { describe, expect, test } from "bun:test";

import { TurnStage } from "@agent-harness/app/feed/TurnStage";
import {
  ActiveSource,
  LiveTurnPhase,
  TURN_STATUS_COPY,
  describeActiveTurnLabel,
  describeLiveTurnHeader,
  describeTurnStatus,
  formatActiveTurnLabel,
  formatTurnStatus,
} from "@agent-harness/app/feed/TurnStatus";
import { activityOf, turnSpinnerStatus } from "@agent-harness/app/feed/TurnWork";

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

describe("describeLiveTurnHeader across every LiveTurnPhase", () => {
  const fresh = { live: true, startedAt: null, endedAt: null };
  const started = { live: true, startedAt: 1000, endedAt: null };
  const subSecond = { live: true, startedAt: 1000, endedAt: null };

  test.each([
    ["CreatingSession shows bare phase without Working for 0s", { span: started, now: 1500, phase: LiveTurnPhase.CreatingSession }, "Creating session", null, "Creating session"],
    ["PreparingRequest shows bare phase without Working for 0s", { span: started, now: 1500, phase: LiveTurnPhase.PreparingRequest }, "Preparing request", null, "Preparing request"],
    ["StartingAgent shows generic agent copy", { span: started, now: 1500, phase: LiveTurnPhase.StartingAgent }, "Starting agent", null, "Starting agent"],
    ["StartingAgent names an external harness when set", { span: started, now: 1500, phase: LiveTurnPhase.StartingAgent, harnessName: "Codex" }, "Starting Codex", null, "Starting Codex"],
    ["StartingAgent treats empty harnessName as generic", { span: started, now: 1500, phase: LiveTurnPhase.StartingAgent, harnessName: "" }, "Starting agent", null, "Starting agent"],
    ["Working shows duration and activity", { span: started, now: 13_000, phase: LiveTurnPhase.Working, activity: "Thinking" }, "Working for 12s", "Thinking", "Working for 12s \u00b7 Thinking"],
    ["Working without start shows bare Working and activity", { span: fresh, now: 13_000, phase: LiveTurnPhase.Working, activity: "Selecting tools" }, "Working", "Selecting tools", "Working \u00b7 Selecting tools"],
    ["Working paused (awaiting approval) omits activity", { span: started, now: 13_000, phase: LiveTurnPhase.Working, activity: "Thinking", active: false }, "Working for 12s", null, "Working for 12s"],
    ["FinalAnswer omits sub-second duration", { span: subSecond, now: 1400, phase: LiveTurnPhase.FinalAnswer }, "Final answer", null, "Final answer"],
    ["FinalAnswer omits unknown duration", { span: fresh, now: 13_000, phase: LiveTurnPhase.FinalAnswer }, "Final answer", null, "Final answer"],
    ["FinalAnswer appends duration once >= 1s", { span: started, now: 13_000, phase: LiveTurnPhase.FinalAnswer }, "Final answer", "12s", "Final answer \u00b7 12s"],
    ["Finishing omits sub-second duration", { span: subSecond, now: 1400, phase: LiveTurnPhase.Finishing }, "Finishing", null, "Finishing"],
    ["Finishing appends duration once >= 1s", { span: started, now: 13_000, phase: LiveTurnPhase.Finishing }, "Finishing", "12s", "Finishing \u00b7 12s"],
    ["cancelling overrides detail in Working", { span: started, now: 13_000, phase: LiveTurnPhase.Working, cancelling: true, retrying: "rate limited", activity: "Running bash" }, "Working for 12s", "Stopping", "Working for 12s \u00b7 Stopping"],
    ["cancelling overrides detail in FinalAnswer", { span: started, now: 13_000, phase: LiveTurnPhase.FinalAnswer, cancelling: true }, "Final answer", "Stopping", "Final answer \u00b7 Stopping"],
    ["cancelling overrides detail in StartingAgent", { span: fresh, now: 0, phase: LiveTurnPhase.StartingAgent, cancelling: true }, "Starting agent", "Stopping", "Starting agent \u00b7 Stopping"],
    ["retrying overrides activity in Working", { span: started, now: 13_000, phase: LiveTurnPhase.Working, retrying: "rate limited", activity: "Thinking" }, "Working for 12s", "Rate limited", "Working for 12s \u00b7 Rate limited"],
    ["retrying overrides duration in Finishing", { span: started, now: 13_000, phase: LiveTurnPhase.Finishing, retrying: "throttled" }, "Finishing", "Throttled", "Finishing \u00b7 Throttled"],
  ])("%s", (_name, input, title, detail, text) => {
    expect(describeLiveTurnHeader(input)).toEqual({ phase: input.phase, title, detail, text });
  });
});

describe("describeActiveTurnLabel and formatActiveTurnLabel", () => {
  test.each([
    ["a stop in flight outranks everything", { cancelling: true, retrying: "rate limited", activity: "Thinking", waitingFor: "Codex" }, LiveTurnPhase.FinalAnswer, ActiveSource.Stopping, "Stopping", "Stopping\u2026"],
    ["a retry outranks activity and phase", { retrying: "retrying the model call", activity: "Thinking", waitingFor: "Codex" }, LiveTurnPhase.Finishing, ActiveSource.Retrying, "Retrying the model call", "Retrying the model call"],
    ["activity outranks waiting and phase", { activity: "Running ls", waitingFor: "Codex" }, LiveTurnPhase.StartingAgent, ActiveSource.Activity, "Running ls", "Running ls"],
    ["waiting names the agent and outranks StartingAgent phase", { waitingFor: "Codex" }, LiveTurnPhase.StartingAgent, ActiveSource.Waiting, "Waiting for Codex", "Waiting for Codex\u2026"],
    ["CreatingSession phase formats as Creating session", {}, LiveTurnPhase.CreatingSession, ActiveSource.Phase, TURN_STATUS_COPY.creatingSession, "Creating session\u2026"],
    ["PreparingRequest phase formats as Preparing request", {}, LiveTurnPhase.PreparingRequest, ActiveSource.Phase, TURN_STATUS_COPY.preparingRequest, "Preparing request\u2026"],
    ["StartingAgent phase without harness formats as Starting agent", {}, LiveTurnPhase.StartingAgent, ActiveSource.Phase, TURN_STATUS_COPY.startingAgent, "Starting agent\u2026"],
    ["Working phase maps to Working", {}, LiveTurnPhase.Working, ActiveSource.Working, TURN_STATUS_COPY.working, "Working\u2026"],
    ["FinalAnswer phase formats as Final answer", {}, LiveTurnPhase.FinalAnswer, ActiveSource.Phase, TURN_STATUS_COPY.finalAnswer, "Final answer\u2026"],
    ["Finishing phase formats as Finishing", {}, LiveTurnPhase.Finishing, ActiveSource.Phase, TURN_STATUS_COPY.finishing, "Finishing\u2026"],
    ["an empty agent name is plain working", { waitingFor: "" }, undefined, ActiveSource.Working, "Working", "Working\u2026"],
    ["nothing known is plain working", {}, undefined, ActiveSource.Working, "Working", "Working\u2026"],
  ])("%s", (_name, input, phase, source, header, spinner) => {
    const label = describeActiveTurnLabel(input, phase);
    expect(label.source).toBe(source);
    expect(formatActiveTurnLabel(label).label).toBe(header);
    expect(formatActiveTurnLabel(label, true).label).toBe(spinner);
    expect(formatActiveTurnLabel(label, true).aria).toBe(header);
  });

  test.each([
    ["CreatingSession ignores harness name", { parts: [], streaming: "", reasoning: "", phase: LiveTurnPhase.CreatingSession }, "Codex", { label: "Creating session\u2026", aria: "Creating session" }],
    ["PreparingRequest ignores harness name", { parts: [], streaming: "", reasoning: "", phase: LiveTurnPhase.PreparingRequest }, "Codex", { label: "Preparing request\u2026", aria: "Preparing request" }],
    ["StartingAgent on built-in harness says Starting agent", { parts: [], streaming: "", reasoning: "", phase: LiveTurnPhase.StartingAgent }, null, { label: "Starting agent\u2026", aria: "Starting agent" }],
    ["StartingAgent on external harness says Waiting for Codex", { parts: [], streaming: "", reasoning: "", phase: LiveTurnPhase.StartingAgent }, "Codex", { label: "Waiting for Codex\u2026", aria: "Waiting for Codex" }],
    ["Working says Working even before first delta", { parts: [], streaming: "", reasoning: "", phase: LiveTurnPhase.Working }, "Codex", { label: "Working\u2026", aria: "Working" }],
    ["FinalAnswer says Final answer", { parts: [], streaming: "hi", reasoning: "", phase: LiveTurnPhase.FinalAnswer }, "Codex", { label: "Final answer\u2026", aria: "Final answer" }],
    ["Finishing says Finishing", { parts: [], streaming: "", reasoning: "", phase: LiveTurnPhase.Finishing }, "Codex", { label: "Finishing\u2026", aria: "Finishing" }],
    ["Stopping overrides phase and harness", { parts: [], streaming: "", reasoning: "", phase: LiveTurnPhase.Finishing, cancelling: true }, "Codex", { label: "Stopping\u2026", aria: "Stopping" }],
    ["Retrying overrides phase", { parts: [], streaming: "", reasoning: "", phase: LiveTurnPhase.Working, retrying: "rate limited" }, "Codex", { label: "Rate limited", aria: "Rate limited" }],
  ])("turnSpinnerStatus: %s", (_name, view, harnessName, expected) => {
    expect(turnSpinnerStatus(view, harnessName)).toEqual(expected);
  });

  test("activityOf surfaces loopActivity when no tool is running and prioritizes running tools over loopActivity", () => {
    expect(activityOf({ parts: [], tools: {}, loopActivity: "Selecting tools" })).toEqual({ labels: ["Selecting tools"], more: 0 });
    expect(activityOf({ parts: [], tools: {}, loopActivity: "Recalling memory" })).toEqual({ labels: ["Recalling memory"], more: 0 });
    expect(activityOf({ parts: [], tools: {}, loopActivity: null })).toEqual({ labels: ["Thinking"], more: 0 });
    expect(
      activityOf({
        parts: [{ kind: "tool", callId: "c1" }],
        tools: { c1: { callId: "c1", toolUseId: "u1", name: "bash", input: { command: "ls" }, status: "running", output: null, isError: false } },
        loopActivity: "Selecting tools",
      }),
    ).toEqual({ labels: ["Running ls"], more: 0 });
  });
});
