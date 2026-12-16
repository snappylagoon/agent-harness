// The composer footer is one row at every width. What shows in it answers to the width of the chat column (the `@container/chat` of `CHAT_CONTAINER`), never to the
// window: as the column narrows, the labels go in two steps and each control keeps only its icon (its aria-label and a tooltip carry the text). The collapse is pure CSS
// (container queries), so the DOM, the focus order and the popovers are the same at every width; this table is the one home of the two thresholds.

/** The tier of a label: `Tertiary` goes first (the task folder chip and the sub-agents word), `Secondary` after it (the folders chip), `Primary` last (the model name). */
export const LabelTier = {
  Tertiary: "tertiary",
  Secondary: "secondary",
  Primary: "primary",
} as const;
export type LabelTier = (typeof LabelTier)[keyof typeof LabelTier];

/** The width of the chat column under which a tier shows its icon only. */
export const COMPACT_BELOW: Readonly<Record<LabelTier, string>> = {
  [LabelTier.Tertiary]: "52rem",
  [LabelTier.Secondary]: "44rem",
  [LabelTier.Primary]: "32rem",
};

/** The class that hides a label of the tier once the column is narrower than its threshold (written out in full so Tailwind finds it). */
export const LABEL_HIDDEN: Readonly<Record<LabelTier, string>> = {
  [LabelTier.Tertiary]: "@max-[52rem]/chat:hidden",
  [LabelTier.Secondary]: "@max-[44rem]/chat:hidden",
  [LabelTier.Primary]: "@max-[32rem]/chat:hidden",
};

/** The word of a chip that goes with the `Tertiary` labels but stays in its accessible name (visually hidden, not removed): "sub-agents" next to the count. */
export const WORD_SR_ONLY = "@max-[52rem]/chat:sr-only";

/** The footer row: never wraps and anything past the edge is clipped rather than dropped to a second row. It holds two groups, `FOOTER_START` and `FOOTER_END`. */
export const FOOTER_ROW = "flex-nowrap gap-1.5 overflow-hidden whitespace-nowrap @max-[20rem]/chat:gap-0 @max-[20rem]/chat:px-1.5";

/** The left group (the "+" menu, the permission mode, the folders, the task folder, the sub-agents): it takes what the right group leaves (`min-w-0 flex-1`) and clips what does not fit, last item first; the padding and the negative margin keep the focus ring of a button inside the clip. */
export const FOOTER_START = "-m-0.5 flex min-w-0 flex-1 items-center gap-1.5 overflow-hidden p-0.5 @max-[20rem]/chat:gap-0.5 [&>*]:shrink-0";

/** The right group (the context ring, the model, the microphone, Send): it never shrinks, so Send and the microphone are in view at every width. */
export const FOOTER_END = "ml-auto flex shrink-0 items-center gap-1.5 @max-[20rem]/chat:gap-1 [&>*]:shrink-0";

/** The folders chip gives its place up under 26rem (the "+" menu adds a folder too), so the left group does not clip a button in half; it has no state to warn about. Written out in full so Tailwind finds it. The task folder chip never goes (it carries the read-only and missing warnings) and nor does the sub-agents chip (a sub-agent may wait for an approval): both stay as icon-only chips. */
export const CHIP_HIDDEN = {
  folders: "@max-[26rem]/chat:hidden",
} as const;

/** The context ring under 22rem: it leaves the layout (`sr-only`: out of the row's width, still rendered, so it stays the anchor of the card the `open_context` action opens) and comes back while it has the keyboard focus.  */
export const METER_COMPACT = "@max-[22rem]/chat:sr-only @max-[22rem]/chat:focus-visible:not-sr-only";