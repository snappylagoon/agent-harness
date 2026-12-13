import { describe, expect, test } from "bun:test";

import { formatMeter, meterNote } from "@agent-harness/host/MeterNote";
import type { MeterReading } from "@agent-harness/host/MeterNote";
import { NOTE_SOURCES, composeNotes } from "@agent-harness/host/Notes";
import type { SessionNoteContext } from "@agent-harness/host/Notes";

const MIN = 60_000;

describe("formatMeter", () => {
  test.each([
    ["full line", 7, 79_400, 200_000, "0.42", 12 * MIN, "[meter] turn 7 | context 79k / 200k tokens (40%) | cost $0.42 | 12 min elapsed"],
    ["no window", 7, 79_400, null, "0.42", 12 * MIN, "[meter] turn 7 | context 79k tokens | cost $0.42 | 12 min elapsed"],
    ["unpriced", 3, 5_000, 200_000, null, 5 * MIN, "[meter] turn 3 | context 5k / 200k tokens (3%) | cost n/a | 5 min elapsed"],
    ["999 tokens", 2, 999, 200_000, 0.5, MIN, "[meter] turn 2 | context 999 / 200k tokens (0%) | cost $0.50 | 1 min elapsed"],
    ["1000 tokens", 2, 1000, 200_000, 0.5, MIN, "[meter] turn 2 | context 1k / 200k tokens (1%) | cost $0.50 | 1 min elapsed"],
    ["over 100 percent", 9, 250_000, 200_000, "1.005", 30 * MIN, "[meter] turn 9 | context 250k / 200k tokens (125%) | cost $1.00 | 30 min elapsed"],
    ["under a minute", 2, 1_500, 8_000, "0.01", 59_999, "[meter] turn 2 | context 2k / 8k tokens (19%) | cost $0.01 | 0 min elapsed"],
    ["over an hour", 12, 90_000, 200_000, "3", 75 * MIN, "[meter] turn 12 | context 90k / 200k tokens (45%) | cost $3.00 | 75 min elapsed"],
    ["turn one", 1, 800, 200_000, "0", 0, "[meter] turn 1 | context 800 / 200k tokens (0%) | cost $0.00 | 0 min elapsed"],
  ] as const)("%s", (_label, turn, contextTokens, windowTokens, costUsd, elapsedMs, line) => {
    expect(formatMeter({ turn, contextTokens, windowTokens, costUsd, elapsedMs })).toBe(line);
  });
});

function contextOf(meter: (() => Promise<MeterReading | null>) | undefined, enabled?: readonly string[]): SessionNoteContext {
  return {
    session: {} as never,
    settings: (enabled === undefined ? {} : { notes: { enabled } }) as never,
    folders: null,
    project: null,
    now: () => new Date(0),
    git: {} as never,
    workspace: null,
    redact: (text) => text,
    system: {} as never,
    ...(meter === undefined ? {} : { meter }),
  };
}

const READING: MeterReading = { turn: 4, contextTokens: 10_000, windowTokens: 100_000, costUsd: "0.10", elapsedMs: 3 * MIN };

describe("meterNote", () => {
  test("tells nothing on turn one or without a reader", async () => {
    expect(await meterNote(contextOf(async () => ({ ...READING, turn: 1 })))).toBeNull();
    expect(await meterNote(contextOf(async () => null))).toBeNull();
    expect(await meterNote(contextOf(undefined))).toBeNull();
  });

  test("is gated by notes.enabled: absent by default, present when named", async () => {
    const meter = async () => READING;
    const names = async (enabled?: readonly string[]) => (await composeNotes(NOTE_SOURCES, contextOf(meter, enabled))).map((note) => note.name);
    expect(await names(undefined)).not.toContain("meter");
    expect(await names(["meter"])).toEqual(["meter"]);
  });
});
