import type { AiTurnNote } from "@agent-harness/agent";

import { NoteName } from "./NoteName";
import type { SessionNoteContext } from "./Notes";

export const METER_PREFIX = "[meter]";

export type MeterReading = {
  readonly turn: number;
  readonly contextTokens: number;
  readonly windowTokens: number | null;
  readonly costUsd: string | number | null;
  readonly elapsedMs: number;
};

function tokens(count: number): string {
  return count < 1000 ? String(Math.round(count)) : `${Math.round(count / 1000)}k`;
}

function minutes(ms: number): number {
  return Math.max(0, Math.floor(ms / 60_000));
}

export function formatMeter(reading: MeterReading): string {
  const { turn, contextTokens, windowTokens, costUsd, elapsedMs } = reading;
  const context =
    windowTokens === null || windowTokens <= 0
      ? `context ${tokens(contextTokens)} tokens`
      : `context ${tokens(contextTokens)} / ${tokens(windowTokens)} tokens (${Math.round((contextTokens / windowTokens) * 100)}%)`;
  const cost = costUsd === null ? "cost n/a" : `cost $${Number(costUsd).toFixed(2)}`;
  return `${METER_PREFIX} turn ${turn} | ${context} | ${cost} | ${minutes(elapsedMs)} min elapsed`;
}

export async function meterNote(context: SessionNoteContext): Promise<AiTurnNote | null> {
  const reading = (await context.meter?.()) ?? null;
  if (reading === null || reading.turn <= 1) {
    return null;
  }
  return { name: NoteName.Meter, text: context.redact(formatMeter(reading)), idle: false };
}
