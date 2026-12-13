import { useCallback, useEffect, useState } from "react";

/** Whether a message is still shown: it is hidden only while it is the very text the person dismissed. */
export const isShown = (message: string | null, dismissed: string | null): boolean => message !== null && message !== dismissed;

/**
 * A notice the person can dismiss. It stays dismissed until its message changes (a new failure reads differently) or it goes away and comes
 * back (the action was retried and cleared it). The one home of that rule: every dismissible Alert goes through it.
 */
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
