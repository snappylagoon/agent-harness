// The two stable states are their CSS widths. Drag candidates and legacy storage
// normalize at the same midpoint; there is no expanded resizing range.
export const RAIL_COLLAPSED_WIDTH = 40;
export const RAIL_EXPANDED_WIDTH = 160;
export type RailWidth = typeof RAIL_COLLAPSED_WIDTH | typeof RAIL_EXPANDED_WIDTH;
export const RAIL_WIDTH_KEY = "agent-harness-shell-navigation-width";

export function clampRailWidth(width: number): RailWidth {
  if (!Number.isFinite(width) || width < (RAIL_COLLAPSED_WIDTH + RAIL_EXPANDED_WIDTH) / 2) return RAIL_COLLAPSED_WIDTH;
  return RAIL_EXPANDED_WIDTH;
}

/** Both states saturate outwards and remain reversible inwards. */
export function railWidthAfterKey(_width: number, key: string): RailWidth | null {
  switch (key) {
    case "Home":
    case "ArrowLeft": return RAIL_COLLAPSED_WIDTH;
    case "End":
    case "ArrowRight": return RAIL_EXPANDED_WIDTH;
    default: return null;
  }
}

export function readRailWidth(): RailWidth {
  try { const stored = window.localStorage.getItem(RAIL_WIDTH_KEY); return stored === null ? RAIL_COLLAPSED_WIDTH : clampRailWidth(Number(stored)); } catch { return RAIL_COLLAPSED_WIDTH; }
}

export function saveRailWidth(width: number): void {
  try { window.localStorage.setItem(RAIL_WIDTH_KEY, String(clampRailWidth(width))); } catch { /* width lasts for this window */ }
}
