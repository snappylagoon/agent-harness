// The numbers the plugin surfaces share: the right column's width limits and the floating widget's clamp to the window. Pure, so a test can
// table them without a layout engine.

export const SIDEBAR_MIN = 240;
export const SIDEBAR_MAX = 640;
export const SIDEBAR_DEFAULT = 320;
/** One arrow key press on the resize handle or on a floating widget's handle. */
export const KEY_STEP = 16;

export type Point = { readonly x: number; readonly y: number };
export type Size = { readonly width: number; readonly height: number };

const between = (value: number, low: number, high: number): number => Math.min(Math.max(value, low), Math.max(low, high));

/** The column's width kept between the minimum and the maximum, and never above 60% of the window. A value that is not a number is the default. */
export function clampWidth(width: number, viewport: number): number {
  const wanted = Number.isFinite(width) ? width : SIDEBAR_DEFAULT;
  return Math.round(between(wanted, SIDEBAR_MIN, Math.min(SIDEBAR_MAX, viewport * 0.6)));
}

/** A widget's top-left corner kept inside the window: it never leaves it, and a widget larger than the window sits at 0. */
export function clampPoint(point: Point, size: Size, viewport: Size): Point {
  const x = Number.isFinite(point.x) ? point.x : 0;
  const y = Number.isFinite(point.y) ? point.y : 0;
  return { x: Math.round(between(x, 0, viewport.width - size.width)), y: Math.round(between(y, 0, viewport.height - size.height)) };
}

/** A saved position read defensively: a point of two finite numbers, or null. */
export function readPoint(value: unknown): Point | null {
  if (typeof value !== "object" || value === null) {
    return null;
  }
  const { x, y } = value as Record<string, unknown>;
  return typeof x === "number" && typeof y === "number" && Number.isFinite(x) && Number.isFinite(y) ? { x, y } : null;
}

/**
 * The React key of the open sidebar entry: it changes with the chat and the project, so a module is mounted again when the person opens another chat. A module
 * that read the session from the address once (and never listened to the address) would otherwise keep showing the chat it was first mounted in.
 */
export const sidebarEntryKey = (entryId: string, ctx: { readonly sessionId?: string; readonly projectId?: string }): string => `${entryId}|${ctx.sessionId ?? ""}|${ctx.projectId ?? ""}`;

/** The CSS variable that holds the right column's width on its frame: the frame and the aside read it, and a drag writes it once per frame. */
export const RIGHT_WIDTH_VARIABLE = "--right-sidebar-width";
