
export function labelHue(label: string): number {
  let hash = 0;
  for (const char of label.trim().toLowerCase()) {
    hash = (hash * 31 + char.codePointAt(0)!) % 360_000;
  }
  return hash % 360;
}

export const labelDotColor = (label: string): string => `oklch(0.68 0.16 ${labelHue(label)})`;

export const PRIORITY_BARS = { urgent: 4, high: 3, medium: 2, low: 1 } as const;
export type Priority = keyof typeof PRIORITY_BARS;

export const BOARD_STRIP_CLASS =
  "flex min-h-0 flex-1 snap-x snap-mandatory gap-3 overflow-x-scroll scrollbar-gutter-stable data-dragging:snap-none [[data-resizing]_&]:snap-none rounded-xl outline-none focus-visible:ring-3 focus-visible:ring-ring/50";

export const CARD_CONTAIN = "contain-layout contain-style [content-visibility:auto] [contain-intrinsic-size:auto_6.5rem]";
