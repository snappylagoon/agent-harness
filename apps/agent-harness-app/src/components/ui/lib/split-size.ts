// The share of the sidebar column given to its top pane (Chats), as a fraction 0..1: its bounds, the keys that move it, and where a
// viewer's choice is kept (local storage behind try/catch: a blocked storage keeps the default). Pure, so the table tests need no DOM.

export const SPLIT_KEY = "agent-harness-sidebar-split";
export const SPLIT_DEFAULT = 0.6;
export const SPLIT_STEP = 0.05;

const round = (fraction: number): number => Math.round(fraction * 10000) / 10000;
const unit = (fraction: number): number => Math.min(1, Math.max(0, fraction));

/** The lowest and highest fraction that leave both panes their minimum height; the default (clamped) when the column is too small for both. */
export function fractionBounds(totalPx: number, minTopPx: number, minBottomPx: number): { min: number; max: number } {
  const fallback = unit(SPLIT_DEFAULT);
  if (!Number.isFinite(totalPx) || totalPx <= 0 || minTopPx + minBottomPx > totalPx) {
    return { min: fallback, max: fallback };
  }
  return { min: round(minTopPx / totalPx), max: round(1 - minBottomPx / totalPx) };
}

export function clampFraction(fraction: number, totalPx: number, minTopPx: number, minBottomPx: number): number {
  const { min, max } = fractionBounds(totalPx, minTopPx, minBottomPx);
  return Number.isFinite(fraction) ? round(Math.min(max, Math.max(min, unit(fraction)))) : round(unit(SPLIT_DEFAULT));
}

/** The fraction after a key (Up and Down step, Home and End go to the bounds), or null for a key that does nothing. */
export function fractionAfterKey(fraction: number, key: string, totalPx: number, minTopPx: number, minBottomPx: number): number | null {
  const { min, max } = fractionBounds(totalPx, minTopPx, minBottomPx);
  switch (key) {
    case "ArrowUp":
      return clampFraction(fraction - SPLIT_STEP, totalPx, minTopPx, minBottomPx);
    case "ArrowDown":
      return clampFraction(fraction + SPLIT_STEP, totalPx, minTopPx, minBottomPx);
    case "Home":
      return min;
    case "End":
      return max;
    default:
      return null;
  }
}

/** The stored fraction, or the default for nothing, a non-number, a value outside 0..1, or a blocked storage. */
export function readSplitFraction(): number {
  try {
    const stored = window.localStorage.getItem(SPLIT_KEY);
    if (stored === null || !/^\d*\.?\d+$/.test(stored)) {
      return SPLIT_DEFAULT;
    }
    const value = Number(stored);
    return value >= 0 && value <= 1 ? value : SPLIT_DEFAULT;
  } catch {
    return SPLIT_DEFAULT;
  }
}

export function saveSplitFraction(fraction: number): void {
  try {
    if (fraction === SPLIT_DEFAULT) {
      window.localStorage.removeItem(SPLIT_KEY);
    } else {
      window.localStorage.setItem(SPLIT_KEY, String(fraction));
    }
  } catch {
    // A blocked storage: the split lasts until the window closes.
  }
}
