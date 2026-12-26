// G68 (tier app): a bounded stress smoke against the real host with the mock model (no network, no cost).
// advisory: true  (the step is reported but does not block until a calibration run exists; see ADVISORY_WARN_BUDGETS)
import { goldenLabel } from "../support/Titles";
import { existsSync, rmSync } from "node:fs";
import { dirname, join } from "node:path";
import os from "node:os";
import { expect, test } from "bun:test";

import { BudgetLevel, evaluateBudgets, firstFailure, loadBudgets } from "../../../scripts/stress/Budgets";
import { LOCK_FILE_NAME, processAlive } from "../../../scripts/stress/Spawn";
import { runStress } from "../../../scripts/stress/Stress";
import { Level } from "../../../scripts/stress/Ui";

/** Budget rows of level warn only print to the log. They stay warn-only until a calibration run sets limits that hold on this machine. */
const ADVISORY_WARN_BUDGETS = true;

const LOCK = join(os.tmpdir(), LOCK_FILE_NAME);
const RUN_SECONDS = 60;
const TEST_TIMEOUT_MS = 110_000;

type Case = { readonly sessions: number; readonly personas: string | undefined };
const CASES: readonly Case[] = [
  { sessions: 2, personas: undefined },
  { sessions: 8, personas: "typist=6,fanout=2" },
];

async function smoke({ sessions, personas }: Case): Promise<void> {
  const lines: string[] = [];
  const result = await runStress({ sessions, personas, durationS: RUN_SECONDS, seed: "g68", profile: "stress-mock-wide", transcriptMessages: 400, transcriptSessions: 1, repoFiles: 100, ui: 0, children: 0, think: { minMs: 50, maxMs: 200 }, lockTimeoutMs: 60_000, log: (line) => lines.push(line) });
  try {
    expect(result.stale).toBeNull();
    expect(result.totals.turnsCompleted).toBeGreaterThan(0);
    expect(result.hostStopped).toBe(true);
    expect(result.hostPid !== null && processAlive(result.hostPid)).toBe(false);
    expect(existsSync(LOCK)).toBe(false);
    const verdicts = evaluateBudgets(result, loadBudgets());
    for (const v of verdicts) {
      if (v.level === BudgetLevel.Warn && v.outcome === Level.Warn && ADVISORY_WARN_BUDGETS) console.error(`G68 advisory (${sessions} sessions): ${v.id} value=${v.value} limit=${v.limit}`);
    }
    const failing = firstFailure(verdicts.filter((v) => v.level === BudgetLevel.Fail));
    expect(failing === null ? null : `budget ${failing.id} failed: value ${failing.value}, limit ${failing.limit}`).toBeNull();
  } finally {
    rmSync(dirname(result.resultPath), { recursive: true, force: true });
  }
}

test.each(CASES)(`${goldenLabel("G68")} stays alive and inside the hard budgets with $sessions sessions`, (c) => smoke(c), TEST_TIMEOUT_MS);
