import { describe, expect, test } from "bun:test";
import { resolve } from "node:path";

import { ClaudeCodeBinding } from "@agent-harness/harnesses/bindings/index";
import { cliHarness } from "@agent-harness/plugin-harnesses/Cli";

// A CLI keeps its session under the absolute cwd it started in: the cwd is read per turn, and a stored session is taken up only in the same folder.

const plugin = { allowAmbientLogin: true } as never;
const build = (options: Record<string, unknown>) => cliHarness(new ClaudeCodeBinding(), options, plugin);

describe("the CLI's folder per turn", () => {
  test.each([
    ["no cwd: the working directory", {}, "."],
    ["the turn's cwd", { cwd: "proj/a" }, "proj/a"],
    ["another turn, another cwd", { cwd: "proj/b" }, "proj/b"],
  ])("%s", (_name, options, cwd) => {
    expect(build(options).cwd).toBe(cwd);
  });

  test.each([
    ["same cwd: resumed", { cwd: "proj/a", resume: "s1", resumeCwd: "proj/a" }, "s1"],
    ["same folder spelled differently: resumed", { cwd: "proj/a", resume: "s1", resumeCwd: resolve("proj/a") }, "s1"],
    ["the cwd changed: a fresh session", { cwd: "proj/b", resume: "s1", resumeCwd: "proj/a" }, undefined],
    ["no cwd remembered: resumed as before", { cwd: "proj/b", resume: "s1" }, "s1"],
    ["snake_case spelling, changed: fresh", { cwd: "proj/b", resume: "s1", resume_cwd: "proj/a" }, undefined],
  ])("%s", (_name, options, resumed) => {
    const harness = build(options);
    expect(harness.options.resume).toBe(resumed);
    expect("resumeCwd" in harness.options).toBe(false);
  });
});
