import { ASPECTS } from "../../../../../packages/core/src/operations/Names";
import type { InspectResult } from "./InspectPanel";

export type TraceTurn = InspectResult["turns"][number];
type TraceStepRecord = TraceTurn["steps"][number];

/** The badges a step row can carry. */
export const TraceMarker = { PromptChange: "prompt_change", Compaction: "compaction" } as const;
export type TraceMarker = (typeof TraceMarker)[keyof typeof TraceMarker];

/** The operation id of a compaction call: the one operation of the compaction aspect. */
export const COMPACTION_PURPOSE: string = ASPECTS.compaction.operations[0]!;

/** The narrowest bar that stays visible, in percent of the window. */
export const MIN_BAR_PERCENT = 0.5;

/** A bar on the time axis. Both values are null when the time is unknown. */
export type TraceBar = { readonly offsetPct: number | null; readonly widthPct: number | null };
export type TraceToolBar = TraceBar & { readonly toolName: string; readonly outcome: TraceStepRecord["calls"][number]["outcome"] };
export type TraceRow = {
  readonly step: number;
  readonly model: string;
  readonly stopReason: string | null;
  readonly inputTokens: number;
  readonly cachedTokens: number;
  readonly outputTokens: number;
  readonly costUsd: string | null;
  readonly modelBar: TraceBar;
  readonly modelMs: number | null;
  readonly toolBars: readonly TraceToolBar[];
  readonly markers: readonly TraceMarker[];
  readonly record: TraceStepRecord;
};

const NO_POSITION: TraceBar = { offsetPct: null, widthPct: null };
const stamp = (iso: string | null): number | null => {
  if (iso === null) return null;
  const ms = Date.parse(iso);
  return Number.isFinite(ms) ? ms : null;
};
const clamp = (value: number): number => Math.min(100, Math.max(0, value));

/** The window of the time axis: the turn, else the span of its calls, else nothing. */
function windowOf(turn: TraceTurn): { readonly start: number; readonly span: number } | null {
  const calls = turn.steps.flatMap((step) => step.calls);
  const times = calls.flatMap((call) => [stamp(call.startedAt), stamp(call.endedAt)]).filter((one): one is number => one !== null);
  const start = stamp(turn.startedAt) ?? (times.length === 0 ? null : Math.min(...times));
  const end = stamp(turn.endedAt) ?? (times.length === 0 ? null : Math.max(...times));
  if (start === null || end === null || end <= start) return null;
  return { start, span: end - start };
}

function barOf(window: { readonly start: number; readonly span: number } | null, from: number | null, to: number | null): TraceBar {
  if (window === null || from === null) return NO_POSITION;
  const percent = (ms: number): number => clamp(((ms - window.start) / window.span) * 100);
  const offsetPct = Math.min(percent(from), 100 - MIN_BAR_PERCENT);
  const widthPct = Math.min(to === null ? MIN_BAR_PERCENT : Math.max(MIN_BAR_PERCENT, percent(to) - offsetPct), 100 - offsetPct);
  return { offsetPct, widthPct };
}

/** One row per step: its numbers, its bars on the turn's time axis and its markers. */
export function traceRows(turn: TraceTurn): readonly TraceRow[] {
  const window = windowOf(turn);
  let cursor = stamp(turn.startedAt) ?? window?.start ?? null;
  let digest: string | null = null;
  return turn.steps.map((step) => {
    const callStarts = step.calls.map((call) => stamp(call.startedAt)).filter((one): one is number => one !== null);
    const modelStart = cursor;
    let modelEnd: number | null = null;
    if (modelStart !== null) {
      if (step.latencyMs !== null && step.latencyMs >= 0) modelEnd = modelStart + step.latencyMs;
      else if (callStarts.length > 0) modelEnd = Math.min(...callStarts);
    }
    const callEnds = step.calls.map((call) => stamp(call.endedAt) ?? stamp(call.startedAt)).filter((one): one is number => one !== null);
    if (callEnds.length > 0) cursor = Math.max(...callEnds);
    else if (modelEnd !== null) cursor = modelEnd;
    const markers: TraceMarker[] = [];
    if (step.promptDigest !== null) {
      if (digest !== null && digest !== step.promptDigest) markers.push(TraceMarker.PromptChange);
      digest = step.promptDigest;
    }
    if (step.purpose === COMPACTION_PURPOSE) markers.push(TraceMarker.Compaction);
    return {
      step: step.step,
      model: step.model,
      stopReason: step.stopReason,
      inputTokens: step.inputTokens,
      cachedTokens: step.cacheReadTokens,
      outputTokens: step.outputTokens,
      costUsd: step.costUsd,
      modelBar: barOf(window, modelStart, modelEnd),
      modelMs: modelStart !== null && modelEnd !== null ? modelEnd - modelStart : null,
      toolBars: step.calls.map((call) => ({ ...barOf(window, stamp(call.startedAt), stamp(call.endedAt)), toolName: call.toolName, outcome: call.outcome })),
      markers,
      record: step,
    };
  });
}
