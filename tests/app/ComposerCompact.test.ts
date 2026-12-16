import { describe, expect, test } from "bun:test";

import { CHIP_HIDDEN, COMPACT_BELOW, FOOTER_END, FOOTER_ROW, FOOTER_START, LABEL_HIDDEN, LabelTier, METER_COMPACT, WORD_SR_ONLY } from "@agent-harness/app/features/chat/ComposerCompact";

// The collapse of the composer footer is pure CSS (container queries on `@container/chat`): what is testable here is the class each tier writes and the row that never wraps. Layout itself was measured in a browser (docs/APP.md).
describe("the compact composer footer", () => {
  test.each([
    [LabelTier.Tertiary, "@max-[52rem]/chat:hidden"],
    [LabelTier.Secondary, "@max-[44rem]/chat:hidden"],
    [LabelTier.Primary, "@max-[32rem]/chat:hidden"],
  ])("the %s labels hide with %s", (tier, expected) => {
    expect(LABEL_HIDDEN[tier]).toBe(expected);
  });

  test.each(Object.values(LabelTier))("the %s class names its threshold on the chat container", (tier) => {
    expect(LABEL_HIDDEN[tier]).toBe(`@max-[${COMPACT_BELOW[tier]}]/chat:hidden`);
  });

  test("the tertiary labels go first, then the secondary, then the primary", () => {
    const below = (tier: LabelTier): number => Number.parseFloat(COMPACT_BELOW[tier]);
    expect(below(LabelTier.Tertiary)).toBeGreaterThan(below(LabelTier.Secondary));
    expect(below(LabelTier.Secondary)).toBeGreaterThan(below(LabelTier.Primary));
  });

  test("the sub-agents word goes with the tertiary labels but stays in the accessible name", () => {
    expect(WORD_SR_ONLY).toBe(`@max-[${COMPACT_BELOW[LabelTier.Tertiary]}]/chat:sr-only`);
  });

  test("the right group (the context ring, the model, the microphone, Send) never shrinks and the left group may", () => {
    expect(FOOTER_END).toContain("shrink-0");
    expect(FOOTER_END).toContain("ml-auto");
    expect(FOOTER_START).toContain("min-w-0");
    expect(FOOTER_START).toContain("flex-1");
    expect(FOOTER_START).toContain("overflow-hidden");
  });

  test("only the folders chip leaves the left group, under 26rem: the task folder and sub-agents chips are never hidden", () => {
    expect(CHIP_HIDDEN).toEqual({ folders: "@max-[26rem]/chat:hidden" });
  });

  test("the context ring leaves the row under 22rem but is never display:none, so the open_context card keeps its anchor", () => {
    expect(METER_COMPACT).toContain("@max-[22rem]/chat:sr-only");
    expect(METER_COMPACT).not.toContain("hidden");
  });

  test("the row never wraps", () => {
    expect(FOOTER_ROW).toContain("flex-nowrap");
    expect(FOOTER_ROW).not.toContain("flex-wrap ");
  });
});
