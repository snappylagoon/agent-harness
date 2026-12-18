// The pure part of the card look: a label colour from its text and the priority levels. No React here.

/** A hue (0 to 359) for a label, the same every time for the same text (case and outer spaces do not matter). The model carries no label colour. */
export function labelHue(label: string): number {
  let hash = 0;
  for (const char of label.trim().toLowerCase()) {
    hash = (hash * 31 + char.codePointAt(0)!) % 360_000;
  }
  return hash % 360;
}

/** The dot colour of a label: a mid lightness, so it reads on the light and on the dark theme. */
export const labelDotColor = (label: string): string => `oklch(0.68 0.16 ${labelHue(label)})`;

/** The priority levels a chip can show, most urgent first, and how many of the four bars are filled. The issue model has no priority yet: a card shows the chip only when one is given. */
export const PRIORITY_BARS = { urgent: 4, high: 3, medium: 2, low: 1 } as const;
export type Priority = keyof typeof PRIORITY_BARS;

/** The columns strip. No scroll snapping while a card is dragged (data-dragging) or while a sidebar edge is dragged ([data-resizing] on an ancestor), so a resize does not snap the strip. overflow-x-scroll keeps the horizontal bar always present: scrollbar-gutter reserves only the vertical bar side, so this is what keeps the strip height the same when the bar appears. */
export const BOARD_STRIP_CLASS =
  "flex min-h-0 flex-1 snap-x snap-mandatory gap-3 overflow-x-scroll scrollbar-gutter-stable data-dragging:snap-none [[data-resizing]_&]:snap-none rounded-xl outline-none focus-visible:ring-3 focus-visible:ring-ring/50";

/** Containment for the card in a column, and only for it: an off-screen card skips layout and paint (content-visibility) with a fixed size estimate. The ghost and the drag overlay share CARD_SURFACE and must stay uncontained, so this is a separate constant. */
export const CARD_CONTAIN = "contain-layout contain-style [content-visibility:auto] [contain-intrinsic-size:auto_6.5rem]";
