
export const SAME_VECTOR_TOLERANCE = 1e-3;
export const SAME_INPUT_COSINE = 0.999;

export function norm(vector: readonly number[]): number {
  return Math.sqrt(vector.reduce((sum, value) => sum + value * value, 0));
}

export function cosine(a: readonly number[], b: readonly number[]): number {
  if (a.length !== b.length) {
    throw new Error(`cosine: dimensions differ (${a.length} and ${b.length})`);
  }
  const dot = a.reduce((sum, value, index) => sum + value * (b[index] as number), 0);
  return dot / (norm(a) * norm(b));
}

export const BATCH_TEXTS = ["The cat sat on the mat.", "Quarterly revenue grew by four percent.", "How do I reset my password?"] as const;

export const TITAN_V2_DEFAULT_DIMENSIONS = 1024;

export function withinTolerance(a: readonly number[], b: readonly number[], tolerance: number = SAME_VECTOR_TOLERANCE): boolean {
  return a.length === b.length && a.every((value, index) => Math.abs(value - (b[index] as number)) <= tolerance);
}
