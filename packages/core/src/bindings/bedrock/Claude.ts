/**
 * Claude on Bedrock: what each generation can do, and how it is asked to think.
 *
 * Anthropic's models differ by generation, not by name, and the generation is in the model id. Every row below was
 * measured in eu-west-1 against the Anthropic inference profiles the platform can reach, one Converse call per cell:
 *
 * | Generation | Examples | Thinking is asked by | Efforts | Thinks when told nothing | Sampling |
 * |---|---|---|---|---|---|
 * | retired | Claude 3 | none | none | none | end of life: every call is rejected |
 * | budget | Sonnet 4, Haiku 4.5, Sonnet 4.5, Opus 4.5 | `thinking: {type: enabled, budget_tokens}` | off, low, medium, high | no | `temperature` 1 and `top_p` >= 0.95 while thinking |
 * | hybrid | Sonnet 4.6, Opus 4.6 | adaptive + `output_config.effort`, or a budget | off, low, medium, high, max | no | as budget |
 * | adaptive | Opus 4.7, Opus 4.8 | adaptive + `output_config.effort` only | off, low ... max, `xhigh` included | no | `temperature` and `top_p` deprecated |
 * | always | Sonnet 5, Opus 5, Sonnet 5.5, Opus 5.5 | adaptive + `output_config.effort` only | low ... max, `xhigh` included; no off | yes | deprecated |
 *
 * `thinking.type.disabled` is rejected by the `always` generation, and sending nothing still thinks, so `off` is not an
 * effort it can honour; it is refused rather than sent and ignored. Adaptive thinking hides its reasoning behind a
 * signature unless asked for a summary, so the binding asks for `display: summarized` by default.
 */

import { AiCallErrorKind } from "../../Errors";
import type { AiCallError } from "../../Errors";
import { aiCallError } from "../../generation/Result";
import { AI_REASONING_EFFORTS, AiReasoningEffort } from "../../generation/Settings";
import type { AiResolvedTextSettings } from "../../generation/Settings";
import { AiErrorCode } from "../../ErrorCodes";

const REGION_PREFIXES: readonly string[] = ["eu.", "us.", "us-gov.", "apac.", "global.", "jp.", "au.", "ca."];
const E = AiReasoningEffort;
// Old names put the version first (`claude-3-5-sonnet`), current ones put the family first
// (`claude-sonnet-4-5-20250929`). A minor version is one digit ending the token: `-2025...` is a date.
const OLD = /^anthropic\.claude-(?<major>\d)(?:-(?<minor>\d))?-(?<family>haiku|sonnet|opus)/;
const NEW = /^anthropic\.claude-(?<family>haiku|sonnet|opus|fable)-(?<major>\d+)(?:-(?<minor>\d)(?=$|[-:]))?/;

/** The budget a named effort gets on a generation that thinks in tokens, not efforts. */
export const BUDGETS: Readonly<Record<string, number>> = { [E.Low]: 1024, [E.Medium]: 4096, [E.High]: 16384 };
export const MIN_BUDGET = 1024;
/** What a budget that collides with `maxOutputTokens` leaves for the answer once it is clamped. */
export const ANSWER_FLOOR = 2048;

export const ClaudeGeneration = {
  Retired: "retired",
  Budget: "budget",
  Hybrid: "hybrid",
  Adaptive: "adaptive",
  Always: "always",
} as const;
export type ClaudeGeneration = (typeof ClaudeGeneration)[keyof typeof ClaudeGeneration];

/** What one Claude model can do, from its generation. */
export type ClaudeProfile = {
  /** `haiku`, `sonnet`, `opus` or `fable`. */
  readonly family: string;
  readonly generation: ClaudeGeneration;
  readonly version: readonly [number, number];
  readonly reasoningEfforts: ReadonlySet<AiReasoningEffort>;
  /** Takes `reasoningBudgetTokens`. */
  readonly reasoningBudget: boolean;
  /** Takes `temperature` and `topP` at all. */
  readonly sampling: boolean;
};

/** Whether the model thinks when told nothing. */
export function thinksByDefault(profile: ClaudeProfile): boolean {
  return profile.generation === ClaudeGeneration.Always;
}

const ADAPTIVE_EFFORTS: readonly AiReasoningEffort[] = [E.Low, E.Medium, E.High, E.XHigh, E.Max];
const PROFILES: Readonly<Record<ClaudeGeneration, readonly [ReadonlySet<AiReasoningEffort>, boolean, boolean]>> = {
  retired: [new Set<AiReasoningEffort>(), false, true],
  budget: [new Set<AiReasoningEffort>([E.Off, E.Low, E.Medium, E.High]), true, true],
  hybrid: [new Set<AiReasoningEffort>([E.Off, E.Low, E.Medium, E.High, E.Max]), true, true],
  adaptive: [new Set<AiReasoningEffort>([E.Off, ...ADAPTIVE_EFFORTS]), false, false],
  always: [new Set<AiReasoningEffort>(ADAPTIVE_EFFORTS), false, false],
};

/**
 * A Bedrock model id without what addresses it: a foundation-model or system inference-profile ARN ends in the id, and a
 * cross-region profile prefixes it (`eu.`, `global.` ...). An application inference-profile ARN ends in an opaque id,
 * which names no model and parses as none.
 */
export function bareModelId(modelId: string): string {
  let id = modelId;
  if (id.startsWith("arn:")) {
    id = id.slice(id.lastIndexOf("/") + 1);
  }
  const prefix = REGION_PREFIXES.find((candidate) => id.startsWith(candidate));
  return prefix === undefined ? id : id.slice(prefix.length);
}

