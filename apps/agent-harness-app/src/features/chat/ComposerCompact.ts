// The composer footer is one row at every width. What shows in it answers to the width of the chat column (the `@container/chat` of `CHAT_CONTAINER`), never to the
// window: as the column narrows, the labels go in two steps and each control keeps only its icon (its aria-label and a tooltip carry the text). The collapse is pure CSS
// (container queries), so the DOM, the focus order and the popovers are the same at every width; this table is the one home of the two thresholds.

/** The tier of a label: `Secondary` goes first (the folder and sub-agent chips), `Primary` after it (the permission mode and the model name). */
export const LabelTier = {
  Secondary: "secondary",
  Primary: "primary",
} as const;
export type LabelTier = (typeof LabelTier)[keyof typeof LabelTier];

/** The width of the chat column under which a tier shows its icon only. */
export const COMPACT_BELOW: Readonly<Record<LabelTier, string>> = {
  [LabelTier.Secondary]: "44rem",
  [LabelTier.Primary]: "32rem",
};

/** The class that hides a label of the tier once the column is narrower than its threshold (written out in full so Tailwind finds it). */
export const LABEL_HIDDEN: Readonly<Record<LabelTier, string>> = {
  [LabelTier.Secondary]: "@max-[44rem]/chat:hidden",
  [LabelTier.Primary]: "@max-[32rem]/chat:hidden",
};

/** The footer row: never wraps, the controls keep their size and anything past the edge is clipped rather than dropped to a second row. */
export const FOOTER_ROW = "flex-nowrap gap-1.5 overflow-hidden whitespace-nowrap [&>*]:shrink-0";
