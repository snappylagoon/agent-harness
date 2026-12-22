import { describe, expect, test } from "bun:test";
import { EmbeddingChangeState as S } from "@agent-harness/protocol/EmbeddingChange";
import { EmbeddingChangeEventKind as E, IDLE_EMBEDDING_CHANGE, embeddingChangeBusy, stepEmbeddingChange } from "@agent-harness/host/methods/EmbeddingChange";
import type { EmbeddingChange, EmbeddingChangeEvent } from "@agent-harness/host/methods/EmbeddingChange";

const probing: EmbeddingChange = { state: S.Probing, run: 1, model: "a:m" };
const switching: EmbeddingChange = { state: S.Switching, run: 1, model: "a:m", dimensions: 8 };
const requeueing: EmbeddingChange = { state: S.Requeueing, run: 1, model: "a:m", dimensions: 8 };
const applied: EmbeddingChange = { state: S.Applied, run: 1, model: "a:m", dimensions: 8, queued: 3 };
const failed: EmbeddingChange = { state: S.Failed, run: 1, model: "a:m", reason: "down" };

type Row = readonly [name: string, from: EmbeddingChange, event: EmbeddingChangeEvent, to: S, moved: boolean];

const rows: readonly Row[] = [
  ["idle submit", IDLE_EMBEDDING_CHANGE, { kind: E.Submit, run: 1, model: "a:m" }, S.Probing, true],
  ["applied submit, newer run", applied, { kind: E.Submit, run: 2, model: "b:m" }, S.Probing, true],
  ["failed submit, newer run", failed, { kind: E.Submit, run: 2, model: "b:m" }, S.Probing, true],
  ["probing resolved", probing, { kind: E.Resolved, run: 1, dimensions: 8 }, S.Switching, true],
  ["probing failed", probing, { kind: E.Failed, run: 1, reason: "down" }, S.Failed, true],
  ["switching switched", switching, { kind: E.Switched, run: 1 }, S.Requeueing, true],
  ["switching failed", switching, { kind: E.Failed, run: 1, reason: "x" }, S.Failed, true],
  ["requeueing requeued", requeueing, { kind: E.Requeued, run: 1, queued: 3 }, S.Applied, true],
  ["requeueing failed", requeueing, { kind: E.Failed, run: 1, reason: "x" }, S.Failed, true],
  ["submit while probing", probing, { kind: E.Submit, run: 2, model: "b:m" }, S.Probing, false],
  ["submit while requeueing", requeueing, { kind: E.Submit, run: 2, model: "b:m" }, S.Requeueing, false],
  ["submit of an old run", applied, { kind: E.Submit, run: 1, model: "b:m" }, S.Applied, false],
  ["stale resolved", probing, { kind: E.Resolved, run: 0, dimensions: 8 }, S.Probing, false],
  ["stale failed", switching, { kind: E.Failed, run: 9, reason: "x" }, S.Switching, false],
  ["duplicate resolved", switching, { kind: E.Resolved, run: 1, dimensions: 8 }, S.Switching, false],
  ["duplicate requeued", applied, { kind: E.Requeued, run: 1, queued: 3 }, S.Applied, false],
  ["switched while probing", probing, { kind: E.Switched, run: 1 }, S.Probing, false],
  ["requeued while switching", switching, { kind: E.Requeued, run: 1, queued: 1 }, S.Switching, false],
  ["failed when idle", IDLE_EMBEDDING_CHANGE, { kind: E.Failed, run: 0, reason: "x" }, S.Idle, false],
  ["failed after applied", applied, { kind: E.Failed, run: 1, reason: "x" }, S.Applied, false],
];

describe("stepEmbeddingChange", () => {
  test.each(rows)("%s", (_name, from, event, to, moved) => {
    const next = stepEmbeddingChange(from, event);
    expect(next.state.state).toBe(to);
    expect(next.applied).toBe(moved);
    if (!moved) expect(next.state).toBe(from);
  });

  test("the dimensions and the reason travel with the state", () => {
    expect(stepEmbeddingChange(switching, { kind: E.Switched, run: 1 }).state).toMatchObject({ dimensions: 8 });
    expect(stepEmbeddingChange(requeueing, { kind: E.Requeued, run: 1, queued: 3 }).state).toMatchObject({ queued: 3, dimensions: 8 });
    expect(stepEmbeddingChange(probing, { kind: E.Failed, run: 1, reason: "down" }).state).toMatchObject({ reason: "down", model: "a:m" });
  });

  test.each([[IDLE_EMBEDDING_CHANGE, false], [probing, true], [switching, true], [requeueing, true], [applied, false], [failed, false]] as const)("busy %#", (change, busy) => {
    expect(embeddingChangeBusy(change)).toBe(busy);
  });
});
