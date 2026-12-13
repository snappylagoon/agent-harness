/**
 * `assistant_routing`: the node a finished node's results pass through when a model picks where to go next.
 *
 * One node, shared by every node that has offers, added by the graph and never wired by an author. It is entered only when
 * the choice is open (no rule forced a move, an offer is available, the routing is `assistant`, and the budget can afford
 * the call), and it does three things and no more: **choose, record, and route.**
 *
 * 1. It reads the context, which already holds the results of the node that finished (`step.routedFrom`), and the offers
 *    available after it (`step.offers`).
 * 2. It asks the routing model one question, `purpose=route`: a `choose_next` tool whose `to` is limited to the offered
 *    labels, and a `reason`. The call is forced where the provider allows it, and made with the agent's own model unless
 *    `step.routingModel` names another.
 * 3. It writes one `AiRouted` record: the label chosen, or none, the labels offered, the reason and what the call cost.
 *    Nothing else enters the transcript, and no hand-off note is written for the next node.
 *
 * The graph reads the record and transitions into the chosen offer's target. A model that fails, times out, answers no
 * tool call or a label that was not offered is "none", and the graph sends the turn where `rules` would have: that failure
 * is `model.failed` with purpose route, and does not end the turn. A cancel ends it `canceled`, as in `generate`.
 */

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
// a label and a sentence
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
    // a model that will not be forced is asked once without it, and remembered: the answer is still its own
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
        // remembered below, once the unforced attempt shows it was the forcing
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

/**
 * What the routing call is made with: the agent's own settings, or the routing model's, forced to `choose_next`, with no
 * reasoning (a forced tool call and reasoning do not go together) and a short answer.
 */
async function settingsFor(base: Parameters<typeof aiContextSettingsForModel>[0], step: AiGraphStep): Promise<AiResolvedTextSettings | AiCallError> {
  const choice = aiToolChoiceNamed(CHOOSE_NEXT);
  if (step.routingModel !== null) {
    return step.generator.textSettings(step.routingModel, { maxOutputTokens: MAX_OUTPUT_TOKENS, toolChoice: choice });
  }
  // a provider is sent the plain settings
  const plain = aiContextSettingsForModel(base);
  return {
    ...plain,
    toolChoice: choice,
    reasoning: undefined,
    reasoningBudgetTokens: undefined,
    maxOutputTokens: Math.min(plain.maxOutputTokens, MAX_OUTPUT_TOKENS),
  };
}

/** The full context, the tools it already used plus `choose_next`, and one closing message listing the offers. */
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

/** The label the model chose, if it called `choose_next` with one that was offered, and its reason. */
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

/** A provider that rejected the request itself: some models take no forced tool call. */
function refusedForcing(error: AiCallError): boolean {
  return error.kind === AiCallErrorKind.Request;
}

export const ASSISTANT_ROUTING = new AssistantRouting();
