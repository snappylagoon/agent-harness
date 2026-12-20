import { useCallback, useEffect, useRef, useState } from "react";

import { notifyError } from "./Toast";

export const COPIED_MS = 1500;

export function useCopied(): { copied: boolean; copy: (text: string) => Promise<void>; copyImage: (make: () => Promise<Blob>) => Promise<void> } {
  const [copied, setCopied] = useState(false);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  useEffect(() => () => {
    if (timer.current !== null) {
      clearTimeout(timer.current);
    }
  }, []);
  const write = useCallback(async (perform: () => Promise<void>): Promise<void> => {
    try {
      await perform();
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
  const copy = useCallback((text: string) => write(() => navigator.clipboard.writeText(text)), [write]);
  const copyImage = useCallback((make: () => Promise<Blob>) => write(() => navigator.clipboard.write([new ClipboardItem({ "image/png": make() })])), [write]);
  return { copied, copy, copyImage };
}
