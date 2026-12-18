// The computer proof (docs/COMPUTER.md, "How to test"). Opt-in: no golden tier, no default gate.
//
//   bun scripts/ComputerLive.ts --fake
//
// --fake: no model, no desktop, no cost. The `computer-tools` plugin on a kernel, the fake native engine (tests/fixtures/computer-fake/Engine.ts) as the computer
// port, and a scripted turn: computer_apps, attach, snapshot, click, type, key, screenshot, close. One line per step with the elapsed seconds, then PASS or FAIL.
// Without --fake the script refuses: the live proof on a real Windows desktop is pending for a person. It never calls a paid service.
import { COMPUTER_TOOL_NAMES } from "@agent-harness/core";

import { openLoop, scriptedTurn } from "../tests/e2e/ComputerSkill";

const STEP_LIMIT_MS = 30_000;

/** Runs the scripted turn on the fake engine and prints a line per step; true when every step gave the view it should. */
export async function runFake(print: (line: string) => void = console.log): Promise<boolean> {
  const started = Date.now();
  const seconds = (): string => `${((Date.now() - started) / 1000).toFixed(1)}s`;
  const loop = await openLoop();
  let passed = true;
  let count = 0;
  try {
    const timer = setTimeout(() => {
      print(`STALE: step ${count + 1} did not finish in ${STEP_LIMIT_MS / 1000}s`);
      process.exit(1);
    }, STEP_LIMIT_MS * COMPUTER_TOOL_NAMES.length);
    for await (const step of scriptedTurn(loop)) {
      count += 1;
      print(`${seconds()} step ${count}/${COMPUTER_TOOL_NAMES.length} ${step.tool} ${step.ok ? "ok" : "UNEXPECTED VIEW"}`);
      passed &&= step.ok;
    }
    clearTimeout(timer);
  } catch (error) {
    print(`${seconds()} error: ${error instanceof Error ? error.message : String(error)}`);
    passed = false;
  } finally {
    await loop.dispose();
  }
  passed &&= count === COMPUTER_TOOL_NAMES.length;
  print(passed ? "PASS" : "FAIL");
  return passed;
}

if (import.meta.main) {
  if (!process.argv.includes("--fake")) {
    console.error("The live proof on a real Windows desktop is pending for a person. Run with --fake for the fake-engine proof (no model, no desktop, no cost).");
    process.exit(2);
  }
  process.exit((await runFake()) ? 0 : 1);
}
