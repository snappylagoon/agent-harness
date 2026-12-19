/**
 * `generate`: the tools declared, the request rendered, one model call, and the answer returned.
 *
 * It declares the tools this pass offers (the enabled list, `context.tools`) and records them as an `AiToolsDeclared`:
 * what the model was shown, and which tools the history used that the enabled list no longer holds, or the runtime does
 * not serve, so they reach `context.built` as `unavailable`. The tools a turn declares never shrink, because a provider
 * refuses a history holding a `tool_use` whose tool is no longer declared.
 *
 * It then renders what the model is sent from the context: the sent messages, the skills, and those tools. A context that
 * will not render is its `failed` outcome, with the request's `invalid_context` error. It makes the call, and returns the
 * assistant's message and an `AiGenerated` recording the stop reason, usage, model and this node; the graph appends them
 * and counts the usage.
 *
 * The call itself, with its cancel hold and its events, is `engine/ModelCall`'s: a cancel ends it `canceled` and a failure
 * is `model.failed`. A `content_filter` stop is a failure here, never an answer: Converse reports it as a normal
 * generation; its usage is still recorded.
 *
 * A call that stopped on a cap is recovered before it is a failure (`engine/Recovery`, `generation.recovery`): a tool call
 * cut off by `maxOutputTokens` is asked again once with a higher cap or a lower effort, then answered with an error the
 * model reads; a full context window is asked again once with the largest tool results cut down in what is sent. Only what
 * recovery cannot get past fails the turn. A text answer cut off by `max_tokens` is not final, so it is another pass,
 * logged here.
 */

import { AiCallErrorKind } from "@agent-harness/core/Errors";
import { AiStopReason, aiCallError, isAiCallError, log } from "@agent-harness/core/generation/index";
import { aiMessageSkills, aiMessageToolUses, aiMessageWithId } from "@agent-harness/core/Messages";
import type { AiMessage } from "@agent-harness/core";
import { announceCacheMiss } from "../../engine/CacheMiss";
import { withCachePoint } from "../../engine/Caching";
import { callModel } from "../../engine/ModelCall";
import { AiNode, AiNodeOutput } from "../../engine/Node";
import type { AiNodeInput } from "../../engine/Node";
import { recoverable, recovered } from "../../engine/Recovery";
import { aiGraphStepPrice, emitEvent } from "../../engine/Step";
import type { AiGraphStep } from "../../engine/Step";
import { AiContextBuildingEvent, AiContextBuiltEvent, AiModelPurpose, AiSkillToolsCheckedEvent } from "../../events/Kinds";
import { HookEvent } from "../../hooks/Names";
import { RESUME, aiAgentContextAppended, aiAgentContextInstructionSources, aiAgentContextSystemParts, aiAgentContextToContext } from "../../records/Context";
import type { AiAgentContext } from "../../records/Context";
import { AiGeneratedExtension, AiGeneratedSchema, AiToolsDeclaredSchema, latest, stepMessage } from "../../records/Messages";
import type { AiToolsDeclared } from "../../records/Messages";
import { catalogMessageFor, loadSkillTools } from "../../Catalog";
import { aiToolSetTools } from "../../tools/Toolset";
import { AiErrorCode } from "@agent-harness/core/ErrorCodes";

export class Generate extends AiNode {
  override readonly spends: boolean = true;
  /** A role's own, added to the agent's for the calls this node makes. */
  readonly instructions: string | null;

  constructor(name?: string | null, options: { instructions?: string | null } = {}) {
    super(name ?? "generate");
    this.instructions = options.instructions ?? null;
  }

