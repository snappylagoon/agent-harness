import { describe, expect, test } from "bun:test";

import { COMPACT_BELOW, FOOTER_END, FOOTER_ROW, FOOTER_START, LABEL_HIDDEN, LabelTier, METER_COMPACT, STATUS_END, STATUS_FOLDERS_CHIP, STATUS_ROW, STATUS_START, STATUS_WORKSPACE_CHIP } from "@agent-harness/app/features/chat/ComposerCompact";

// The collapse of the composer footer is pure CSS (container queries on `@container/chat`): what is testable here is the class each tier writes and the row that never wraps. Layout itself was measured in a browser (docs/APP.md).
describe("the compact composer footer", () => {
  test.each([[LabelTier.Primary, "@max-[32rem]/chat:hidden"], [LabelTier.Harness, "@max-[40rem]/chat:hidden"]])("the %s labels hide with %s", (tier, expected) => {
    expect(LABEL_HIDDEN[tier]).toBe(expected);
  });

  test.each(Object.values(LabelTier))("the %s class names its threshold on the chat container", (tier) => {
    expect(LABEL_HIDDEN[tier]).toBe(`@max-[${COMPACT_BELOW[tier]}]/chat:hidden`);
  });

  test("the card footer: the right group (the context ring, the model, the microphone, Send) never shrinks and the left group (the \"+\" menu, the permission mode) may", () => {
    expect(FOOTER_END).toContain("shrink-0");
    expect(FOOTER_END).toContain("ml-auto");
    expect(FOOTER_START).toContain("min-w-0");
    expect(FOOTER_START).toContain("flex-1");
    expect(FOOTER_START).toContain("overflow-hidden");
  });

  test("the context ring leaves the row under 22rem but is never display:none, so the open_context card keeps its anchor", () => {
    expect(METER_COMPACT).toContain("@max-[22rem]/chat:sr-only");
    expect(METER_COMPACT).not.toContain("hidden");
  });

  test("the row never wraps", () => {
    expect(FOOTER_ROW).toContain("flex-nowrap");
    expect(FOOTER_ROW).not.toContain("flex-wrap ");
  });

  test("the status row under the card never wraps, clips on x only and is not there when it holds no button", () => {
    expect(STATUS_ROW).toContain("flex-nowrap");
    expect(STATUS_ROW).toContain("overflow-x-clip");
    expect(STATUS_ROW).toContain("min-h-(--chrome-control-height)");
    expect(STATUS_ROW).toContain("hidden");
    expect(STATUS_ROW).toContain("has-[button]:flex");
  });

  test("the status row: the left group shrinks, the right group (sub-agents) never does", () => {
    expect(STATUS_START).toContain("min-w-0");
    expect(STATUS_START).toContain("flex-1");
    expect(STATUS_END).toContain("shrink-0");
    expect(STATUS_END).toContain("ml-auto");
  });

  test.each([
    ["folders", STATUS_FOLDERS_CHIP],
    ["workspace", STATUS_WORKSPACE_CHIP],
  ])("the %s chip is control height, may shrink and truncates", (_name, chip) => {
    expect(chip).toContain("h-(--chrome-control-height)");
    expect(chip).toMatch(/min-w-\d+/);
    expect(chip).toMatch(/shrink/);
    expect(chip).not.toContain("hidden");
  });

  test("the folders chip gives up width before the workspace chip", () => {
    const factor = (chip: string): number => Number(/shrink-\[(\d+)\]/.exec(chip)?.[1] ?? 1);
    expect(factor(STATUS_FOLDERS_CHIP)).toBeGreaterThan(factor(STATUS_WORKSPACE_CHIP));
  });
});

describe("the harness label tier", () => {
  test("the harness label hides at a wider column than the model label, so it goes first", () => {
    expect(parseFloat(COMPACT_BELOW[LabelTier.Harness])).toBeGreaterThan(parseFloat(COMPACT_BELOW[LabelTier.Primary]));
  });
});
