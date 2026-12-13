/** Pure vector helpers of the embeddings golden tests (G09a to G09c): no model, no I/O. */

/** Default distance between two vectors of the same input: the service is deterministic, the tolerance covers float rounding. */
export const SAME_VECTOR_TOLERANCE = 1e-3;
/** The same text embedded twice must point the same way, even where the values are not bit-identical (Cohere batches). */
export const SAME_INPUT_COSINE = 0.999;

/** The Euclidean length of a vector. */
export function norm(vector: readonly number[]): number {
  return Math.sqrt(vector.reduce((sum, value) => sum + value * value, 0));
}

/** The cosine of the angle between two vectors of one dimension; NaN when either is the zero vector. */
export function cosine(a: readonly number[], b: readonly number[]): number {
  if (a.length !== b.length) {
    throw new Error(`cosine: dimensions differ (${a.length} and ${b.length})`);
  }
  const dot = a.reduce((sum, value, index) => sum + value * (b[index] as number), 0);
  return dot / (norm(a) * norm(b));
}

/** The batch G09a and G09b both send: N texts, so a count of vectors is checked. */
export const BATCH_TEXTS = ["The cat sat on the mat.", "Quarterly revenue grew by four percent.", "How do I reset my password?"] as const;

/** The default vector size of the Titan v2 card (`defaults.dimensions` of `config/model_labs.yaml`): G09a checks it against the card, G09b against this. */
export const TITAN_V2_DEFAULT_DIMENSIONS = 1024;

/** True when two vectors of one dimension differ by at most `tolerance` in every component. */
export function withinTolerance(a: readonly number[], b: readonly number[], tolerance: number = SAME_VECTOR_TOLERANCE): boolean {
  return a.length === b.length && a.every((value, index) => Math.abs(value - (b[index] as number)) <= tolerance);
}
