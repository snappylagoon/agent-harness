import { useCallback, useEffect, useState } from "react";

export const isShown = (message: string | null, dismissed: string | null): boolean => message !== null && message !== dismissed;

export function useDismissible(message: string | null): { shown: boolean; dismiss: () => void } {
  const [dismissed, setDismissed] = useState<string | null>(null);
  useEffect(() => {
    if (message === null) {
      setDismissed(null);
    }
  }, [message]);
  const dismiss = useCallback(() => setDismissed(message), [message]);
  return { shown: isShown(message, dismissed), dismiss };
}
