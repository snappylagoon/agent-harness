// What one Gemini model can do, read from its id. Google changes the request surface by generation, not by name:
//
// | Generation | Thinking is asked by | Sampling and penalties | Logprobs | Structured output with tools |
// |---|---|---|---|---|
// | 2.0 and earlier | none | all | yes | no |
// | 2.5 | `thinkingBudget` (tokens; `thinkingLevel` is an error) | all | yes | no |
// | 3 to 3.5 | `thinkingLevel` (`thinkingBudget` is deprecated) | all | deprecated: refused | yes (preview) |
// | 3.6 and later | `thinkingLevel` (`thinkingBudget` is a 400 on 4) | `temperature`, `topP`, `topK` ignored, penalties an error | refused | yes |
//
// The rows are from Google's documentation as read in the session that wrote CONVERTERS.md; every cell not marked there as
// verified is a [U] to settle with a live call (docs/CONVERTERS.md, pending gates). Update the table, not the converter.

export const GeminiThinking = { None: "none", Budget: "budget", Level: "level" } as const;
export type GeminiThinking = (typeof GeminiThinking)[keyof typeof GeminiThinking];

/** The `thinkingBudget` range of a 2.5 model, in tokens. `0` as `min` means thinking can be turned off. */
export type BudgetRange = { readonly min: number; readonly max: number; readonly canDisable: boolean };

export type GeminiProfile = {
  /** `flash`, `flash-lite`, `pro` and so on. */
  readonly family: string;
  readonly version: readonly [number, number];
  readonly thinking: GeminiThinking;
  readonly budget: BudgetRange | null;
  /** `temperature`, `topP` and `topK` are read. */
  readonly sampling: boolean;
  /** `frequencyPenalty` and `presencePenalty` are accepted (later generations answer with an error). */
  readonly penalties: boolean;
  readonly logprobs: boolean;
  /** `MINIMAL` exists as a thinking level. */
  readonly minimalLevel: boolean;
  /** `XHIGH` exists as a thinking level. */
  readonly xhighLevel: boolean;
  /** Function calls and a response schema may be asked in one request. */
  readonly schemaWithTools: boolean;
  /** A function-call turn replayed without its thought signature is a 400 or a `MISSING_THOUGHT_SIGNATURE` finish. */
  readonly requiresSignature: boolean;
};

const ID = /(?:^|\/)gemini-(?<major>\d+)(?:\.(?<minor>\d+))?-(?<family>flash-lite|flash|pro|ultra|nano)/;

function compare(version: readonly [number, number], major: number, minor: number): number {
  return version[0] === major ? version[1] - minor : version[0] - major;
}

/** The `thinkingBudget` range of a 2.5 model by family. [U: exact bounds per model] */
function budgetOf(family: string): BudgetRange {
  switch (family) {
    case "pro":
      return { min: 128, max: 32768, canDisable: false };
    case "flash-lite":
      return { min: 512, max: 24576, canDisable: true };
    default:
      return { min: 0, max: 24576, canDisable: true };
  }
}

/** The profile of a model id (`gemini-2.5-flash`, `models/gemini-3-pro-preview`, a Vertex publisher path); `null` for anything else. */
export function geminiProfile(modelId: string): GeminiProfile | null {
  const match = ID.exec(modelId);
  if (match?.groups === undefined) {
    return null;
  }
  const family = match.groups["family"] as string;
  const version: readonly [number, number] = [Number(match.groups["major"]), Number(match.groups["minor"] ?? 0)];
  const level = compare(version, 3, 0) >= 0;
  const late = compare(version, 3, 6) >= 0;
  const thinking = level ? GeminiThinking.Level : compare(version, 2, 5) >= 0 ? GeminiThinking.Budget : GeminiThinking.None;
  return {
    family,
    version,
    thinking,
    budget: thinking === GeminiThinking.Budget ? budgetOf(family) : null,
    sampling: !late,
    penalties: !late,
    logprobs: !level,
    minimalLevel: level && compare(version, 4, 0) < 0,
    xhighLevel: late,
    schemaWithTools: level,
    requiresSignature: level,
  };
}
