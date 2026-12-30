import { describe, expect, test } from "bun:test";

import { harnessChoices } from "@agent-harness/app/features/sessions/HarnessChoices";
import { createHarnesses } from "@agent-harness/app/demo/Harnesses";
import type { HarnessWire } from "@agent-harness/app/features/settings/HarnessesModel";


const wires = ((createHarnesses({ openTerminal: () => ({ id: "t0" }), publish: () => undefined })["harnesses.status"] as (params: unknown) => unknown)({}) as { harnesses: HarnessWire[] }).harnesses;
const summary = (stored: string | null) => harnessChoices(wires, stored).map((c) => [c.value, c.disabled, c.hint === null ? null : c.hint.split(" ")[0]]);

describe("harnessChoices", () => {
  const usable = [["", false, null], ["claude_code", false, null]];
  const blocked = (disabled: (id: string) => boolean) => [["codex", disabled("codex"), "Sign"], ["grok", disabled("grok"), "Install"], ["antigravity", disabled("antigravity"), "Install"], ["opencode", disabled("opencode"), "Install"]];
  test.each([
    ["nothing stored: only a ready harness is selectable", null, [...usable, ...blocked(() => true)]],
    ["a stored signed out harness stays selectable", "codex", [...usable, ...blocked((id) => id !== "codex")]],
    ["a stored missing OpenCode stays selectable", "opencode", [...usable, ...blocked((id) => id !== "opencode")]],
    ["a stored harness the host does not list is kept", "pi", [...usable, ...blocked(() => true), ["pi", false, null]]],
  ])("%s", (_name, stored, expected) => {
    expect(summary(stored)).toEqual(expected as never);
  });

  test("an option carries the name and the state", () => {
    expect(harnessChoices(wires, null).find((c) => c.value === "grok")?.label).toBe("Grok (Not installed)");
  });
});
