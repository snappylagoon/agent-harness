import { useEffect, useState } from "react";

/** The height of an element, kept current as it resizes (0 until measured, and where `ResizeObserver` is missing). Pass the element from a callback ref. */
export function useHeight(element: HTMLElement | null): number {
  const [height, setHeight] = useState(0);
  useEffect(() => {
    if (element === null || typeof ResizeObserver === "undefined") {
      return;
    }
    const observer = new ResizeObserver(() => setHeight(element.offsetHeight));
    observer.observe(element);
    setHeight(element.offsetHeight);
    return () => observer.disconnect();
  }, [element]);
  return height;
}
