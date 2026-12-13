import { AI_REASONING_EFFORTS, AiReasoningEffort } from "../generation/Settings";

/** Composer presentation is deliberately smaller than the compatible engine/wire vocabulary. */
export const LOCAL_REASONING_CHOICES = [AiReasoningEffort.Off, AiReasoningEffort.Low, AiReasoningEffort.Medium, AiReasoningEffort.High, AiReasoningEffort.XHigh] as const;
export type LocalReasoningChoice = (typeof LOCAL_REASONING_CHOICES)[number];

/** Mutually exclusive advertised states; missing metadata must never become non-reasoning or supported. */
export const ReasoningChoiceKind = { Levels: "levels", None: "none", Unknown: "unknown" } as const;
export type ReasoningChoiceKind = (typeof ReasoningChoiceKind)[keyof typeof ReasoningChoiceKind];
export type ReasoningChoiceState =
  | { readonly kind: typeof ReasoningChoiceKind.Levels; readonly efforts: readonly LocalReasoningChoice[]; readonly defaultEffort: LocalReasoningChoice }
  | { readonly kind: typeof ReasoningChoiceKind.None | typeof ReasoningChoiceKind.Unknown; readonly efforts: readonly []; readonly defaultEffort: null };

const NATIVE_SCALE = AI_REASONING_EFFORTS;
type NativeEffort = AiReasoningEffort;
export type ReasoningChoicesInput = {
  readonly supportedEfforts?: unknown;
  readonly mandatory?: unknown;
  readonly defaultEnabled?: unknown;
  readonly defaultEffort?: unknown;
};

const nativeEffort = (value: unknown): value is NativeEffort => NATIVE_SCALE.some((effort) => effort === value);
const supportedOf = (caps: ReasoningChoicesInput): NativeEffort[] => {
  const listed = caps.supportedEfforts;
  const values = listed instanceof Set ? [...listed] : Array.isArray(listed) ? listed : [];
  return NATIVE_SCALE.filter((effort) => values.includes(effort) && !(effort === "off" && caps.mandatory === true));
};

/** Old persisted labels remain readable; saving a new composer choice uses the five local labels. */
export function localReasoningChoice(value: string): string {
  return value === "minimal" ? "low" : value === "max" ? "xhigh" : value;
}

/**
 * Capability-driven effort adapter. Keep supported native/legacy values exactly. Otherwise choose the next supported
 * enabled effort at or above the requested rank, saturating at the highest. Off never becomes enabled reasoning.
 * Thus low/medium/high/xhigh on a low/high/max provider become low/high/high/max. No support is inferred from a name.
 */
export function adaptReasoningEffort(value: string, caps: ReasoningChoicesInput): NativeEffort | undefined {
  if (!nativeEffort(value)) return undefined;
  const supported = supportedOf(caps);
  if (supported.includes(value)) return value;
  if (value === "off") return undefined;
  const enabled = supported.filter((effort) => effort !== "off");
  return enabled.find((effort) => NATIVE_SCALE.indexOf(effort) >= NATIVE_SCALE.indexOf(value)) ?? enabled.at(-1);
}

export function reasoningChoices(caps: ReasoningChoicesInput): ReasoningChoiceState {
  const supported = supportedOf(caps);
  const enabled = supported.some((effort) => effort !== "off");
  if (!enabled) {
    const listed = caps.supportedEfforts;
    const declaredEmpty = Array.isArray(listed) && listed.length === 0 || listed instanceof Set && listed.size === 0;
    return { efforts: [], defaultEffort: null, kind: declaredEmpty || supported.length > 0 ? ReasoningChoiceKind.None : ReasoningChoiceKind.Unknown };
  }
  const efforts = LOCAL_REASONING_CHOICES.filter((effort) => adaptReasoningEffort(effort, caps) !== undefined);
  const declared = typeof caps.defaultEffort === "string" ? localReasoningChoice(caps.defaultEffort) : undefined;
  const defaultEffort = efforts.includes("off") && caps.defaultEnabled === false ? "off" :
    efforts.find((effort) => effort === declared) ?? (efforts.includes("off") && caps.defaultEnabled !== true ? "off" : "medium");
  return { efforts, defaultEffort, kind: ReasoningChoiceKind.Levels };
}
