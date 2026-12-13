// Shell rail sizing policy: snap past the compact state so labels are never partly clipped.
export const RAIL_COLLAPSED_WIDTH = 40;
export const RAIL_EXPANDED_WIDTH = 160;
export const RAIL_MAX_WIDTH = 200;
const RAIL_WIDTH_KEY = "agent-harness-shell-navigation-width";

export function clampRailWidth(width: number): number {
  if (!Number.isFinite(width) || width < (RAIL_COLLAPSED_WIDTH + RAIL_EXPANDED_WIDTH) / 2) return RAIL_COLLAPSED_WIDTH;
  return Math.min(RAIL_MAX_WIDTH, Math.max(RAIL_EXPANDED_WIDTH, Math.round(width)));
}

export function railWidthAfterKey(width: number, key: string): number | null {
  switch (key) {
    case "Home": return RAIL_COLLAPSED_WIDTH;
    case "End": return RAIL_MAX_WIDTH;
    case "ArrowRight": return width === RAIL_COLLAPSED_WIDTH ? RAIL_EXPANDED_WIDTH : clampRailWidth(width + 16);
    case "ArrowLeft": return width <= RAIL_EXPANDED_WIDTH ? RAIL_COLLAPSED_WIDTH : Math.max(RAIL_EXPANDED_WIDTH, width - 16);
    default: return null;
  }
}

export function readRailWidth(): number {
  try { const stored = window.localStorage.getItem(RAIL_WIDTH_KEY); return stored === null ? RAIL_COLLAPSED_WIDTH : clampRailWidth(Number(stored)); } catch { return RAIL_COLLAPSED_WIDTH; }
}

export function saveRailWidth(width: number): void {
  try { window.localStorage.setItem(RAIL_WIDTH_KEY, String(width)); } catch { /* width lasts for this window */ }
}
