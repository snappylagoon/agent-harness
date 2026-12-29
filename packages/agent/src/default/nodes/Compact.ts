import { AiCallErrorKind, aiCallError } from "@agent-harness/core/Authoring";
import { type AiMessage, AiErrorCode, OPERATIONS, aiMessageExtensions, roughTokenCounter } from "@agent-harness/core";
import { AiNode, AiNodeOutput } from "../../engine/Node";
import type { AiNodeInput } from "../../engine/Node";
import type { AiGraphStep } from "../../engine/Step";
import type { IAiCancelView } from "../../harness/Services";
import { HookEvent } from "../../hooks/Names";
import { aiAgentContextEstimatedTokens } from "../../records/Context";
import type { AiAgentContext } from "../../records/Context";
import { AiContextCompactedSchema, AiContextCompactedExtension, stepMessage } from "../../records/Messages";
import { operationSettings } from "../../records/Settings";
import { resolveOperation } from "./SideCall";
import { COMPACTION_NODE, compactionFailureMessage, compactionPass, limitsOf } from "../compaction/Pass";
import type { CompactionMade, CompactionOptions, CompactionPass } from "../compaction/Pass";
import { CompactStateKind } from "../compaction/Machine";

/** How much the input has to grow, as a share of the trigger, before a short pass is tried again. */
export const RETRY_GROWTH_SHARE = 0.1;

const COMPACT = OPERATIONS["compaction.context"].id;

/** The block of a pass as the session stores it, or null when the pass made none. */
export function blockToSave(made: CompactionMade | null) {
  return made === null
    ? null
    : {
        content: made.block.text,
        coveredTurnIds: made.coveredTurnIds,
        throughMessageId: made.throughMessageId,
        producedBy: made.block.address,
        tokenCount: made.block.tokens,
        replacedTokenCount: made.block.usage.inputTokens,
        skills: made.block.skills.flatMap((part) => (part.source === null || part.source === undefined ? [] : [String(part.source.name)])),
      };
}

/** What a pass needs of the step that runs it. */
export type CompactStepServices = Pick<
  AiGraphStep,
  "generator" | "prompts" | "redact" | "ids" | "compaction" | "emit" | "clock" | "hooks"
> & { readonly cancellation: IAiCancelView };

/**
 * One pass with its hooks, its stored block and its record. The loop's node and the history replay to an external
 * harness both run it. `messages` is what the turn appends.
 */
export async function compactStep(
  context: AiAgentContext,
  step: CompactStepServices,
  node: string,
  options: CompactionOptions = {},
): Promise<{ readonly pass: CompactionPass; readonly messages: readonly AiMessage[] }> {
  const controller = new AbortController();
  if (step.cancellation.requested !== null) {
    controller.abort();
  } else {
    void step.cancellation.wait().then(() => controller.abort());
  }
  const host = step.compaction;
  const { address } = resolveOperation(context.settings.operations, COMPACT, context.settings.modelId, step.prompts);
  let announced: { readonly tokens: number; readonly limit: number; readonly inTurn: boolean; readonly covers: number; readonly kept: number } | null = null;
  const mode = operationSettings(context.settings.operations, COMPACT).options.trigger_mode;
  const pass = await compactionPass(
    context,
    {
      generator: step.generator,
      prompts: step.prompts,
      redact: step.redact,
      ids: step.ids,
      caller: context.turn.caller,
      signal: controller.signal,
      host,
      runningTurnId: step.emit.turnId,
      report: step.emit,
      now: () => step.clock.now(),
    },
    {
      ...options,
      starting: (about) => {
        announced = about;
        step.hooks.emit(HookEvent.PreCompact, {
          node,
          reason: mode === "every_tokens" ? "over_limit" : "over_ratio",
          scope: about.inTurn ? "tool_loop" : "turns",
          estimated_tokens: about.tokens,
          limit: Math.max(0, about.limit),
          covers: Math.max(1, about.covers),
          kept: about.kept,
          address,
        });
      },
    },
  );
  if (pass.state.kind === CompactStateKind.Cancelled) {
    return { pass, messages: pass.messages };
  }
  const messages = await stored(pass, step);
  const made = pass.made;
  const told = announced as { readonly limit: number; readonly inTurn: boolean } | null;
  if (made !== null && told !== null) {
    step.hooks.emit(HookEvent.PostCompact, {
      node,
      scope: made.inTurn ? "tool_loop" : "turns",
      summary_message_id: made.message.id!,
      covers: made.covers.length,
      kept_messages: made.block.kept.map((one) => one.id),
      skipped_messages: [],
      tokens: made.block.tokens,
      target_tokens: made.block.tokens,
      over_budget: false,
      estimated_tokens_before: pass.tokensBefore,
      estimated_tokens_after: pass.tokensAfter,
      address: made.block.address,
      limit: Math.max(0, told.limit),
    });
  }
  return { pass, messages };
}

