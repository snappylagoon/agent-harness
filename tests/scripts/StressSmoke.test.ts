import { existsSync, readFileSync, rmSync } from "node:fs";
import { dirname, join } from "node:path";
import os from "node:os";
import { expect, test } from "bun:test";

import { LOCK_FILE_NAME, processAlive } from "../../scripts/stress/Spawn";
import { runStress } from "../../scripts/stress/Stress";

const LOCK = join(os.tmpdir(), LOCK_FILE_NAME);
const SMOKE_TIMEOUT_MS = 90_000;

async function smoke(sessions: number, personas?: string): Promise<void> {
  const lines: string[] = [];
  const result = await runStress({ sessions, personas, ui: 0, durationS: 8, seed: "smoke", profile: "stress-mock-wide", transcriptMessages: 400, transcriptSessions: 1, repoFiles: 100, children: 0, think: { minMs: 50, maxMs: 200 }, lockTimeoutMs: 60_000, log: (line) => lines.push(line) });
  try {
    expect(result.stale).toBeNull();
    expect(result.totals.turnsCompleted).toBeGreaterThan(0);
    if (personas !== undefined) expect(result.personas.find((persona) => persona.name === "reader")?.cycles).toBeGreaterThan(0);
    expect(result.totals.unexpected).toBe(0);
    expect(result.hostStopped).toBe(true);
    expect(result.hostPid !== null && processAlive(result.hostPid)).toBe(false);
    expect(existsSync(LOCK)).toBe(false);
    expect(JSON.parse(readFileSync(result.resultPath, "utf8")).totals.turnsCompleted).toBe(result.totals.turnsCompleted);
  } finally {
    rmSync(dirname(result.resultPath), { recursive: true, force: true });
  }
}

test("a 1-session smoke runs offline against the real host with the mock model", () => smoke(1), SMOKE_TIMEOUT_MS);

test("an 8-session smoke runs offline against the real host with the mock model", () => smoke(8), SMOKE_TIMEOUT_MS);

test("the reader, tabber, gitter and churner personas run offline against the real host", () => smoke(1, "reader=1,tabber=1,gitter=1,churner=1"), SMOKE_TIMEOUT_MS);
