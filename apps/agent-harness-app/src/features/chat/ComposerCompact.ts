// The composer card keeps one footer row at every width (the "+" menu, the permission mode, the model, Send). What shows in it answers to the width of the chat column (the
// `@container/chat` of `CHAT_CONTAINER`), never to the window: as the column narrows, the model label goes and the control keeps only its icon (its aria-label and a tooltip carry
// the text). The collapse is pure CSS (container queries), so the DOM, the focus order and the popovers are the same at every width. The folder, workspace and sub-agent chips are
// not in that row: they sit in the status row under the card (STATUS_ROW below), which has its own rule.

/** The tier of a label: `Primary` is the model name, `Harness` the harness name (it goes first: its threshold is the wider one). */
export const LabelTier = {
  Primary: "primary",
  Harness: "harness",
} as const;
export type LabelTier = (typeof LabelTier)[keyof typeof LabelTier];

/** The width of the chat column under which a tier shows its icon only. */
export const COMPACT_BELOW: Readonly<Record<LabelTier, string>> = {
  [LabelTier.Primary]: "32rem",
  [LabelTier.Harness]: "40rem",
};

/** The class that hides a label of the tier once the column is narrower than its threshold (written out in full so Tailwind finds it). */
export const LABEL_HIDDEN: Readonly<Record<LabelTier, string>> = {
  [LabelTier.Primary]: "@max-[32rem]/chat:hidden",
  [LabelTier.Harness]: "@max-[40rem]/chat:hidden",
};

/** The footer row: never wraps and anything past the edge is clipped rather than dropped to a second row. It holds two groups, `FOOTER_START` and `FOOTER_END`. */
export const FOOTER_ROW = "flex-nowrap gap-1.5 overflow-hidden whitespace-nowrap @max-[20rem]/chat:gap-0 @max-[20rem]/chat:px-1.5";

/** The left group (the "+" menu, the permission mode): it takes what the right group leaves (`min-w-0 flex-1`) and clips what does not fit, last item first; the padding and the negative margin keep the focus ring of a button inside the clip. */
export const FOOTER_START = "-m-0.5 flex min-w-0 flex-1 items-center gap-1.5 overflow-hidden p-0.5 @max-[20rem]/chat:gap-0.5 [&>*]:shrink-0";

/** The right group (the context ring, the model, the microphone, Send): it never shrinks, so Send and the microphone are in view at every width. */
export const FOOTER_END = "ml-auto flex shrink-0 items-center gap-1.5 @max-[20rem]/chat:gap-1 [&>*]:shrink-0";

/** The context ring under 22rem: it leaves the layout (`sr-only`: out of the row's width, still rendered, so it stays the anchor of the card the `open_context` action opens) and comes back while it has the keyboard focus.  */
export const METER_COMPACT = "@max-[22rem]/chat:sr-only @max-[22rem]/chat:focus-visible:not-sr-only";

/**
 * The status row under the composer card (outside it): the folders and workspace chips at the left, the sub-agents chip at the right. It is a chrome-like row (AGENTS.md, "App chrome
 * geometry"): its controls are `--chrome-control-height` tall, it never wraps, and it clips on the x axis only (so a focus ring is not cut above or below). It is not there when no chip
 * renders (`has-[button]`). Written out in full so Tailwind finds the classes.
 */
export const STATUS_ROW = "mt-0.5 hidden min-h-(--chrome-control-height) flex-nowrap items-center gap-2 overflow-x-clip whitespace-nowrap px-0.5 has-[button]:flex";

/** The left group takes what the sub-agents chip leaves and shrinks: the folders chip first (`STATUS_FOLDERS_CHIP`), then the workspace chip (`STATUS_WORKSPACE_CHIP`). */
export const STATUS_START = "flex min-w-0 flex-1 items-center gap-1";

/** The right group (the sub-agents chip) never shrinks. */
export const STATUS_END = "ml-auto flex shrink-0 items-center";

/** A chip of the row: control height, text cut with an ellipsis (a `min-w` on the chip, `min-w-0` on its label), an icon that never shrinks. The folders chip gives up width faster than the workspace chip, down to about 5.5rem; the workspace chip goes down to its icon (it carries the warnings). */
const STATUS_CHIP = "h-(--chrome-control-height) text-muted-foreground [&>svg]:shrink-0";
export const STATUS_FOLDERS_CHIP = `${STATUS_CHIP} min-w-22 max-w-56 shrink-[4] [&>span]:min-w-0 [&>span]:truncate`;
export const STATUS_WORKSPACE_CHIP = `${STATUS_CHIP} min-w-9 max-w-72 shrink`;
