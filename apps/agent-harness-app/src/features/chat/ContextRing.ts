// The pure parts of the composer's radial context indicator: the used fraction, the dash offset of the arc and the colour that goes from
// the neutral token into the destructive one between 80 and 100 percent.

/** The ring is red-ward from this fraction of the window. */
export const RING_WARN_FROM = 0.8;

export const RING_SIZE = 20;
export const RING_STROKE = 2.5;
export const RING_RADIUS = (RING_SIZE - RING_STROKE) / 2;
export const RING_CIRCUMFERENCE = 2 * Math.PI * RING_RADIUS;

const clamp01 = (value: number): number => Math.min(1, Math.max(0, value));

/** Tokens over the window, clamped to 0..1; null when the window is unknown (or not positive). */
export function ringFraction(tokens: number, window: number | null): number | null {
  if (window === null || !(window > 0) || !Number.isFinite(tokens)) {
    return null;
  }
  return clamp01(tokens / window);
}

/** The dash offset that leaves `fraction` of the circle drawn; a null fraction draws nothing. */
export function ringDashOffset(fraction: number | null, circumference: number = RING_CIRCUMFERENCE): number {
  return circumference * (1 - (fraction ?? 0));
}

/** 0 up to 80 percent, then linear to 1 at 100 percent. */
export function ringWarnT(fraction: number | null): number {
  return fraction === null ? 0 : clamp01((fraction - RING_WARN_FROM) / (1 - RING_WARN_FROM));
}

/** The arc colour: the primary token, mixed into the destructive token by `t` (in percent, rounded to a whole number). */
export function ringColor(t: number): string {
  const percent = Math.round(clamp01(t) * 100);
  return percent === 0 ? "var(--primary)" : `color-mix(in oklab, var(--destructive) ${percent}%, var(--primary))`;
}
