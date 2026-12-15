import { useCallback, useState, useSyncExternalStore } from "react";

// Where a group's "+" sits: directly after the last tab while the tabs fit, at the strip's far right (beside the overflow count) once they need to scroll.
//
//   state     event (a measurement of the strip)               next
//   fit       tabs + "+" no longer fit the room for tabs        overflow
//   overflow  tabs + "+" fit again                              fit
//   (the "+" is counted in both states, so its own move never changes the measure: no flip-flop)
//
// The measure is taken by `bindOverflowList` (`OverflowList.ts`), which already watches the strip; this module holds the pure decision, the DOM read and the small store the "+" reads.

export const StripMode = { Fit: "fit", Overflow: "overflow" } as const;
export type StripMode = (typeof StripMode)[keyof typeof StripMode];

/** What the strip measures, in pixels: its width, what the other parts (pre, left and right actions without the "+" and the count) take, the full width of the tabs, and the "+". */
export type StripMeasure = { readonly stripWidth: number; readonly reservedWidth: number; readonly tabsWidth: number; readonly plusWidth: number };

/** The tabs fit (the "+" follows the last tab) when they and the "+" together fit the room left by the other parts. Exactly full still fits. */
export const stripModeOf = (measure: StripMeasure): StripMode =>
  measure.tabsWidth + measure.plusWidth <= measure.stripWidth - measure.reservedWidth ? StripMode.Fit : StripMode.Overflow;

export const STRIP = { strip: ".dv-tabs-and-actions-container", tabs: ".dv-tabs-container", void: ".dv-void-container", plus: "[data-dock-plus]", count: ".dv-tabs-overflow-dropdown-root" } as const;

/** The default width of the "+" before it is on screen: the chrome control. */
const PLUS_FALLBACK = 32;

/** Read a strip: its parts, but for the tab list and the void, count as reserved; the "+" and the overflow count are taken out of the actions' room (they are decided here). */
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

/** Record a strip's mode; subscribers are told only when it changed. */
export function setStripMode(strip: HTMLElement, mode: StripMode): void {
  if (modes.get(strip) === mode) return;
  modes.set(strip, mode);
  for (const listener of [...listeners]) listener();
}

const subscribe = (listener: () => void): (() => void) => {
  listeners.add(listener);
  return () => void listeners.delete(listener);
};

/** For a header action: the mode of the strip it is drawn in. `ref` goes on an element inside the action; the default is Fit until the strip is measured. */
export function useStripMode(): { readonly ref: (element: HTMLElement | null) => void; readonly mode: StripMode } {
  const [strip, setStrip] = useState<HTMLElement | null>(null);
  const mode = useSyncExternalStore(subscribe, () => stripModeOfElement(strip), () => StripMode.Fit);
  const ref = useCallback((element: HTMLElement | null): void => {
    if (element !== null) setStrip(element.closest<HTMLElement>(STRIP.strip));
  }, []);
  return { ref, mode };
}
