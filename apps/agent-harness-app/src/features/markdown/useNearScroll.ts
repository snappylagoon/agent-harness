import { useCallback, useEffect, useState } from "react";

/** How far outside what is seen an element counts as near. */
const MARGIN = "600px";

/**
 * True once the element has come near what is seen, and from then on. `scrollMargin` grows the clip of the scrolling boxes
 * around it (the transcript), which `rootMargin` alone does not. Without an observer it is true at once.
 */
export function useNearScroll(): readonly [(element: Element | null) => void, boolean] {
  const [element, setElement] = useState<Element | null>(null);
  const [near, setNear] = useState(() => typeof IntersectionObserver === "undefined");
  useEffect(() => {
    if (near || element === null) return;
    const options: IntersectionObserverInit & { readonly scrollMargin: string } = { rootMargin: MARGIN, scrollMargin: MARGIN };
    const observer = new IntersectionObserver((entries) => { if (entries.some((entry) => entry.isIntersecting)) setNear(true); }, options);
    observer.observe(element);
    return () => observer.disconnect();
  }, [near, element]);
  return [useCallback((next: Element | null) => setElement(next), []), near];
}
