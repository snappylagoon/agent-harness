
export const GeminiThinking = { None: "none", Budget: "budget", Level: "level" } as const;
export type GeminiThinking = (typeof GeminiThinking)[keyof typeof GeminiThinking];

export type BudgetRange = { readonly min: number; readonly max: number; readonly canDisable: boolean };

export type GeminiProfile = {
  readonly family: string;
  readonly version: readonly [number, number];
  readonly thinking: GeminiThinking;
  readonly budget: BudgetRange | null;
  readonly sampling: boolean;
  readonly penalties: boolean;
  readonly logprobs: boolean;
  readonly minimalLevel: boolean;
  readonly xhighLevel: boolean;
  readonly schemaWithTools: boolean;
  readonly requiresSignature: boolean;
};

const ID = /(?:^|\/)gemini-(?<major>\d+)(?:\.(?<minor>\d+))?-(?<family>flash-lite|flash|pro|ultra|nano)/;

function compare(version: readonly [number, number], major: number, minor: number): number {
  return version[0] === major ? version[1] - minor : version[0] - major;
}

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
