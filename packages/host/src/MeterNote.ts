import type { AiTurnNote } from "@agent-harness/agent";

import { NoteName } from "./NoteName";
import type { SessionNoteContext } from "./Notes";

/** The start of the meter line: the one home of the prefix. */
export const METER_PREFIX = "[meter]";

/** What the meter says: plain data, so a test builds it by hand. */
export type MeterReading = {
  /** The number of the turn about to run: the turns completed so far plus one. */
  readonly turn: number;
  /** The size of the last model call's request, in tokens. */
  readonly contextTokens: number;
  /** The model's context window; null when the catalogue does not know it. */
  readonly windowTokens: number | null;
  /** What the session has cost so far (a decimal string or a number); null when any call is unpriced. */
  readonly costUsd: string | number | null;
  /** Milliseconds since the session's first turn began. */
  readonly elapsedMs: number;
};

/** Under 1000 the plain integer; from 1000 on thousands rounded to the nearest (999 -> `999`, 1000 -> `1k`, 79400 -> `79k`). */
function tokens(count: number): string {
  return count < 1000 ? String(Math.round(count)) : `${Math.round(count / 1000)}k`;
}

/** Whole minutes, never rounded up (under a minute is `0`; an hour and a quarter is `75`, not hours). */
function minutes(ms: number): number {
  return Math.max(0, Math.floor(ms / 60_000));
}

/**
 * The one meter line, e.g. `[meter] turn 7 | context 79k / 200k tokens (40%) | cost $0.42 | 12 min elapsed`.
 * An unknown window leaves out the slash and the percent; an unpriced session says `cost n/a`, never `$0.00`.
 */
export function formatMeter(reading: MeterReading): string {
  const { turn, contextTokens, windowTokens, costUsd, elapsedMs } = reading;
  const context =
    windowTokens === null || windowTokens <= 0
      ? `context ${tokens(contextTokens)} tokens`
      : `context ${tokens(contextTokens)} / ${tokens(windowTokens)} tokens (${Math.round((contextTokens / windowTokens) * 100)}%)`;
  const cost = costUsd === null ? "cost n/a" : `cost $${Number(costUsd).toFixed(2)}`;
  return `${METER_PREFIX} turn ${turn} | ${context} | ${cost} | ${minutes(elapsedMs)} min elapsed`;
}

/**
 * The meter note: where the session stands (turn, context, cost, time). It tells nothing on the first turn (no call was made yet) and
 * when the host's reader gives nothing. It is off unless `notes.enabled` names it.
 */
export async function meterNote(context: SessionNoteContext): Promise<AiTurnNote | null> {
  const reading = (await context.meter?.()) ?? null;
  if (reading === null || reading.turn <= 1) {
    return null;
  }
  return { name: NoteName.Meter, text: context.redact(formatMeter(reading)), idle: false };
}
