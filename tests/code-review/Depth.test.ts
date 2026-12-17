import { describe, expect, test } from "bun:test";

import {
  DEPTH_SETTINGS, GateRules, ReviewAngleId, ReviewTools, nextRoundAllowed, parseDepth, settingsFor, withinTokenCap,
} from "../../packages/plugin-code-review/src/Depth";
import { DEFAULT_REVIEW_DEPTH, ReviewDepth } from "../../packages/plugin-code-review/src/Names";

describe("settingsFor: the keep-list table", () => {
  const rows: readonly (readonly [ReviewDepth, number, number, boolean, ReviewTools, boolean, boolean, boolean, boolean, boolean, boolean | undefined, GateRules])[] = [
    [ReviewDepth.Quick, 1, 1, false, ReviewTools.None, false, false, false, false, false, undefined, GateRules.LedgerSeverity],
    [ReviewDepth.Standard, 5, 2, false, ReviewTools.Read, true, false, false, false, false, undefined, GateRules.PlusCiSize],
    [ReviewDepth.Deep, 6, 3, true, ReviewTools.ReadCallers, true, true, true, true, true, true, GateRules.PlusRiskyStale],
  ];
  test.each(rows)("%s", (depth, angles, rounds, sweep, tools, filter, verifier, pack, adversary, obligation, judge, gate) => {
    const s = settingsFor(depth);
    expect([s.angles.length, s.maxRounds, s.sweep, s.tools, s.filter, s.verifier, s.evidencePack, s.adversary, s.obligationPass, s.judge, s.gateRules])
      .toEqual([angles, rounds, sweep, tools, filter, verifier, pack, adversary, obligation, judge, gate]);
  });

  test("every depth is incremental", () => {
    expect(Object.values(DEPTH_SETTINGS).every((s) => s.incremental)).toBe(true);
  });

  test("deep has the three special angles", () => {
    const ids = settingsFor(ReviewDepth.Deep).angles.map((a) => a.id);
    expect(ids).toEqual(expect.arrayContaining([ReviewAngleId.RemovedBehavior, ReviewAngleId.CrossFile, ReviewAngleId.LanguagePitfalls]));
  });

  test("token caps increase with the depth", () => {
    const caps = [ReviewDepth.Quick, ReviewDepth.Standard, ReviewDepth.Deep].map((x) => settingsFor(x).tokenCap);
    expect(caps).toEqual([...caps].sort((a, b) => a - b));
    expect(new Set(caps).size).toBe(caps.length);
  });
});

describe("parseDepth", () => {
  const rows: readonly (readonly [string | null | undefined, ReviewDepth])[] = [
    ["quick", ReviewDepth.Quick],
    [" DEEP ", ReviewDepth.Deep],
    ["standard", ReviewDepth.Standard],
    ["", DEFAULT_REVIEW_DEPTH],
    ["nonsense", DEFAULT_REVIEW_DEPTH],
    [undefined, DEFAULT_REVIEW_DEPTH],
    [null, DEFAULT_REVIEW_DEPTH],
  ];
  test.each(rows)("%p", (text, depth) => expect(parseDepth(text)).toBe(depth));
});

describe("nextRoundAllowed", () => {
  const rows: readonly (readonly [string, ReviewDepth, number, number, boolean])[] = [
    ["quick, no round yet", ReviewDepth.Quick, 0, 0, true],
    ["quick, one round done", ReviewDepth.Quick, 1, 5, false],
    ["standard, last round added 2", ReviewDepth.Standard, 1, 2, true],
    ["standard, last round added nothing", ReviewDepth.Standard, 1, 0, false],
    ["standard, at the round limit", ReviewDepth.Standard, 2, 3, false],
    ["deep, last round added 1", ReviewDepth.Deep, 2, 1, true],
    ["deep, at the round limit", ReviewDepth.Deep, 3, 3, false],
  ];
  test.each(rows)("%s", (_name, depth, done, added, expected) => expect(nextRoundAllowed(depth, done, added)).toBe(expected));
});

describe("withinTokenCap", () => {
  const cap = settingsFor(ReviewDepth.Standard).tokenCap;
  const rows: readonly (readonly [string, number, boolean])[] = [
    ["below the cap", cap - 1, true],
    ["at the cap", cap, false],
    ["above the cap", cap + 1, false],
  ];
  test.each(rows)("%s", (_name, used, expected) => expect(withinTokenCap(ReviewDepth.Standard, used)).toBe(expected));
});
