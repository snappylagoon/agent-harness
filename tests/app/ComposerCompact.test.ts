import { describe, expect, test } from "bun:test";

import { COMPACT_BELOW, FOOTER_ROW, LABEL_HIDDEN, LabelTier } from "@agent-harness/app/features/chat/ComposerCompact";

// The collapse of the composer footer is pure CSS (container queries on `@container/chat`): what is testable here is the class each tier writes and the row that never wraps. Layout itself was measured in a browser (docs/APP.md).
describe("the compact composer footer", () => {
  test.each([
    [LabelTier.Secondary, "@max-[44rem]/chat:hidden"],
    [LabelTier.Primary, "@max-[32rem]/chat:hidden"],
  ])("the %s labels hide with %s", (tier, expected) => {
    expect(LABEL_HIDDEN[tier]).toBe(expected);
  });

  test.each(Object.values(LabelTier))("the %s class names its threshold on the chat container", (tier) => {
    expect(LABEL_HIDDEN[tier]).toBe(`@max-[${COMPACT_BELOW[tier]}]/chat:hidden`);
  });

  test("the secondary labels go before the primary ones", () => {
    expect(Number.parseFloat(COMPACT_BELOW[LabelTier.Secondary])).toBeGreaterThan(Number.parseFloat(COMPACT_BELOW[LabelTier.Primary]));
  });

  test("the row never wraps", () => {
    expect(FOOTER_ROW).toContain("flex-nowrap");
    expect(FOOTER_ROW).not.toContain("flex-wrap ");
  });
});
