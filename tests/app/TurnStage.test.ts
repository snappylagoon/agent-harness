import { describe, expect, test } from "bun:test";

import { FileIngestState, TERMINAL_TURN_STATES, TURN_STATES } from "@agent-harness/protocol";

import { ingestOf, ingestSentence } from "@agent-harness/app/features/files/Ingest";
import { emptyLiveTurn } from "@agent-harness/app/feed/Reducer";
import { AiTurnOutcome } from "../../packages/agent/src/records/Outcome";
import { TurnStage, badgeOf, isLive, rowOf, stageOf } from "@agent-harness/app/feed/TurnStage";
import { viewOfLive, viewOfTranscript } from "@agent-harness/app/feed/TurnView";
import type { TranscriptTurn } from "@agent-harness/app/feed/TurnView";

// One classification table for the turn state (terminal, retryable, live, badge). The protocol's list is the source: a state it adds with no row fails here.

const RETRYABLE = ["failed", "canceled", "timed_out", "exhausted"];

describe("TurnStage", () => {
  test("every protocol turn state has a stage of its own and a row", () => {
    expect(TURN_STATES.map((wire) => stageOf(wire))).toEqual([...TURN_STATES]);
    expect(Object.values(TurnStage).filter((stage) => stage !== TurnStage.Unknown)).toEqual([...TURN_STATES]);
  });

  test.each([...TURN_STATES, ...Object.values(AiTurnOutcome)])("the word %s is named, not Unknown", (word) => {
    expect(stageOf(word)).not.toBe(TurnStage.Unknown);
  });

  test.each([...TURN_STATES])("%s: terminal, retryable, live and badge follow the protocol", (wire) => {
    const row = rowOf(stageOf(wire));
    expect(row.terminal).toBe((TERMINAL_TURN_STATES as readonly string[]).includes(wire));
    expect(row.retryable).toBe(RETRYABLE.includes(wire));
    expect(isLive(stageOf(wire))).toBe(!row.terminal);
    expect(row.badge.label).not.toBe("");
  });

  test.each([null, "paused", ""])("an unknown wire state (%p) is the Unknown stage, shown and never terminal or retryable", (wire) => {
    const row = rowOf(stageOf(wire));
    expect(stageOf(wire)).toBe(TurnStage.Unknown);
    expect([row.terminal, row.retryable]).toEqual([false, false]);
  });
});

describe("badgeOf", () => {
  test.each([
    ["final_answer", "answered", "default"],
    ["running", "working", "secondary"],
    ["failed", "failed", "destructive"],
    ["canceled", "canceled", "outline"],
    ["awaiting_approval", "waiting for your approval", "outline"],
    ["something_new", "unknown state", "outline"],
  ] as const)("%s", (wire, label, variant) => {
    expect(badgeOf(stageOf(wire))).toEqual({ label, variant });
  });
});

describe("TurnView.live is decided one way", () => {
  const stored = (state: string): TranscriptTurn => ({ turn: { id: "t1", state, inputTokens: 0, outputTokens: 0, costUsd: null, errorMessage: null, causeMessage: null, model: null }, messages: [], toolCalls: [], separators: [] }) as unknown as TranscriptTurn;

  test.each([...TURN_STATES])("%s: the stored view and the live view agree", (wire) => {
    const ended = rowOf(stageOf(wire)).terminal;
    const fromStore = viewOfTranscript(stored(wire));
    const fromFeed = viewOfLive({ ...emptyLiveTurn("hi", "t1"), state: wire, ended }, "t1");
    expect(fromFeed.live).toBe(fromStore.live);
    expect(fromFeed.state).toBe(fromStore.state);
  });

  test("a feed that says a turn is terminal but not ended is not live", () => {
    expect(viewOfLive({ ...emptyLiveTurn("hi", "t1"), state: "failed", ended: false }, "t1").live).toBe(false);
  });
});

describe("ingest states", () => {
  test.each(FileIngestState.options)("%s has a label, a tone, a sentence and a settled flag", (wire) => {
    const row = ingestOf(wire);
    expect(row.label).not.toBe("");
    expect(typeof row.settled).toBe("boolean");
    expect(ingestSentence(wire, null) === "").toBe(wire === "ready");
  });

  test("a skipped file is settled and is not described as still being read", () => {
    expect(ingestOf("skipped").settled).toBe(true);
    expect(ingestSentence("skipped", null)).not.toMatch(/still being read/);
  });

  test.each([["pending", "still being read"], ["extracting", "still being read"]])("%s keeps the still-being-read sentence", (wire, text) => {
    expect(ingestSentence(wire as never, null)).toMatch(text);
  });
});
