import { Locale } from "@agent-harness/i18n";
import { readPluginState, writePluginState } from "../../lib/PluginState";

export const LanguagePreference = { System: "system", English: Locale.English, Pseudo: Locale.Pseudo } as const;
export type LanguagePreference = typeof LanguagePreference[keyof typeof LanguagePreference];

export function languagePreference(value: unknown, development: boolean): LanguagePreference {
  return value === LanguagePreference.English || (development && value === LanguagePreference.Pseudo) ? value : LanguagePreference.System;
}

export function readLanguagePreference(development: boolean): LanguagePreference {
  return languagePreference(readPluginState<unknown>("app", "language"), development);
}

export function saveLanguagePreference(preference: LanguagePreference): void {
  writePluginState("app", "language", preference);
}

/** Platform detection is optional: blocked or absent browser APIs keep English usable. */
export function detectLanguages(): readonly string[] {
  try { return navigator.languages?.length ? [...navigator.languages] : navigator.language ? [navigator.language] : []; }
  catch { return []; }
}

export const explicitLanguage = (preference: LanguagePreference): string | undefined => preference === LanguagePreference.System ? undefined : preference;
