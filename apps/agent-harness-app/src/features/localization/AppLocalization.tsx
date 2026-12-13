import { createLocalization, localeMetadata } from "@agent-harness/i18n";
import type { Localization } from "@agent-harness/i18n";
import { LocalizationProvider, useLocalization } from "@agent-harness/i18n/react";
import { createContext, useContext, useEffect, useMemo, useState } from "react";
import type { ReactNode } from "react";
import { detectLanguages, explicitLanguage, languagePreference, LanguagePreference, readLanguagePreference, saveLanguagePreference } from "./Preferences";

type Preference = { preference: LanguagePreference; development: boolean; select: (value: string) => void };
const PreferenceContext = createContext<Preference | null>(null);

function PlatformLocale({ children, development }: { children: ReactNode; development: boolean }) {
  const { state, activate } = useLocalization();
  // User intent is independent of the engine's active/loading/failed catalog state.
  const [preference, setPreference] = useState(() => readLanguagePreference(development));
  useEffect(() => {
    const metadata = localeMetadata(state.locale);
    document.documentElement.lang = metadata.locale;
    document.documentElement.dir = metadata.direction;
  }, [state.locale]);
  useEffect(() => {
    if (preference !== LanguagePreference.System) return;
    const changed = () => {
      // An explicit choice can precede this effect's cleanup in the same event turn.
      if (readLanguagePreference(development) === LanguagePreference.System) void activate();
    };
    window.addEventListener("languagechange", changed);
    return () => window.removeEventListener("languagechange", changed);
  }, [preference, development, activate]);
  const select = (value: string) => {
    const next = languagePreference(value, development);
    saveLanguagePreference(next);
    setPreference(next);
    void activate(explicitLanguage(next));
  };
  return <PreferenceContext.Provider value={{ preference, development, select }}>{children}</PreferenceContext.Provider>;
}

export function AppLocalization({ children, development = import.meta.env?.DEV ?? false, engine: supplied }: { children: ReactNode; development?: boolean; engine?: Localization }) {
  const engine = useMemo(() => supplied ?? createLocalization({ development, ports: {
    detect: detectLanguages,
    readPreference: () => explicitLanguage(readLanguagePreference(development)),
  } }), [development, supplied]);
  return <LocalizationProvider engine={engine}><PlatformLocale development={development}>{children}</PlatformLocale></LocalizationProvider>;
}

export function useLanguagePreference(): Preference {
  const preference = useContext(PreferenceContext);
  if (preference === null) throw new Error("useLanguagePreference requires AppLocalization");
  return preference;
}
