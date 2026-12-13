import { createContext, useContext, useState, useCallback, useEffect, useRef, type ReactNode } from "react";
import { I18nProvider } from "@lingui/react";
import type { Localization, LocaleState } from "./Engine";

export { I18nProvider, useLingui, Trans } from "@lingui/react";
const Context = createContext<{
  engine: Localization;
  state: LocaleState;
  activate: (preference?: string) => Promise<LocaleState>;
} | null>(null);
type ProviderLifecycle = { engine: Localization; controller: AbortController };

/** Own the engine lifecycle here; create one engine per mounted app/test. */
export function LocalizationProvider({ engine, children }: { engine: Localization; children: ReactNode }) {
  const [state, setState] = useState(engine.getState);
  const lifecycle = useRef<ProviderLifecycle | undefined>(undefined);
  // Promise results describe when they settled; newer intent may already own the engine.
  const publish = useCallback((owner: ProviderLifecycle) => {
    if (lifecycle.current !== owner || owner.controller.signal.aborted) return;
    setState((previous) => lifecycle.current === owner && !owner.controller.signal.aborted ? owner.engine.getState() : previous);
  }, []);
  useEffect(() => {
    const controller = new AbortController();
    const owner = { engine, controller };
    lifecycle.current = owner;
    const pending = engine.initialize(controller.signal);
    publish(owner);
    void pending.then(() => publish(owner));
    return () => { controller.abort(); engine.cancel(); lifecycle.current = undefined; };
  }, [engine, publish]);
  const activate = useCallback(async (preference?: string) => {
    const owner = lifecycle.current;
    if (!owner || owner.engine !== engine || owner.controller.signal.aborted) return engine.getState();
    const pending = engine.activate(preference, owner.controller.signal);
    publish(owner);
    await pending;
    publish(owner);
    return engine.getState();
  }, [engine, publish]);
  return <Context.Provider value={{ engine, state, activate }}><I18nProvider i18n={engine.i18n}>{children}</I18nProvider></Context.Provider>;
}
export function useLocalization() {
  const context = useContext(Context);
  if (!context) throw new Error("useLocalization requires LocalizationProvider");
  return context;
}
