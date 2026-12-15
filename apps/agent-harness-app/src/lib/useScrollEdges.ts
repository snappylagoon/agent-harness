import { useCallback, useEffect, useRef, useState } from "react";

import { NO_EDGES, sameEdges, scrollEdges } from "./ScrollEdges";
import type { ScrollEdges } from "./ScrollEdges";

/** The edges of a scroll box that have more content beyond them, kept current as it scrolls, resizes or its content changes (the one implementation behind every scroll fade). Call `update` from the box's `onScroll`. */
export function useScrollEdges(enabled: boolean) {
  const ref = useRef<HTMLDivElement>(null);
  const [edges, setEdges] = useState<ScrollEdges>(NO_EDGES);
  const update = useCallback((): void => {
    const node = ref.current;
    if (node !== null) {
      const next = scrollEdges(node);
      setEdges((previous) => (sameEdges(previous, next) ? previous : next));
    }
  }, []);
  useEffect(() => {
    const node = ref.current;
    if (!enabled || node === null) {
      return;
    }
    update();
    const sizes = typeof ResizeObserver === "undefined" ? null : new ResizeObserver(update);
    sizes?.observe(node);
    const changes = typeof MutationObserver === "undefined" ? null : new MutationObserver(() => {
      update();
      for (const child of node.children) {
        sizes?.observe(child);
      }
    });
    changes?.observe(node, { childList: true, subtree: true });
    for (const child of node.children) {
      sizes?.observe(child);
    }
    return () => {
      sizes?.disconnect();
      changes?.disconnect();
    };
  }, [enabled, update]);
  return { ref, edges, update };
}
