import { setupI18n, type Messages } from "@lingui/core";
import { messages as english } from "./generated/en";
import type { MessageId, MessageValues } from "./generated/Types";
import { Locale, negotiateLocale } from "./Locale";

export const LocaleStatus = { Loading: "loading", Ready: "ready", Failed: "failed" } as const;
export type LocaleState =
  | { status: "ready"; locale: Locale; requestId: number }
  | { status: "loading"; locale: Locale; requestedLocale: Locale; requestId: number }
  | { status: "failed"; locale: Locale; requestedLocale: Locale; requestId: number; error: unknown };
export type LocaleEvent =
  | { type: "requested"; locale: Locale; requestId: number }
  | { type: "loaded"; requestId: number }
  | { type: "cancelled"; requestId: number }
  | { type: "failed"; requestId: number; error: unknown };
export function transitionLocale(state: LocaleState, event: LocaleEvent): LocaleState {
  if (event.type === "requested") return event.requestId <= state.requestId ? state : { status: LocaleStatus.Loading, locale: state.locale, requestedLocale: event.locale, requestId: event.requestId };
  if (state.status !== LocaleStatus.Loading || state.requestId !== event.requestId) return state;
  switch (event.type) {
    case "loaded": return { status: LocaleStatus.Ready, locale: state.requestedLocale, requestId: state.requestId };
    case "cancelled": return { status: LocaleStatus.Ready, locale: state.locale, requestId: state.requestId };
    case "failed": return { ...state, status: LocaleStatus.Failed, error: event.error };
  }
}
export interface LocalePorts {
  detect?: () => readonly string[];
  readPreference?: () => string | undefined;
  writePreference?: (locale: Locale) => void;
}
export interface LocalizationOptions {
  development?: boolean;
  ports?: LocalePorts;
  loadCatalog?: (locale: Locale, signal: AbortSignal) => Promise<Messages>;
}
export type Translate = <Id extends MessageId>(id: Id, ...args: keyof MessageValues[Id] extends never ? [values?: MessageValues[Id]] : [values: MessageValues[Id]]) => string;

export function createLocalization(options: LocalizationOptions = {}) {
  const i18n = setupI18n({ locale: Locale.English, messages: { en: english } });
  let state: LocaleState = { status: LocaleStatus.Ready, locale: Locale.English, requestId: 0 };
  let active: AbortController | undefined;
  let sequence = 0;
  // Platform preferences are advisory; denied storage/platform access falls back offline.
  const detect = () => { try { return options.ports?.detect?.() ?? []; } catch { return []; } };
  const readPreference = () => { try { return options.ports?.readPreference?.(); } catch { return undefined; } };
  const dispatch = (event: LocaleEvent) => { state = transitionLocale(state, event); };
  const cancel = () => {
    active?.abort();
    dispatch({ type: "cancelled", requestId: state.requestId });
    active = undefined;
  };
  const loadCatalog = options.loadCatalog ?? (async (locale) => locale === Locale.English ? english : (await import("./generated/en-XA")).messages);
  const engine = {
    i18n,
    getState: (): LocaleState => state,
    t: ((id: MessageId, values?: Record<string, unknown>) => {
      if (!(id in english)) throw new Error(`Unknown message ID: ${id}`);
      return i18n._(id, values);
    }) as Translate,
    cancel,
    async activate(preference?: string, signal?: AbortSignal): Promise<LocaleState> {
      cancel();
      const requestId = ++sequence;
      const locale = negotiateLocale(preference ? [preference] : detect(), { development: options.development, explicit: preference !== undefined });
      const controller = new AbortController();
      active = controller;
      dispatch({ type: "requested", locale, requestId });
      const abort = () => {
        controller.abort();
        dispatch({ type: "cancelled", requestId });
      };
      signal?.addEventListener("abort", abort, { once: true });
      if (signal?.aborted) abort();
      try {
        if (controller.signal.aborted) return state;
        const catalog = locale === Locale.English ? english : await loadCatalog(locale, controller.signal);
        if (controller.signal.aborted || state.requestId !== requestId) return state;
        i18n.loadAndActivate({ locale, messages: { ...english, ...catalog } });
        dispatch({ type: "loaded", requestId });
        // Persistence failure must not invalidate an already usable activated catalog.
        if (preference !== undefined) options.ports?.writePreference?.(locale);
      } catch (error) {
        if (!controller.signal.aborted) dispatch({ type: "failed", requestId, error });
      } finally {
        signal?.removeEventListener("abort", abort);
        if (active === controller) active = undefined;
      }
      return state;
    },
    initialize(signal?: AbortSignal) {
      return engine.activate(readPreference(), signal);
    },
  };
  return engine;
}
export type Localization = ReturnType<typeof createLocalization>;
