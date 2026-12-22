const clamp = (value: number): number => Math.min(1, Math.max(0, value));

/**
 * How much a sticky header owns the top edge of its scroller: 0 = not at all, 1 = fully.
 * It grows over `size` px while the header approaches the edge, stays 1 while the header is stuck,
 * and falls back to 0 while the header leaves at the top.
 */
export function headerCover(headerTop: number, headerBottom: number, viewportTop: number, size: number): number {
  const distance = headerTop - viewportTop;
  if (distance > 0) {
    return size <= 0 ? 0 : clamp(1 - distance / size);
  }
  const height = headerBottom - headerTop;
  // 1px of slack: a stuck header may sit a pixel above the edge and must still count as fully stuck.
  return height <= 0 ? 0 : clamp((headerBottom - viewportTop + 1) / height);
}

/** The strongest cover over a list of header rectangles. */
export function strongestCover(rects: Iterable<{ readonly top: number; readonly bottom: number }>, viewportTop: number, size: number): number {
  let best = 0;
  for (const rect of rects) {
    best = Math.max(best, headerCover(rect.top, rect.bottom, viewportTop, size));
  }
  return best;
}
