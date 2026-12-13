import { afterAll, describe, expect, test } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { removeSessionToolOutput, sweepToolOutput, TOOL_OUTPUT_KEEP_MS } from "../../packages/host/src/ToolOutput";

const base = mkdtempSync(join(tmpdir(), "ah-toolout-"));
afterAll(() => rmSync(base, { recursive: true, force: true }));
const DAY = 24 * 60 * 60 * 1000;

describe("the tool output folder", () => {
  test.each<[string, number, boolean]>([
    ["a file of 8 days is swept", 8 * DAY, false],
    ["a file of 6 days is kept", 6 * DAY, true],
  ])("%s, and an emptied session folder with it", (_name, age, kept) => {
    const dir = mkdtempSync(join(base, "sweep-"));
    mkdirSync(join(dir, "abc"));
    const file = join(dir, "abc", "bash-1.txt");
    writeFileSync(file, "x");
    const when = new Date(Date.now() - age);
    utimesSync(file, when, when);
    sweepToolOutput(dir, Date.now(), TOOL_OUTPUT_KEEP_MS);
    expect(existsSync(file)).toBe(kept);
    expect(existsSync(join(dir, "abc"))).toBe(kept);
  });

  test("a missing folder is nothing to sweep", () => {
    expect(sweepToolOutput(join(base, "none"))).toBe(0);
  });

  test("a session's folder goes with it, by the id with or without dashes", () => {
    const dir = mkdtempSync(join(base, "del-"));
    mkdirSync(join(dir, "33333333333343338333333333333333"));
    removeSessionToolOutput(dir, "33333333-3333-4333-8333-333333333333");
    expect(existsSync(join(dir, "33333333333343338333333333333333"))).toBe(false);
  });
});
