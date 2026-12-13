import { createContext, useContext, useState, useCallback, useEffect, type ReactNode } from "react";
import { I18nProvider } from "@lingui/react";
import type { Localization, LocaleState } from "./Engine";

export { I18nProvider, useLingui, Trans } from "@lingui/react";
const Context = createContext<{
  engine: Localization;
  state: LocaleState;
  activate: (preference?: string) => Promise<LocaleState>;
} | null>(null);

/** Own the engine lifecycle here; create one engine per mounted app/test. */
export function LocalizationProvider({ engine, children }: { engine: Localization; children: ReactNode }) {
  const [state, setState] = useState(engine.getState);
  useEffect(() => {
    const controller = new AbortController();
    const pending = engine.initialize(controller.signal);
    setState(engine.getState());
    void pending.then((next) => { if (!controller.signal.aborted) setState(next); });
    return () => { controller.abort(); engine.cancel(); };
  }, [engine]);
  const activate = useCallback(async (preference?: string) => {
    const pending = engine.activate(preference);
    setState(engine.getState());
    const next = await pending;
    setState(next);
    return next;
  }, [engine]);
  return <Context.Provider value={{ engine, state, activate }}><I18nProvider i18n={engine.i18n}>{children}</I18nProvider></Context.Provider>;
}
export function useLocalization() {
  const context = useContext(Context);
  if (!context) throw new Error("useLocalization requires LocalizationProvider");
  return context;
}
