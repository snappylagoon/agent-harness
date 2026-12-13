// The sidebar's width in px: its bounds, the keys that move it, and where a viewer's choice is kept (local storage behind try/catch: a
// blocked storage keeps the default). Pure, so the table tests need no DOM.

export const SIDEBAR_WIDTH_KEY = "agent-harness-sidebar-width";
export const SIDEBAR_WIDTH_DEFAULT = 256;
export const SIDEBAR_WIDTH_MIN = 232;
export const SIDEBAR_WIDTH_MAX = 480;
export const SIDEBAR_WIDTH_STEP = 16;

export const clampSidebarWidth = (width: number): number => (Number.isFinite(width) ? Math.min(SIDEBAR_WIDTH_MAX, Math.max(SIDEBAR_WIDTH_MIN, Math.round(width))) : SIDEBAR_WIDTH_DEFAULT);

/** The width after a key (Left and Right step, Home and End go to the bounds), or null for a key that does nothing. */
export function widthAfterKey(width: number, key: string): number | null {
  switch (key) {
    case "ArrowLeft":
      return clampSidebarWidth(width - SIDEBAR_WIDTH_STEP);
    case "ArrowRight":
      return clampSidebarWidth(width + SIDEBAR_WIDTH_STEP);
    case "Home":
      return SIDEBAR_WIDTH_MIN;
    case "End":
      return SIDEBAR_WIDTH_MAX;
    default:
      return null;
  }
}

export function readSidebarWidth(): number {
  try {
    const stored = window.localStorage.getItem(SIDEBAR_WIDTH_KEY);
    return stored === null || !/^\d+$/.test(stored) ? SIDEBAR_WIDTH_DEFAULT : clampSidebarWidth(Number(stored));
  } catch {
    return SIDEBAR_WIDTH_DEFAULT;
  }
}

export function saveSidebarWidth(width: number): void {
  try {
    if (width === SIDEBAR_WIDTH_DEFAULT) {
      window.localStorage.removeItem(SIDEBAR_WIDTH_KEY);
    } else {
      window.localStorage.setItem(SIDEBAR_WIDTH_KEY, String(width));
    }
  } catch {
    // A blocked storage: the width lasts until the window closes.
  }
}
