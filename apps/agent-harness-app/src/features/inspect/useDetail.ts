import { useCallback, useState } from "react";

/** The one item a page shows in its `DetailDialog`: `show(item)` opens it, `hide()` closes it, `shown` is the item or null. */
export function useDetail<T>(): { readonly shown: T | null; readonly show: (item: T) => void; readonly hide: () => void } {
  const [shown, setShown] = useState<T | null>(null);
  const show = useCallback((item: T): void => setShown(item), []);
  const hide = useCallback((): void => setShown(null), []);
  return { shown, show, hide };
}
