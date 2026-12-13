// How a model choice travels. `sessions.create` takes no model, and the model of a turn is a setting of the call
// (`settings.generation.text.model`, a `<provider>:<model>` address; the reasoning level is `settings.generation.text.reasoning`, one of the
// engine's `AiReasoningEffort` words). The app records the choice as the session labels `model` and `reasoning`, so any client (the CLI too)
// sees it, and sends it as the call's setting on every turn it starts.

export const MODEL_LABEL = "model";
export const REASONING_LABEL = "reasoning";

/** What the selector chooses: a model address and a reasoning level; "" for either: the agent's own. */
export type ModelChoice = { readonly model: string; readonly reasoning: string };

export const NO_CHOICE: ModelChoice = { model: "", reasoning: "" };

export const choiceOf = (labels: Readonly<Record<string, string>> | undefined): ModelChoice => ({ model: labels?.[MODEL_LABEL] ?? "", reasoning: labels?.[REASONING_LABEL] ?? "" });

/** The labels of a choice (empty values are left out). */
export const labelsForModel = (model: string | null, reasoning = ""): Record<string, string> => ({
  ...(model === null || model === "" ? {} : { [MODEL_LABEL]: model }),
  ...(reasoning === "" ? {} : { [REASONING_LABEL]: reasoning }),
});

/** The labels with this choice laid over them: the session's other labels stay. */
export function withChoice(labels: Readonly<Record<string, string>> | undefined, choice: ModelChoice): Record<string, string> {
  const { [MODEL_LABEL]: _model, [REASONING_LABEL]: _reasoning, ...rest } = labels ?? {};
  void _model;
  void _reasoning;
  return { ...rest, ...labelsForModel(choice.model, choice.reasoning) };
}

/** The `settings` of `turns.start` and the regenerate calls for a session's labels; undefined when the session has no model nor level of its own. */
export function turnSettings(labels: Readonly<Record<string, string>> | undefined): Record<string, unknown> | undefined {
  const { model, reasoning } = choiceOf(labels);
  if (model === "" && reasoning === "") {
    return undefined;
  }
  return { generation: { text: { ...(model === "" ? {} : { model }), ...(reasoning === "" ? {} : { reasoning }) } } };
}
