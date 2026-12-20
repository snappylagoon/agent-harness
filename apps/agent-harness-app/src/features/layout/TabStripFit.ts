import { useCallback, useState, useSyncExternalStore } from "react";


export const StripMode = { Fit: "fit", Overflow: "overflow" } as const;
export type StripMode = (typeof StripMode)[keyof typeof StripMode];

export type StripMeasure = { readonly stripWidth: number; readonly reservedWidth: number; readonly tabsWidth: number; readonly plusWidth: number };

export const stripModeOf = (measure: StripMeasure): StripMode =>
  measure.tabsWidth + measure.plusWidth <= measure.stripWidth - measure.reservedWidth ? StripMode.Fit : StripMode.Overflow;

export const STRIP = { strip: ".dv-tabs-and-actions-container", tabs: ".dv-tabs-container", void: ".dv-void-container", plus: "[data-dock-plus]", count: ".dv-tabs-overflow-dropdown-root" } as const;

const PLUS_FALLBACK = 32;

export function measureStrip(strip: HTMLElement): StripMeasure | null {
  const tabs = strip.querySelector<HTMLElement>(STRIP.tabs);
  if (tabs === null) return null;
  const plus = strip.querySelector<HTMLElement>(STRIP.plus);
  const count = strip.querySelector<HTMLElement>(STRIP.count);
  const plusWidth = plus === null || plus.offsetWidth === 0 ? PLUS_FALLBACK : plus.offsetWidth;
  const scrollable = tabs.parentElement !== null && tabs.parentElement !== strip ? tabs.parentElement : tabs;
  let reserved = 0;
  for (const part of strip.children) {
    if (part === scrollable || part.matches(STRIP.void)) continue;
    reserved += (part as HTMLElement).offsetWidth;
  }
  reserved -= (plus?.offsetWidth ?? 0) + (count?.offsetWidth ?? 0);
  return { stripWidth: strip.clientWidth, reservedWidth: Math.max(0, reserved), tabsWidth: tabs.scrollWidth, plusWidth };
}

const modes = new WeakMap<HTMLElement, StripMode>();
const listeners = new Set<() => void>();

export const stripModeOfElement = (strip: HTMLElement | null): StripMode => (strip === null ? StripMode.Fit : (modes.get(strip) ?? StripMode.Fit));

export function setStripMode(strip: HTMLElement, mode: StripMode): void {
  if (modes.get(strip) === mode) return;
  modes.set(strip, mode);
  for (const listener of [...listeners]) listener();
}

const subscribe = (listener: () => void): (() => void) => {
  listeners.add(listener);
  return () => void listeners.delete(listener);
};

export function useStripMode(): { readonly ref: (element: HTMLElement | null) => void; readonly mode: StripMode } {
  const [strip, setStrip] = useState<HTMLElement | null>(null);
  const mode = useSyncExternalStore(subscribe, () => stripModeOfElement(strip), () => StripMode.Fit);
  const ref = useCallback((element: HTMLElement | null): void => {
    if (element !== null) setStrip(element.closest<HTMLElement>(STRIP.strip));
  }, []);
  return { ref, mode };
}
