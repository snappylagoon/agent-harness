import { useEffect, useRef, useState } from "react";
import type { RefObject } from "react";

// True once the element has come within `MARGIN` of the visible part of its scroll container, and then for good (a card that was seen keeps what it read).
// What a card needs only when it is seen (the caller's own rating of its answer, one call each) is read then, so opening a long thread asks for the cards
// on screen and not for every turn of it. With no `IntersectionObserver` (a test DOM, an old webview) every element counts as near: nothing waits for an event that never comes.

const MARGIN = "600px";

export function useNearViewport<T extends Element>(): { readonly ref: RefObject<T | null>; readonly near: boolean } {
  const ref = useRef<T | null>(null);
  const [near, setNear] = useState(() => typeof IntersectionObserver === "undefined");
  useEffect(() => {
    const element = ref.current;
    if (near || element === null) {
      return;
    }
    const observer = new IntersectionObserver(
      (entries) => {
        if (entries.some((entry) => entry.isIntersecting)) {
          setNear(true);
        }
      },
      { rootMargin: MARGIN },
    );
    observer.observe(element);
    return () => observer.disconnect();
  }, [near]);
  return { ref, near };
}
