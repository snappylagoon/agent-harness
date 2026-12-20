export const HeaderPosition = { Flow: "flow", Sticky: "sticky", End: "end" } as const;
export type HeaderPosition = (typeof HeaderPosition)[keyof typeof HeaderPosition];

export function headerPosition(blockTop: number, blockBottom: number, headerHeight: number, viewportTop: number): HeaderPosition {
  if (blockTop >= viewportTop - 0.5) return HeaderPosition.Flow;
  return blockBottom <= viewportTop + headerHeight + 0.5 ? HeaderPosition.End : HeaderPosition.Sticky;
}
