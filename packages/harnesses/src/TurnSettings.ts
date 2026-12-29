import { AiCallErrorKind, AiErrorCode, AiResolvedTextSettingsSchema, aiCallError, aiReasoningEffortToStandard, type AiCallError, type AiResolvedTextSettings } from "@agent-harness/core/Authoring";
import { adaptReasoningEffort, type ReasoningChoicesInput } from "@agent-harness/core/ModelSelection";
import { HARNESS_NAME } from "@agent-harness/core/Identity";

export type TurnSettingsInput = {
  /** The CLI's name for the harness, for messages. */
  readonly label: string;
  /** The model id the CLI takes by itself, or null for the CLI's own default. */
  readonly model: string | null;
  /** The id reported in the resolved settings. */
  readonly reportedModel: string;
  readonly values: Readonly<Record<string, unknown>>;
  /** What the CLI advertises for the chosen model. */
  readonly efforts: ReasoningChoicesInput;
  /** A reasoning choice the model cannot take is an error instead of being rounded to the nearest level. */
  readonly strictEffort?: boolean;
};

export type AppliedTurnSettings = { readonly settings: AiResolvedTextSettings; readonly model: string | null; readonly effort: string | null };

const refuse = (message: string): AiCallError => aiCallError({ kind: AiCallErrorKind.Request, code: AiErrorCode.InvalidRequest, message, retryable: false });

/** One way to apply a session's model and reasoning to a CLI turn: validate, adapt the effort, say why when it cannot be applied. */
export function applyTurnSettings(input: TurnSettingsInput): AppliedTurnSettings | AiCallError {
  const parsed = AiResolvedTextSettingsSchema.safeParse({ modelId: input.reportedModel, maxOutputTokens: 8192, ...input.values });
  if (!parsed.success) return refuse(`Invalid ${input.label} turn settings`);
  let effort: string | null = null;
  if (parsed.data.reasoning !== undefined) {
    const adapted = adaptReasoningEffort(parsed.data.reasoning, input.efforts);
    if (adapted !== undefined) effort = aiReasoningEffortToStandard(adapted);
    else if (input.strictEffort === true) return refuse(`The selected ${input.label} model does not advertise support for this reasoning choice`);
  }
  return { settings: parsed.data, model: input.model, effort };
}

export const isAppliedTurnSettings = (value: AppliedTurnSettings | AiCallError): value is AppliedTurnSettings => "settings" in value;

/** A catalogue address (`provider:model`) names a model the CLI does not have; say so instead of running its default. */
export function catalogueModelRefusal(label: string, model: string): AiCallError {
  return refuse(`${label} runs its own models, not the catalogue model '${model}': choose one of its models in the model picker, or run this on the built-in loop (${HARNESS_NAME})`);
}
