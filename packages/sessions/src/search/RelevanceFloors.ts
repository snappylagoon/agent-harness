/**
 * The default relevance floor of a meaning search, by embedding model. Cosine scores are not comparable across models: the
 * same right fact scored 0.19 on Titan v2, 0.39 on Cohere v3 and 0.53 on nomic, so one number drops the right answer on one
 * model and returns noise on another. Each constant below sits above the unrelated facts seen on that model and below the
 * right ones, from the two live checks (docs/specs/reports/LIVE_SEARCH_CHECK.md, docs/specs/reports/LIVE_BEDROCK_CHECK.md, `memory` (op `search`) rows).
 *
 * A caller's `min_relevance`, or the plugin's `minRelevance`, always replaces the table. The model catalogue (M3) will carry
 * a floor per model; until then this table is the one place that knows them.
 */

type Floor = { readonly family: string; readonly model: RegExp; readonly floor: number };

const FLOORS: readonly Floor[] = [
  // right facts 0.532, 0.610, 0.547 (edges 0.51 to 0.76); unrelated 0.390, 0.401, 0.400 (0.32 to 0.40 in the first report)
  { family: "nomic", model: /nomic-embed/i, floor: 0.42 },
  // right facts 0.186, 0.376, 0.189; unrelated 0.020, 0.012, 0.078, 0.067, 0.055 (negative sims clamp to 0)
  { family: "titan-v2", model: /titan-embed-text-v2/i, floor: 0.12 },
  // right facts 0.387, 0.434, 0.430; unrelated 0.214, 0.160, 0.225, 0.196, 0.298, 0.165
  { family: "cohere-v3", model: /cohere\.embed-(?:english|multilingual)-v3/i, floor: 0.34 },
  // right facts 0.223, 0.324, 0.374; unrelated 0.047, -0.040, 0.084, 0.076, 0.074, 0.065
  { family: "cohere-v4", model: /cohere\.embed-v4/i, floor: 0.15 },
];

/**
 * Any other model (qwen3-embedding measured 0.56 to 0.77 for right facts and 0.32 to 0.40 for unrelated ones, like nomic): the
 * nomic floor, the one the first live check set.
 */
export const DEFAULT_MEANING_FLOOR = 0.42;

/** The floor of a meaning search made with `model` (`<provider>:<id>`, or an id), or the default for a model not measured. */
export function meaningFloorOf(model: string | null | undefined): number {
  if (model === null || model === undefined) {
    return DEFAULT_MEANING_FLOOR;
  }
  return FLOORS.find((one) => one.model.test(model))?.floor ?? DEFAULT_MEANING_FLOOR;
}

/** The families that have a measured floor, for a test or a doc. */
export function floorFamilies(): readonly { readonly family: string; readonly floor: number }[] {
  return FLOORS.map(({ family, floor }) => ({ family, floor }));
}
