import { useEffect, useRef, useState } from "react";
import type { ReactNode } from "react";

// The items of a collection in the settings (a table or a grid) in a box that scrolls: the first page is drawn, and the next one is added when the person
// scrolls near the bottom (or at once, while the first pages do not fill the box). A new search or filter (`resetKey`) starts again from the first page.
// The box takes all the height left under the toolbar: `flex-1`, and every ancestor up to the settings panel is a flex column (the `.settings-body` rule in layout/shell-surfaces.css), so
// the scrollbar spans that whole area at any window height; a short list leaves the rest empty and does not stretch its rows.

/** How many items one page holds. */
export const PAGE_SIZE = 30;

/** How close to the bottom (in pixels) the next page is added. */
const NEAR_BOTTOM = 160;

export function ScrollPages<T>({ items, resetKey, pageSize = PAGE_SIZE, children }: { readonly items: readonly T[]; readonly resetKey: string; readonly pageSize?: number; readonly children: (visible: readonly T[]) => ReactNode }) {
  const [count, setCount] = useState(pageSize);
  const [seen, setSeen] = useState(resetKey);
  const box = useRef<HTMLDivElement>(null);
  if (seen !== resetKey) {
    setSeen(resetKey);
    setCount(pageSize);
  }
  const more = count < items.length;
  const fill = (): void => {
    const element = box.current;
    if (element !== null && more && element.scrollHeight - element.scrollTop - element.clientHeight <= NEAR_BOTTOM) {
      setCount((now) => now + pageSize);
    }
  };
  // a page that does not fill the box leaves nothing to scroll: add the next one
  useEffect(fill, [count, items.length, more]);
  return (
    <div ref={box} onScroll={fill} data-slot="scroll-pages" data-shown={Math.min(count, items.length)} data-total={items.length} className="min-h-48 flex-1 overflow-y-auto pr-1">
      {children(items.slice(0, count))}
    </div>
  );
}