/** Stores the block first, so that the record of the pass can name it. */
async function stored(pass: CompactionPass, step: CompactStepServices): Promise<readonly AiMessage[]> {
  const block = blockToSave(pass.made);
  const id = block === null || step.compaction === null ? null : await step.compaction.saveBlock(block);
  if (id === null) {
    return pass.messages;
  }
  const last = pass.messages.at(-1)!;
  const [record] = aiMessageExtensions(last, AiContextCompactedExtension);
  return [...pass.messages.slice(0, -1), stepMessage([AiContextCompactedSchema.parse({ ...record!, activeSummaryId: id })], { id: last.id })];
}

/**
 * The size check before every model call, and the compaction when the input is over the trigger
 * (docs/COMPACTION.md). The settings are read from the context at run time; `compaction.context.enabled` alone turns it off.
 */
export class Compact extends AiNode {
  constructor(options: { readonly name?: string } = {}) {
    super(options.name ?? COMPACTION_NODE);
  }

  async run(input: AiNodeInput, step: AiGraphStep): Promise<AiNodeOutput> {
    const context = input.context;
    if (!operationSettings(context.settings.operations, COMPACT).enabled || (await this.tooSoon(context, step))) {
      return AiNodeOutput.success();
    }
    const { pass, messages } = await compactStep(context, step, this.name);
    if (pass.state.kind === CompactStateKind.Cancelled) {
      return AiNodeOutput.canceled(step.cancellation.requested ?? "canceled", { messages });
    }
    if (pass.state.kind === CompactStateKind.Failed) {
      const error = aiCallError({
        kind: AiCallErrorKind.Request,
        code: AiErrorCode.ContextOverflow,
        message: compactionFailureMessage({ ...pass, state: pass.state }),
        retryable: false,
      });
      return AiNodeOutput.failed(error, messages);
    }
    return AiNodeOutput.success(messages);
  }

  /** After a pass that could not get under the trigger, another one waits until the input grew, unless it cannot be sent. */
  private async tooSoon(context: AiAgentContext, step: AiGraphStep): Promise<boolean> {
    const messages = context.turn.messages;
    const at = messages.findLastIndex((message) => aiMessageExtensions(message, AiContextCompactedExtension).some((record) => record.outcome !== null));
    if (at < 0 || aiMessageExtensions(messages[at]!, AiContextCompactedExtension).at(-1)!.outcome !== "short") {
      return false;
    }
    const { trigger, hardLimit } = await limitsOf(context, step.generator);
    // The growth is counted on the new messages alone: the whole input is counted by the provider or roughly, and the two differ.
    const grown = roughTokenCounter(messages.slice(at + 1).filter((message) => message.role.sent));
    return aiAgentContextEstimatedTokens(context) <= hardLimit && grown < Math.max(1, Math.trunc(trigger * RETRY_GROWTH_SHARE));
  }
}
