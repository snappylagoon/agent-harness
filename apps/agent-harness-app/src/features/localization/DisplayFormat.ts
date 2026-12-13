import { useLocalization } from "@agent-harness/i18n/react";
import { formatBytes, formatRelative, formatShort, formatTime } from "../../lib/Format";
import type { DisplayPreferences } from "../../lib/Format";

/** React consumers subscribe to the owning provider; pure helpers accept options. */
export function useDisplayFormat(preferences: DisplayPreferences = {}) {
  const { engine, state } = useLocalization();
  const options = { ...preferences, translate: engine.t };
  return {
    formatBytes: (bytes: number) => formatBytes(bytes, options),
    formatShort: (iso: string, now?: number) => formatShort(iso, now, options),
    formatRelative: (iso: string, now?: number) => formatRelative(iso, now, { ...options, regionLocale: preferences.regionLocale ?? state.locale }),
    // Keep the existing system region/timezone date default independent of language.
    formatTime: (iso: string | null | undefined) => formatTime(iso, options),
  };
}
