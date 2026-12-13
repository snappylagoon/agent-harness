import { useCallback, useEffect, useRef, useState } from "react";

import { notifyError } from "./Toast";

/** How long a Copy button shows its tick. */
export const COPIED_MS = 1500;

/**
 * The state of a Copy button: `copy(text)` writes to the clipboard and, when that worked, `copied` is true for 1.5 s (the button shows a
 * tick and says "Copied"). A failure is a toast, as before.
 */
export function useCopied(): { copied: boolean; copy: (text: string) => Promise<void> } {
  const [copied, setCopied] = useState(false);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  useEffect(() => () => {
    if (timer.current !== null) {
      clearTimeout(timer.current);
    }
  }, []);
  const copy = useCallback(async (text: string): Promise<void> => {
    try {
      await navigator.clipboard.writeText(text);
    } catch (error) {
      notifyError(error);
      return;
    }
    setCopied(true);
    if (timer.current !== null) {
      clearTimeout(timer.current);
    }
    timer.current = setTimeout(() => setCopied(false), COPIED_MS);
  }, []);
  return { copied, copy };
}
