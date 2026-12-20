
import { AiCallErrorKind } from "@agent-harness/core/Errors";
import {
  type AiCallError,
  isAiCallError,
  type AiTurn,
  AiRole,
  aiMessageFromText,
  aiMessageToolUses,
  AiToolSchema,
  type AiMessage,
} from "@agent-harness/core";
import { aiToolChoiceNamed } from "@agent-harness/core/generation/Settings";
import type { AiResolvedTextSettings } from "@agent-harness/core/generation/Settings";
import { AiModelPurpose } from "../events/Kinds";
import { aiAgentContextToContext } from "../records/Context";
import { ModelInputSchema } from "../records/ModelInput";
import type { ModelInput } from "../records/ModelInput";
import { AiRoutedSchema, stepMessage } from "../records/Messages";
import type { AiOffer } from "../records/Routing";
import { aiContextSettingsForModel } from "../records/Settings";
import { callModel } from "./ModelCall";
import { AiNode, AiNodeOutput } from "./Node";
import type { AiNodeInput } from "./Node";
import { aiGraphStepPrice } from "./Step";
import type { AiGraphStep } from "./Step";

export const CHOOSE_NEXT = "choose_next";
const MAX_OUTPUT_TOKENS = 512;

export class AssistantRouting extends AiNode {
  override readonly spends: boolean = true;

  constructor() {
    super("assistant_routing");
  }

  async run(input: AiNodeInput, step: AiGraphStep): Promise<AiNodeOutput> {
    const context = input.context;
    const source = step.routedFrom ?? "";
    const offers = step.offers;
    const labels = offers.map((offer) => offer.label);
    const settings = await settingsFor(context.settings, step);
    if (isAiCallError(settings)) {
      return AiNodeOutput.failed(settings);
    }
    const unforced: AiResolvedTextSettings = { ...settings, toolChoice: undefined };
    const attempts = step.unforcedModels.has(settings.modelId) ? [unforced] : [settings, unforced];
    let forcingRefused: string | null = null;
    let result: AiTurn | AiCallError | null = null;
    for (const [index, attempt] of attempts.entries()) {
      const request = requestFor(input, source, offers, attempt);
      if (isAiCallError(request)) {
        return AiNodeOutput.failed(request);
      }
      const last = index === attempts.length - 1;
      result = await callModel(step, request, {
        pass: context.turn.spend.steps,
        purpose: AiModelPurpose.Route,
        node: this.name,
        retryWithout: last ? null : refusedForcing,
      });
      if (!last && isAiCallError(result) && refusedForcing(result)) {
        forcingRefused = attempt.modelId;
        continue;
      }
      break;
    }
    if (result === null) {
      throw new Error("assistant routing made no call");
    }
    if (forcingRefused !== null && !isAiCallError(result)) {
      step.unforcedModels.add(forcingRefused);
    }
    if (isAiCallError(result)) {
      if (result.kind === AiCallErrorKind.Canceled) {
        return AiNodeOutput.canceled(null, { error: result });
      }
      return AiNodeOutput.success([record(source, labels, null, "", settings.modelId, null)]);
    }
    const [chosen, reason] = answerOf(result, labels);
    const cost = await aiGraphStepPrice(step, settings.modelId, result.usage);
    return AiNodeOutput.success([record(source, labels, chosen, reason, settings.modelId, result, cost)]);
  }
}

function record(
  source: string,
  offered: readonly string[],
  chosen: string | null,
  reason: string,
  model: string,
  result: AiTurn | null,
  costUsd: string | null = null,
): AiMessage {
  return stepMessage([
    AiRoutedSchema.parse({
      source,
      chosen,
      offered,
      reason,
      model,
      usage: result !== null ? result.usage : null,
      costUsd,
    }),
  ]);
}

async function settingsFor(base: Parameters<typeof aiContextSettingsForModel>[0], step: AiGraphStep): Promise<AiResolvedTextSettings | AiCallError> {
  const choice = aiToolChoiceNamed(CHOOSE_NEXT);
  if (step.routingModel !== null) {
    return step.generator.textSettings(step.routingModel, { maxOutputTokens: MAX_OUTPUT_TOKENS, toolChoice: choice });
  }
  const plain = aiContextSettingsForModel(base);
  return {
    ...plain,
    toolChoice: choice,
    reasoning: undefined,
    reasoningBudgetTokens: undefined,
    maxOutputTokens: Math.min(plain.maxOutputTokens, MAX_OUTPUT_TOKENS),
  };
}

function requestFor(
  input: AiNodeInput,
  source: string,
  offers: readonly AiOffer[],
  settings: AiResolvedTextSettings,
): ModelInput | AiCallError {
  const context = input.context;
  const choose = AiToolSchema.parse({
    name: CHOOSE_NEXT,
    description: "Say where the work goes next, choosing only from the options you were given.",
    inputSchema: {
      type: "object",
      properties: {
        to: { type: "string", enum: offers.map((offer) => offer.label), description: "the option" },
        reason: { type: "string", description: "why, in one sentence" },
      },
      required: ["to"],
      additionalProperties: false,
    },
  });
  const built = aiAgentContextToContext(context, { tools: [...context.tools, choose] });
  if (isAiCallError(built)) {
    return built;
  }
  const listing = offers.map((offer) => `- \`${offer.label}\`: ${offer.text}`).join("\n");
  const closing = aiMessageFromText(
    AiRole.USER,
    `The step \`${source}\` has finished. Decide where the work goes next. Call the \`${CHOOSE_NEXT}\` tool, and do not answer in text, with one of these options and a one-sentence reason:\n${listing}`,
  );
  return ModelInputSchema.parse({ system: built.system, messages: [...built.messages, closing], tools: built.tools, settings });
}

function answerOf(result: AiTurn, labels: readonly string[]): readonly [string | null, string] {
  for (const use of aiMessageToolUses(result.message)) {
    if (use.name !== CHOOSE_NEXT) {
      continue;
    }
    const chosen = use.input["to"];
    const reason = use.input["reason"];
    if (typeof chosen === "string" && labels.includes(chosen)) {
      return [chosen, typeof reason === "string" ? reason : ""];
    }
  }
  return [null, ""];
}

function refusedForcing(error: AiCallError): boolean {
  return error.kind === AiCallErrorKind.Request;
}

export const ASSISTANT_ROUTING = new AssistantRouting();
