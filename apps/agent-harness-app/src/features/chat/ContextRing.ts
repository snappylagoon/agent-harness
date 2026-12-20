
export const RING_WARN_FROM = 0.8;

export const RING_SIZE = 20;
export const RING_STROKE = 2.5;
export const RING_RADIUS = (RING_SIZE - RING_STROKE) / 2;
export const RING_CIRCUMFERENCE = 2 * Math.PI * RING_RADIUS;

const clamp01 = (value: number): number => Math.min(1, Math.max(0, value));

export function ringFraction(tokens: number, window: number | null): number | null {
  if (window === null || !(window > 0) || !Number.isFinite(tokens)) {
    return null;
  }
  return clamp01(tokens / window);
}

export function ringDashOffset(fraction: number | null, circumference: number = RING_CIRCUMFERENCE): number {
  return circumference * (1 - (fraction ?? 0));
}

export function ringWarnT(fraction: number | null): number {
  return fraction === null ? 0 : clamp01((fraction - RING_WARN_FROM) / (1 - RING_WARN_FROM));
}

export function ringColor(t: number): string {
  const percent = Math.round(clamp01(t) * 100);
  return percent === 0 ? "var(--primary)" : `color-mix(in oklab, var(--destructive) ${percent}%, var(--primary))`;
}
