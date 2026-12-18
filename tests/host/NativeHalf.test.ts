import { expect, test } from "bun:test";
import { nativeHalfOf } from "@agent-harness/host/methods/NativeHalf";

const rows = (...names: string[]) => names.map((capability) => ({ capability }));
const facts = (over: Partial<{ browserBound: boolean; computerBound: boolean; windows: boolean }> = {}) => ({ browserBound: false, computerBound: false, windows: true, ...over });

test.each([
  ["no native capability", rows("turn_tools"), facts(), undefined],
  ["browser, no controller", rows("turn_tools", "browser_automation"), facts(), { kind: "browser", available: false, reason: "no_controller" }],
  ["browser, bound", rows("browser_automation"), facts({ browserBound: true }), { kind: "browser", available: true }],
  ["computer, no controller", rows("turn_tools", "computer_automation"), facts(), { kind: "computer", available: false, reason: "no_controller" }],
  ["computer, bound", rows("computer_automation"), facts({ computerBound: true }), { kind: "computer", available: true }],
  ["computer, not Windows", rows("computer_automation"), facts({ computerBound: true, windows: false }), { kind: "computer", available: false, reason: "os" }],
] as const)("nativeHalfOf: %s", (_name, capabilities, f, expected) => expect(nativeHalfOf(capabilities as never, f)).toEqual(expected));
