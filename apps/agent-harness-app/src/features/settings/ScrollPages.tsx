import { useEffect, useState } from "react";
import type { ReactNode } from "react";

import { fadeMask } from "../../lib/ScrollEdges";
import { useScrollEdges } from "../../lib/useScrollEdges";

// The items of a collection in the settings (a table or a grid) in a box that scrolls: the first page is drawn, and the next one is added when the person
// scrolls near the bottom (or at once, while the first pages do not fill the box). A new search or filter (`resetKey`) starts again from the first page.
// The box takes all the height left under the toolbar: `flex-1`, and every ancestor up to the settings panel is a flex column (the `.settings-body` rule in layout/shell-surfaces.css), so
// the scrollbar spans that whole area at any window height; a short list leaves the rest empty and does not stretch its rows.

/** How many items one page holds. */
export const PAGE_SIZE = 30;

/** The classes that lock a table header: the wrapper does not scroll by itself, the header cells stick, and a line shows under them while the body is scrolled. */
export const LOCKED_HEADER = "[&_[data-slot=table-container]]:overflow-visible [&_[data-slot=table-header]_th]:sticky [&_[data-slot=table-header]_th]:top-0 [&_[data-slot=table-header]_th]:z-10 [&_[data-slot=table-header]_th]:bg-background data-[scrolled]:[&_[data-slot=table-header]_th]:shadow-[0_1px_0_var(--border)]";

/** How close to the bottom (in pixels) the next page is added. */
const NEAR_BOTTOM = 160;

export function ScrollPages<T>({ items, resetKey, pageSize = PAGE_SIZE, children }: { readonly items: readonly T[]; readonly resetKey: string; readonly pageSize?: number; readonly children: (visible: readonly T[]) => ReactNode }) {
  const [count, setCount] = useState(pageSize);
  const [seen, setSeen] = useState(resetKey);
  const { ref: box, edges, update } = useScrollEdges(true);
  // the height of the locked header (0 in a grid): the top fade starts below it
  const [header, setHeader] = useState(0);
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
  useEffect(() => setHeader(box.current?.querySelector<HTMLElement>("[data-slot=table-header]")?.offsetHeight ?? 0), [box, edges, count, items.length]);
  const mask = fadeMask(edges, undefined, header);
  return (
    <div ref={box} onScroll={() => { fill(); update(); }} data-slot="scroll-pages" data-scrolled={edges.top ? "" : undefined} data-fade-top={edges.top ? "" : undefined} data-fade-bottom={edges.bottom ? "" : undefined} style={mask === undefined ? undefined : { maskImage: mask, WebkitMaskImage: mask }} data-shown={Math.min(count, items.length)} data-total={items.length} className={`min-h-48 flex-1 overflow-y-auto pr-1 ${LOCKED_HEADER}`}>
      {children(items.slice(0, count))}
    </div>
  );
}
