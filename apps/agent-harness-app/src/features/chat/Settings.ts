
export const MODEL_LABEL = "model";
export const REASONING_LABEL = "reasoning";

export type ModelChoice = { readonly model: string; readonly reasoning: string };

export const NO_CHOICE: ModelChoice = { model: "", reasoning: "" };

export const choiceOf = (labels: Readonly<Record<string, string>> | undefined): ModelChoice => ({ model: labels?.[MODEL_LABEL] ?? "", reasoning: labels?.[REASONING_LABEL] ?? "" });

export const labelsForModel = (model: string | null, reasoning = ""): Record<string, string> => ({
  ...(model === null || model === "" ? {} : { [MODEL_LABEL]: model }),
  ...(reasoning === "" ? {} : { [REASONING_LABEL]: reasoning }),
});

export function withChoice(labels: Readonly<Record<string, string>> | undefined, choice: ModelChoice): Record<string, string> {
  const { [MODEL_LABEL]: _model, [REASONING_LABEL]: _reasoning, ...rest } = labels ?? {};
  void _model;
  void _reasoning;
  return { ...rest, ...labelsForModel(choice.model, choice.reasoning) };
}

export function turnSettings(labels: Readonly<Record<string, string>> | undefined): Record<string, unknown> | undefined {
  const { model, reasoning } = choiceOf(labels);
  if (model === "" && reasoning === "") {
    return undefined;
  }
  return { generation: { text: { ...(model === "" ? {} : { model }), ...(reasoning === "" ? {} : { reasoning }) } } };
}