/** Negative when `version` is below `major.minor`, zero when equal, positive when above. */
function compareVersion(version: readonly [number, number], major: number, minor: number): number {
  return version[0] === major ? version[1] - minor : version[0] - major;
}

/** The profile of a Claude model id, with or without a cross-region prefix; `null` for anything that is not Claude. */
export function claudeProfile(modelId: string): ClaudeProfile | null {
  const bare = bareModelId(modelId);
  const match = NEW.exec(bare) ?? OLD.exec(bare);
  if (match === null || match.groups === undefined) {
    return null;
  }
  const version: readonly [number, number] = [Number(match.groups["major"]), Number(match.groups["minor"] ?? 0)];
  let generation: ClaudeGeneration;
  if (compareVersion(version, 3, 7) < 0) {
    generation = ClaudeGeneration.Retired;
  } else if (compareVersion(version, 4, 6) < 0) {
    generation = ClaudeGeneration.Budget;
  } else if (compareVersion(version, 4, 7) < 0) {
    generation = ClaudeGeneration.Hybrid;
  } else if (compareVersion(version, 5, 0) < 0) {
    generation = ClaudeGeneration.Adaptive;
  } else {
    generation = ClaudeGeneration.Always;
  }
  const [reasoningEfforts, reasoningBudget, sampling] = PROFILES[generation];
  return { family: match.groups["family"] as string, generation, version, reasoningEfforts, reasoningBudget, sampling };
}

/**
 * A thinking budget that fits under `maxOutputTokens` (reasoning counts against it): `tokens` when it is below the cap,
 * else clamped so `ANSWER_FLOOR` is left for the answer, and never below `MIN_BUDGET`; `null` when not even the
 * smallest budget fits beside an answer. A setting that does not fit is adjusted, never refused.
 */
export function fittedBudget(tokens: number, maxOutputTokens: number): number | null {
  if (tokens < maxOutputTokens) {
    return tokens;
  }
  const clamped = Math.max(maxOutputTokens - ANSWER_FLOOR, MIN_BUDGET);
  return clamped < maxOutputTokens ? clamped : null;
}

function refused(message: string): AiCallError {
  return aiCallError({ kind: AiCallErrorKind.Request, code: AiErrorCode.UnsupportedSetting, message, retryable: false });
}

/** `additionalModelRequestFields`: the wire's own field names. */
export type RequestFields = Record<string, unknown>;

/**
 * `additionalModelRequestFields` for this call's reasoning, or why the call cannot be made.
 *
 * Also enforces the sampling rules thinking imposes, because Bedrock only reports them after the call: an unsupported
 * knob is refused here, never dropped.
 */
export function requestFields(
  profile: ClaudeProfile,
  settings: AiResolvedTextSettings,
  options: { readonly display?: string } = {},
): RequestFields | AiCallError {
  const display = options.display ?? "summarized";
  const effort = settings.reasoning;
  const name = `Claude ${profile.version[0]}.${profile.version[1]}`;
  if (effort !== undefined && !profile.reasoningEfforts.has(effort)) {
    const allowed = AI_REASONING_EFFORTS.filter((e) => profile.reasoningEfforts.has(e)).join(", ") || "none";
    return refused(`${name} takes reasoning=${allowed}, not ${effort}`);
  }
  if (settings.reasoningBudgetTokens !== undefined && !profile.reasoningBudget) {
    return refused(`${name} thinks by effort, not by budget: reasoning_budget_tokens`);
  }
  if (!profile.sampling && (settings.temperature !== undefined || settings.topP !== undefined)) {
    return refused(`${name} takes no temperature or top_p`);
  }
  if (compareVersion(profile.version, 4, 1) >= 0 && settings.temperature !== undefined && settings.topP !== undefined) {
    return refused(`${name} takes temperature or top_p, not both`);
  }
  const thinking = effort === undefined ? thinksByDefault(profile) : effort !== AiReasoningEffort.Off;
  if (thinking && settings.temperature !== undefined && settings.temperature !== 1.0) {
    return refused(`${name} takes temperature=1 or none while thinking`);
  }
  if (thinking && settings.topP !== undefined && settings.topP < 0.95) {
    return refused(`${name} takes top_p >= 0.95 or none while thinking`);
  }
  if (effort === undefined || effort === AiReasoningEffort.Off) {
    // The model's own default; for a generation with `off`, that is no thinking.
    return {};
  }
  const budgetForm =
    profile.generation === ClaudeGeneration.Budget ||
    (profile.generation === ClaudeGeneration.Hybrid && settings.reasoningBudgetTokens !== undefined);
  if (budgetForm) {
    const tokens = settings.reasoningBudgetTokens ?? BUDGETS[effort] ?? MIN_BUDGET;
    if (tokens < MIN_BUDGET) {
      return refused(`${name} thinks in a budget of ${tokens} tokens, which must be at least ${MIN_BUDGET}`);
    }
    const fitted = fittedBudget(tokens, settings.maxOutputTokens);
    if (fitted !== tokens) {
      console.warn(
        `${name}: a reasoning budget of ${tokens} tokens does not fit maxOutputTokens=${settings.maxOutputTokens}; ` +
          `thinking in ${fitted ?? "none"}`,
      );
    }
    if (fitted === null) {
      // No budget fits beside an answer: the call is made without thinking, never refused.
      return {};
    }
    return { thinking: { type: "enabled", budget_tokens: fitted } };
  }
  return { thinking: { type: "adaptive", display }, output_config: { effort } };
}