  /**
   * Fire `instructions_loaded` on the turn's first call: the sources and their sizes, never their text. "First" is read from
   * the transcript (no model call has been recorded this turn), so a turn that waited for a person and was resumed, with
   * hooks of its own, does not announce again.
   */
  private announce(context: AiAgentContext, step: AiGraphStep, pass: number): void {
    if (!step.hooks.active || latest(context.turn.messages, AiGeneratedExtension) !== null) {
      return;
    }
    const sources = aiAgentContextInstructionSources(context, {
      agent: step.agent.id,
      node: this.name,
      instructions: this.instructions,
    });
    if (sources.length > 0) {
      step.hooks.emit(HookEvent.InstructionsLoaded, {
        step: pass,
        sources,
        chars: sources.reduce((sum, source) => sum + source.chars, 0),
      });
    }
  }

  private readonly checkedSkills = new WeakMap<object, Set<string>>();

  /**
   * Every pass: checks any skill loaded in the user's message (text parts with a skill `source`) OR loaded mid-turn via
   * `skills` op `load` (`step.skillsTaken`) that has not been checked yet for this turn's toolset. Each deferred tool in
   * `allowed-tools` / `SKILL_TURN_TOOLS` is loaded from the lazy catalog; the rest is reported by `skill.tools_checked`.
   * Returns the step message that stores the load, or `null`.
   */
  private async loadSkillTools(context: AiAgentContext, step: AiGraphStep): Promise<AiMessage | null> {
    let checked = this.checkedSkills.get(step.toolset);
    if (checked === undefined) {
      checked = new Set<string>();
      this.checkedSkills.set(step.toolset, checked);
    }
    const names = new Set<string>();
    for (const message of context.turn.messages) {
      for (const part of aiMessageSkills(message)) {
        if (part.source !== undefined && !checked.has(part.source.name)) {
          names.add(part.source.name);
        }
      }
    }
    for (const name of step.skillsTaken?.names(step.emit.conversationId) ?? []) {
      if (!checked.has(name)) {
        names.add(name);
      }
    }
    if (names.size === 0) {
      return null;
    }
    for (const name of names) {
      checked.add(name);
    }
    const known = new Set((step.catalog?.servers() ?? []).flatMap((server) => server.tools.map((tool) => tool.name)));
    const skills = [...names].map((name) => ({ name, allowedTools: context.skills.find((skill) => skill.name === name)?.allowedTools ?? null }));
    const { message, results } = loadSkillTools(step.toolset, skills, known);
    for (const result of results) {
      if (result.load.length > 0 || result.unavailable.length > 0) {
        await emitEvent(step, AiSkillToolsCheckedEvent, { skill: result.skill, loaded: result.load, unavailable: result.unavailable });
      }
    }
    return message;
  }

