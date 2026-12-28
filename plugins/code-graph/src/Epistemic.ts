import { EpistemicTier, ImpactRisk, MAX_UNCERTAINTY_NOTE_CHARS } from "./Names";
import type { CallerCertainty, CallerCertaintyInput } from "./Types";

function clampUncertaintyNote(note: string): string {
  if (note.length <= MAX_UNCERTAINTY_NOTE_CHARS) {
    return note;
  }
  return `${note.slice(0, MAX_UNCERTAINTY_NOTE_CHARS - 3)}...`;
}

function baseRiskFromCallerCount(count: number): ImpactRisk {
  if (count <= 4) {
    return ImpactRisk.Low;
  }
  if (count <= 14) {
    return ImpactRisk.Medium;
  }
  if (count <= 49) {
    return ImpactRisk.High;
  }
  return ImpactRisk.Critical;
}

function describeGaps(input: CallerCertaintyInput): readonly string[] {
  const parts: string[] = [];
  if (!input.targetFileFresh) {
    parts.push("drifted target");
  }
  if (input.rgResidualCount > 0) {
    parts.push(`${input.rgResidualCount} rg residual`);
  }
  if (input.unresolvedBoundaryCount > 0) {
    parts.push(`${input.unresolvedBoundaryCount} dynamic`);
  }
  if (input.missedScopeCount > 0) {
    parts.push(`${input.missedScopeCount} missed`);
  }
  return parts;
}

export function classifyCallerCertainty(input: CallerCertaintyInput): CallerCertainty {
  if (!input.targetIndexed || !input.indexReady) {
    return {
      tier: EpistemicTier.Unverified,
      risk: ImpactRisk.Unknown,
      note: clampUncertaintyNote("Target not indexed or index not ready; verify callers with grep and file_read."),
    };
  }

  const gapParts = describeGaps(input);
  const gapDetected = gapParts.length > 0;
  const count = input.staticCallerCount;

  if (count <= 0) {
    if (!gapDetected) {
      return {
        tier: EpistemicTier.ExactZero,
        risk: ImpactRisk.Low,
        note: clampUncertaintyNote(
          "Confirmed 0 static callers and 0 lexical/dynamic residual references in indexed scope.",
        ),
      };
    }
    return {
      tier: EpistemicTier.LowerBound,
      risk: ImpactRisk.Unknown,
      note: clampUncertaintyNote(`0 static callers, but residual gaps remain (${gapParts.join(", ")}).`),
    };
  }

  const baseRisk = baseRiskFromCallerCount(count);
  if (!gapDetected) {
    return {
      tier: EpistemicTier.Exact,
      risk: baseRisk,
      note: clampUncertaintyNote("Static callers and lexical residual check agree."),
    };
  }

  return {
    tier: EpistemicTier.LowerBound,
    risk: baseRisk === ImpactRisk.Low ? ImpactRisk.Medium : baseRisk,
    note: clampUncertaintyNote(`${count} static callers; lower bound (${gapParts.join(", ")}).`),
  };
}
