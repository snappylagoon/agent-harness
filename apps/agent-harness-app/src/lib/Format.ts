import { createFormatters, createLocalization } from "@agent-harness/i18n";
import type { FormatPreferences, Translate } from "@agent-harness/i18n";

export type DisplayPreferences = Partial<FormatPreferences> & { translate?: Translate };

export function formatTokens(tokens: number): string {
  if (tokens < 1000) {
    return String(tokens);
  }
  const scaled = tokens < 1_000_000 ? [tokens / 1000, "k"] as const : [tokens / 1_000_000, "M"] as const;
  return `${scaled[0] < 100 ? String(Number(scaled[0].toFixed(1))) : String(Math.round(scaled[0]))}${scaled[1]}`;
}

export function formatBytes(bytes: number, preferences: DisplayPreferences = {}): string {
  const translate = preferences.translate ?? createLocalization().t;
  if (bytes < 1024) {
    return translate("app.format.bytes", { size: String(bytes) });
  }
  if (bytes < 1024 * 1024) {
    return translate("app.format.kilobytes", { size: (bytes / 1024).toFixed(1) });
  }
  return translate("app.format.megabytes", { size: (bytes / 1024 / 1024).toFixed(1) });
}

export const formatUsd = (value: string | number | null | undefined): string => (value === null || value === undefined ? "-" : `$${value}`);

export function formatUsdShort(value: string | number | null | undefined): string {
  if (value === null || value === undefined) {
    return "-";
  }
  const n = Number(value);
  if (!Number.isFinite(n) || n <= 0) {
    return `$${n === 0 ? "0" : value}`;
  }
  const exp = Math.floor(Math.log10(n));
  const step = 10 ** (exp - 1);
  const rounded = Math.ceil(Number((n / step).toFixed(6))) * step;
  return `$${rounded.toFixed(Math.max(0, 1 - exp))}`;
}

export function sumDecimals(values: readonly string[]): string {
  const scale = 18;
  let total = 0n;
  for (const value of values) {
    const [whole = "0", fraction = ""] = value.split(".");
    total += BigInt(`${whole}${fraction.padEnd(scale, "0").slice(0, scale)}`);
  }
  const digits = total.toString().padStart(scale + 1, "0");
  const fraction = digits.slice(digits.length - scale).replace(/0+$/, "");
  return `${digits.slice(0, digits.length - scale)}${fraction === "" ? "" : `.${fraction}`}`;
}

export function perMillion(price: string | undefined | null): string | null {
  if (price === undefined || price === null) {
    return null;
  }
  const value = Number(price) * 1_000_000;
  return Number.isFinite(value) ? `$${Number(value.toFixed(4))}` : null;
}

export const formatTime = (iso: string | null | undefined, preferences: DisplayPreferences = {}): string => (iso === null || iso === undefined ? "-" : createFormatters({ regionLocale: preferences.regionLocale ?? Intl.DateTimeFormat().resolvedOptions().locale, ...(preferences.timeZone === undefined ? {} : { timeZone: preferences.timeZone }) }).date(new Date(iso), { year: "numeric", month: "numeric", day: "numeric", hour: "numeric", minute: "numeric", second: "numeric" }));

const RELATIVE_UNITS: readonly (readonly [Intl.RelativeTimeFormatUnit, number])[] = [
  ["second", 60],
  ["minute", 60],
  ["hour", 24],
  ["day", 30],
  ["month", 12],
  ["year", Number.POSITIVE_INFINITY],
];

export function formatShort(iso: string, now: number = Date.now(), preferences: DisplayPreferences = {}): string {
  const then = new Date(iso).getTime();
  if (Number.isNaN(then)) {
    return "-";
  }
  const seconds = Math.max(0, Math.round((now - then) / 1000));
  const translate = preferences.translate ?? createLocalization().t;
  const steps = [
    ["app.format.years", 31_536_000],
    ["app.format.months", 2_592_000],
    ["app.format.weeks", 604_800],
    ["app.format.days", 86_400],
    ["app.format.hours", 3600],
    ["app.format.minutes", 60],
  ] as const;
  for (const [unit, size] of steps) {
    if (seconds >= size) {
      return translate(unit, { count: Math.floor(seconds / size) });
    }
  }
  return translate("app.format.now");
}

export function formatRelative(iso: string, now: number = Date.now(), preferences: DisplayPreferences = {}): string {
  const then = new Date(iso).getTime();
  if (Number.isNaN(then)) {
    return "-";
  }
  let value = Math.round((then - now) / 1000);
  for (const [unit, upTo] of RELATIVE_UNITS) {
    if (Math.abs(value) < upTo) {
      return createFormatters({ regionLocale: preferences.regionLocale ?? "en" }).relativeTime(value, unit, { numeric: "auto" });
    }
    value = Math.round(value / upTo);
  }
  return "-";
}

export function formatCacheHit(usage: { readonly inputTokens: number; readonly cacheReadTokens?: number; readonly cacheWriteTokens?: number }): string | null {
  const read = usage.cacheReadTokens ?? 0;
  const write = usage.cacheWriteTokens ?? 0;
  if (read + write === 0) {
    return null;
  }
  return `${Math.round((read / (usage.inputTokens + read + write)) * 100)}%`;
}
