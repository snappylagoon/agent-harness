import { useCallback, useState } from "react";

export function useDetail<T>(): { readonly shown: T | null; readonly show: (item: T) => void; readonly hide: () => void } {
  const [shown, setShown] = useState<T | null>(null);
  const show = useCallback((item: T): void => setShown(item), []);
  const hide = useCallback((): void => setShown(null), []);
  return { shown, show, hide };
}
