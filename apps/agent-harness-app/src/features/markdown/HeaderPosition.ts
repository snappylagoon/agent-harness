export const HeaderPosition = { Flow: "flow", Sticky: "sticky", End: "end" } as const;
export type HeaderPosition = (typeof HeaderPosition)[keyof typeof HeaderPosition];

/** Geometry is the event: flow -> sticky -> end while scrolling down; scrolling up reverses it.
 * Short blocks never acquire a divider. Resize/folding recomputes from the same invariant. */
export function headerPosition(blockTop: number, blockBottom: number, headerHeight: number, viewportTop: number): HeaderPosition {
  if (blockTop >= viewportTop - 0.5) return HeaderPosition.Flow;
  return blockBottom <= viewportTop + headerHeight + 0.5 ? HeaderPosition.End : HeaderPosition.Sticky;
}
