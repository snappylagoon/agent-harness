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
