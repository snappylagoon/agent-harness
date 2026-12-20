
export const SIDEBAR_MIN = 240;
export const SIDEBAR_MAX = 640;
export const SIDEBAR_DEFAULT = 320;
export const KEY_STEP = 16;

export type Point = { readonly x: number; readonly y: number };
export type Size = { readonly width: number; readonly height: number };

const between = (value: number, low: number, high: number): number => Math.min(Math.max(value, low), Math.max(low, high));

export function clampWidth(width: number, viewport: number): number {
  const wanted = Number.isFinite(width) ? width : SIDEBAR_DEFAULT;
  return Math.round(between(wanted, SIDEBAR_MIN, Math.min(SIDEBAR_MAX, viewport * 0.6)));
}

export function clampPoint(point: Point, size: Size, viewport: Size): Point {
  const x = Number.isFinite(point.x) ? point.x : 0;
  const y = Number.isFinite(point.y) ? point.y : 0;
  return { x: Math.round(between(x, 0, viewport.width - size.width)), y: Math.round(between(y, 0, viewport.height - size.height)) };
}

export function readPoint(value: unknown): Point | null {
  if (typeof value !== "object" || value === null) {
    return null;
  }
  const { x, y } = value as Record<string, unknown>;
  return typeof x === "number" && typeof y === "number" && Number.isFinite(x) && Number.isFinite(y) ? { x, y } : null;
}

export const sidebarEntryKey = (entryId: string, ctx: { readonly sessionId?: string; readonly projectId?: string }): string => `${entryId}|${ctx.sessionId ?? ""}|${ctx.projectId ?? ""}`;

export const RIGHT_WIDTH_VARIABLE = "--right-sidebar-width";
