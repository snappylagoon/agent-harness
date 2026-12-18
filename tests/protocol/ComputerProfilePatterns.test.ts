import { describe, expect, test } from "bun:test";

import {
  COMPUTER_PROFILE_LIMITS,
  computerProfilePatternMatches,
  computerRestrictionVerdict,
  parseComputerProfilePatterns,
  type ComputerRestrictionProfile,
} from "@agent-harness/protocol/ComputerAutomation";

describe("parseComputerProfilePatterns", () => {
  test("entries are trimmed, lowercased and de-duplicated", () => {
    expect(parseComputerProfilePatterns(["  Process:Notepad.EXE ", "process:notepad.exe", "title:*Bank*"])).toEqual({ ok: true, patterns: ["process:notepad.exe", "title:*bank*"] });
  });

  test.each([
    ["an empty value", " ", "empty"],
    ["a bare string", "notepad.exe", "malformed"],
    ["a wrong prefix", "app:notepad.exe", "malformed"],
    ["an empty process name", "process:", "malformed"],
    ["a process with a path", "process:c:\\windows\\notepad.exe", "malformed"],
    ["a process with a wildcard", "process:note*", "malformed"],
    ["a title of only stars", "title:**", "malformed"],
    ["an empty title", "title:", "malformed"],
    ["a pattern over the cap", `title:${"x".repeat(COMPUTER_PROFILE_LIMITS.patternChars)}`, "too_long"],
  ])("%s is refused", (_name, pattern, problem) => {
    expect(parseComputerProfilePatterns([pattern])).toMatchObject({ ok: false, problem, pattern });
  });

  test("too many patterns are refused", () => {
    const many = Array.from({ length: COMPUTER_PROFILE_LIMITS.patterns + 1 }, (_, index) => `process:p${index}.exe`);
    expect(parseComputerProfilePatterns(many)).toMatchObject({ ok: false, problem: "too_many", pattern: "" });
  });
});

describe("computerProfilePatternMatches", () => {
  const window = { title: "Quarterly Report - Notepad", processName: "Notepad.exe" };
  test.each([
    ["process exact", "process:notepad.exe", true],
    ["process, other name", "process:note.exe", false],
    ["process is not a title match", "process:quarterly report - notepad", false],
    ["title glob in the middle", "title:*report*", true],
    ["title prefix glob", "title:quarterly*", true],
    ["title suffix glob", "title:*notepad", true],
    ["title exact", "title:quarterly report - notepad", true],
    ["title, partial without a glob", "title:report", false],
    ["title is not a process match", "title:notepad.exe", false],
    ["case-insensitive", "TITLE:*REPORT*", true],
    ["no known prefix", "notepad.exe", false],
  ])("%s", (_name, pattern, expected) => {
    expect(computerProfilePatternMatches(pattern, window)).toBe(expected);
  });
});

describe("computerRestrictionVerdict", () => {
  const profile = (name: string, mode: "allow_list" | "deny_list", patterns: string[]): ComputerRestrictionProfile => ({ id: name, name, revision: "r", mode, patterns });
  const notepad = { title: "x", processName: "notepad.exe" };
  test.each([
    ["no restriction", undefined, true, undefined],
    ["a deny match", [profile("D", "deny_list", ["process:notepad.exe"])], false, "deny"],
    ["a deny miss", [profile("D", "deny_list", ["process:calc.exe"])], true, undefined],
    ["an allow match", [profile("A", "allow_list", ["process:notepad.exe"])], true, undefined],
    ["an allow miss", [profile("A", "allow_list", ["process:calc.exe"])], false, "not_in_allow"],
    ["an empty allow list", [profile("A", "allow_list", [])], false, "not_in_allow"],
    ["deny beats allow", [profile("A", "allow_list", ["process:notepad.exe"]), profile("D", "deny_list", ["title:x"])], false, "deny"],
    ["two allow lists intersect", [profile("A", "allow_list", ["process:notepad.exe"]), profile("B", "allow_list", ["process:calc.exe"])], false, "not_in_allow"],
  ])("%s", (_name, profiles, allowed, rule) => {
    const verdict = computerRestrictionVerdict(profiles === undefined ? undefined : { profiles: profiles as ComputerRestrictionProfile[] }, notepad);
    expect(verdict.allowed).toBe(allowed);
    if (!verdict.allowed) expect(verdict.rule as string).toBe(rule as string);
  });

  test("the refusal names the profile that refuses", () => {
    const verdict = computerRestrictionVerdict({ profiles: [profile("A", "allow_list", ["process:notepad.exe"]), profile("B", "allow_list", [])] }, notepad);
    expect(verdict).toEqual({ allowed: false, rule: "not_in_allow", profileName: "B" });
  });
});
