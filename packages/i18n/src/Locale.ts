export const Locale = { English: "en", Pseudo: "en-XA" } as const;
export type Locale = typeof Locale[keyof typeof Locale];

/** Pseudo is selectable explicitly in development, never from platform preferences. */
export function negotiateLocale(preferences: readonly string[], options: { development?: boolean; explicit?: boolean } = {}): Locale {
  for (const input of preferences) {
    let tag: string;
    try { tag = Intl.getCanonicalLocales(input)[0] ?? ""; } catch { continue; }
    if (tag === Locale.Pseudo) {
      if (options.development && options.explicit) return Locale.Pseudo;
      continue;
    }
    if (tag.split("-")[0] === "en") return Locale.English;
  }
  return Locale.English;
}

/** Metadata supports future RTL adapters; it does not advertise translated catalogs. */
export function localeMetadata(locale: string): { locale: string; direction: "ltr" | "rtl" } {
  const parsed = new Intl.Locale(locale);
  const script = parsed.maximize().script;
  return { locale: parsed.toString(), direction: ["Arab", "Hebr", "Thaa", "Nkoo", "Adlm", "Rohg", "Syrc"].includes(script ?? "") ? "rtl" : "ltr" };
}

export interface FormatPreferences { regionLocale: string; timeZone?: string; currency?: string }
export function createFormatters(preferences: FormatPreferences) {
  const { regionLocale, timeZone, currency } = preferences;
  return {
    number: (value: number, options?: Intl.NumberFormatOptions) => new Intl.NumberFormat(regionLocale, options).format(value),
    date: (value: Date | number, options?: Intl.DateTimeFormatOptions) => new Intl.DateTimeFormat(regionLocale, { timeZone, ...options }).format(value),
    relativeTime: (value: number, unit: Intl.RelativeTimeFormatUnit, options?: Intl.RelativeTimeFormatOptions) => new Intl.RelativeTimeFormat(regionLocale, options).format(value, unit),
    currency: (value: number, code = currency) => {
      if (!code) throw new Error("Currency code is required");
      return new Intl.NumberFormat(regionLocale, { style: "currency", currency: code }).format(value);
    },
  };
}
