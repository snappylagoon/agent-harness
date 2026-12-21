import { useEffect, useRef, useState } from "react";
import type { ReactNode } from "react";

import { ScrollArea } from "@/components/ui/scroll-area";


export const PAGE_SIZE = 30;

export const LOCKED_HEADER = "[&_[data-slot=table-container]]:overflow-visible [&_[data-slot=table-header]_th]:sticky [&_[data-slot=table-header]_th]:top-0 [&_[data-slot=table-header]_th]:z-10 [&_[data-slot=table-header]_th]:bg-background data-[scrolled]:[&_[data-slot=table-header]_th]:shadow-[0_1px_0_var(--border)]";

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
  useEffect(fill, [count, items.length, more]);
  return (
    <ScrollArea fade horizontal className="min-h-48 flex-1" viewportRef={box} onViewportScroll={fill} viewportClassName={`overflow-auto pr-3 ${LOCKED_HEADER}`} viewportProps={{ "data-slot": "scroll-pages", "data-shown": Math.min(count, items.length), "data-total": items.length }}>
      {children(items.slice(0, count))}
    </ScrollArea>
  );
}