  async run(input: AiNodeInput, step: AiGraphStep): Promise<AiNodeOutput> {
    let context = input.context;
    const pass = context.turn.spend.steps;
    await emitEvent(step, AiContextBuildingEvent, { step: pass });
    // the first pass of a turn stores the tool catalog when its text changed since the transcript last stored one (it is
    // not part of the system text, so it never moves the cached prefix)
    const catalog = latest(context.turn.messages, AiGeneratedExtension) === null ? catalogMessageFor(step.toolset, context.messages) : null;
    const stored = catalog === null ? [] : [catalog];
    if (catalog !== null) {
      context = aiAgentContextAppended(context, catalog);
    }
    // the same first pass loads the deferred tools the skills of the user's message name (never a grant: see `loadSkillTools`)
    const skillTools = await this.loadSkillTools(context, step);
    if (skillTools !== null) {
      stored.push(skillTools);
      context = aiAgentContextAppended(context, skillTools);
    }
    // with a lazy catalog or skill-loaded tools the run's offer changes as skills/tools load: read from the live set
    const tools = step.toolset.catalog.size > 0 || skillTools !== null ? aiToolSetTools(step.toolset) : context.tools;
    const declared = declaredBy(context, step, tools);
    const recorded = stepMessage([declared]);
    let request = aiAgentContextToContext(context, { tools, instructions: this.instructions, resume: RESUME });
    if (isAiCallError(request)) {
      return AiNodeOutput.failed(request, [...stored, recorded]);
    }
    request = await withCachePoint(request, step);
    this.announce(context, step, pass);
    await emitEvent(step, AiContextBuiltEvent, {
      step: pass,
      messages: request.messages.length,
      tools: request.tools.map((tool) => tool.name),
      unavailable: declared.undeclared,
    });
    let result = await callModel(step, request, {
      pass,
      purpose: AiModelPurpose.Turn,
      node: this.name,
      retryWithout: (error) => recoverable(error, step.recovery),
      systemParts: aiAgentContextSystemParts(context, { instructions: this.instructions }),
    });
    if (isAiCallError(result) && recoverable(result, step.recovery)) {
      const outcome = await recovered(step, context, request, result, { pass, node: this.name });
      if (outcome.answered.length > 0) {
        // the model is told its call was cut off, and the loop goes on
        return AiNodeOutput.success([...stored, recorded, ...outcome.answered]);
      }
      result = outcome.result;
      request = outcome.request;
    }
    if (isAiCallError(result)) {
      if (result.kind === AiCallErrorKind.Canceled) {
        return AiNodeOutput.canceled(null, { error: result, messages: [...stored, recorded] });
      }
      log.error(
        `model call failed on ${request.settings.modelId} at step ${pass}: kind=${result.kind} code=${result.code} retryable=${result.retryable}: ${result.message}`,
      );
      return AiNodeOutput.failed(result, [...stored, recorded]);
    }

    await announceCacheMiss(step, request, result.usage, { pass, node: this.name });
    const generated = stepMessage([
      AiGeneratedSchema.parse({
        stopReason: result.stopReason,
        usage: result.usage,
        model: request.settings.modelId,
        node: this.name,
        costUsd: await aiGraphStepPrice(step, request.settings.modelId, result.usage),
      }),
    ]);
    if (result.stopReason === AiStopReason.ContentFilter) {
      log.error(
        `model call withheld on ${request.settings.modelId} at step ${pass}: stop_reason=${result.stopReason} usage=${JSON.stringify(result.usage)}`,
      );
      const withheld = aiCallError({
        kind: AiCallErrorKind.ContentFilter,
        code: AiErrorCode.ContentFilter,
        message: "the provider withheld the answer",
        retryable: false,
      });
      return AiNodeOutput.failed(withheld, [...stored, recorded, generated]);
    }
    if (result.stopReason === AiStopReason.MaxTokens && aiMessageToolUses(result.message).length === 0) {
      // not final, so another pass (`Rules.isFinal`), bounded by the budget's steps; recorded by the stop reason
      const cap = request.settings.kind === "text" ? request.settings.maxOutputTokens : undefined;
      console.warn(
        `answer cut off by maxOutputTokens=${cap} on ${request.settings.modelId} at step ${pass}: usage=${JSON.stringify(result.usage)}`,
      );
    }
    const message = result.message.id !== null ? result.message : aiMessageWithId(result.message, step.ids());
    return AiNodeOutput.success([...stored, recorded, message, generated]);
  }
}

export const GENERATE = new Generate();

/** The enabled list's names, and the names of the tools the history used outside it, or the runtime does not serve. */
function declaredBy(context: AiAgentContext, step: AiGraphStep, tools: readonly { readonly name: string }[]): AiToolsDeclared {
  const enabled = tools.map((tool) => tool.name);
  const used = new Set<string>();
  for (const message of context.messages) {
    for (const use of aiMessageToolUses(message)) {
      used.add(use.name);
    }
  }
  const undeclared = [...used].filter((name) => !enabled.includes(name));
  return AiToolsDeclaredSchema.parse({
    names: enabled,
    undeclared: [...undeclared, ...step.toolset.unserved.filter((name) => !undeclared.includes(name))],
  });
}

/**
 * A model node of its own: `generate` under `name`, with `instructions` added to the agent's for the calls it makes. It
 * declares its own tools, records its name on what it generates (so `BACK` returns to it), and is a step like any model
 * call, so a graph of several roles wires nothing extra.
 */
export function modelNode(name: string, options: { instructions?: string | null } = {}): Generate {
  return new Generate(name, options);
}
