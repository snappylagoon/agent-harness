
import { requestShape } from "../../records/RequestShape";
import { AiCallErrorKind } from "@agent-harness/core/Authoring";
import { AiStopReason, aiCallError, isAiCallError, log } from "@agent-harness/core/Authoring";
import { aiMessageSkills, aiMessageToolUses, aiMessageWithId } from "@agent-harness/core/Authoring";
import type { AiMessage } from "@agent-harness/core";
import { WRAP_UP_TEXT, wrapUpReached } from "../../engine/Budget";
import { announceCacheMiss } from "../../engine/CacheMiss";
import { withCachePoint } from "../../engine/Caching";
import { callModel } from "../../engine/ModelCall";
import { AiNode, AiNodeOutput } from "../../engine/Node";
import type { AiNodeInput } from "../../engine/Node";
import { recoverable, recovered, recoveredWithoutReasoning, refusedReasoningReplay, withoutRefusedReasoning, withoutSignedReasoning } from "../../engine/Recovery";
import { aiGraphStepNow, aiGraphStepPrice, emitEvent } from "../../engine/Step";
import type { AiGraphStep } from "../../engine/Step";
import { AiContextBuildingEvent, AiContextBuiltEvent, AiModelPurpose, AiSkillToolsCheckedEvent } from "../../events/Kinds";
import { HookEvent } from "../../hooks/Names";
import { RESUME, aiAgentContextAppended, aiAgentContextEstimatedTokens, aiAgentContextInstructionSources, aiAgentContextSystemParts, aiAgentContextToContext } from "../../records/Context";
import type { AiAgentContext } from "../../records/Context";
import { AiGeneratedExtension, AiGeneratedSchema, AiToolsDeclaredSchema, latest, stepMessage } from "../../records/Messages";
import type { AiToolsDeclared } from "../../records/Messages";
import { catalogMessageFor, loadSkillTools } from "../../Catalog";
import { aiToolSetTools } from "../../tools/Toolset";
import { AiErrorCode } from "@agent-harness/core/ErrorCodes";
import { OPERATIONS } from "@agent-harness/core";
import type { ModelInput } from "../../records/ModelInput";
import { operationSettings } from "../../records/Settings";

export class Generate extends AiNode {
  override readonly spends: boolean = true;
  readonly instructions: string | null;

  constructor(name?: string | null, options: { instructions?: string | null } = {}) {
    super(name ?? "generate");
    this.instructions = options.instructions ?? null;
  }

  private announce(context: AiAgentContext, step: AiGraphStep, pass: number): void {
    if (!step.hooks.active || latest(context.turn.messages, AiGeneratedExtension) !== null) {
      return;
    }
    const sources = aiAgentContextInstructionSources(context, {
      agent: step.agent.id,
      node: this.name,
      loadedTools: new Set(step.toolset.specs.keys()),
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
    const timeUp = wrapUpReached(context, aiGraphStepNow(step));
    const catalog = !timeUp && latest(context.turn.messages, AiGeneratedExtension) === null ? catalogMessageFor(step.toolset, context.messages) : null;
    const stored = catalog === null ? [] : [catalog];
    if (catalog !== null) {
      context = aiAgentContextAppended(context, catalog);
    }
    const skillTools = timeUp ? null : await this.loadSkillTools(context, step);
    if (skillTools !== null) {
      stored.push(skillTools);
      context = aiAgentContextAppended(context, skillTools);
    }
    const offered = step.toolset.catalog.size > 0 || skillTools !== null ? aiToolSetTools(step.toolset) : context.tools;
    // Time is up: no new tools. A history that already used tools must still declare them, so the call is answered, not refused, by the tool node.
    const replays = context.messages.some((message) => aiMessageToolUses(message).length > 0);
    const tools = timeUp && !replays ? [] : offered;
    const declared = declaredBy(context, step, tools);
    const recorded = stepMessage([declared]);
    let request = aiAgentContextToContext(context, { tools, loadedTools: new Set(step.toolset.specs.keys()), instructions: timeUp ? [this.instructions, WRAP_UP_TEXT].filter(Boolean).join("\n\n") : this.instructions, resume: RESUME });
    if (isAiCallError(request)) {
      return AiNodeOutput.failed(request, [...stored, recorded]);
    }
    request = await withReplyThatFits(context, request, step);
    request = await withCachePoint(request, step);
    request = await withoutSignedReasoning(step, request);
    request = await withoutRefusedReasoning(step, request);
    this.announce(context, step, pass);
    await emitEvent(step, AiContextBuiltEvent, {
      step: pass,
      messages: request.messages.length,
      tools: request.tools.map((tool) => tool.name),
      unavailable: declared.undeclared,
    });
    const sent = request;
    let result = await callModel(step, request, {
      pass,
      purpose: AiModelPurpose.Turn,
      node: this.name,
      retryWithout: (error) => recoverable(error, step.recovery) || refusedReasoningReplay(error, sent),
      systemParts: aiAgentContextSystemParts(context, { instructions: this.instructions, loadedTools: new Set(step.toolset.specs.keys()) }),
    });
    if (isAiCallError(result) && recoverable(result, step.recovery)) {
      const outcome = await recovered(step, context, request, result, { pass, node: this.name });
      if (outcome.answered.length > 0) {
        return AiNodeOutput.success([...stored, recorded, ...outcome.answered]);
      }
      result = outcome.result;
      request = outcome.request;
    }
    if (isAiCallError(result) && refusedReasoningReplay(result, request)) {
      const outcome = await recoveredWithoutReasoning(step, request, result, pass, this.name);
      result = outcome.result;
      request = outcome.request;
    }
    if (isAiCallError(result)) {
      if (result.kind === AiCallErrorKind.Canceled) {
        return AiNodeOutput.canceled(null, { error: result, messages: [...stored, recorded] });
      }
      log.error(
        `model call failed on ${request.settings.modelId} at step ${pass}: kind=${result.kind} code=${result.code} retryable=${result.retryable}: ${result.message}; request ${JSON.stringify(requestShape(request))}`,
      );
      if (result.code === AiErrorCode.OutputTruncated) {
        const cap = request.settings.kind === "text" ? request.settings.maxOutputTokens : undefined;
        console.warn(
          `tool call cut off by maxOutputTokens=${cap} on ${request.settings.modelId} at step ${pass}: stop_reason=${AiStopReason.MaxTokens}: ${result.message}`,
        );
      }
      return AiNodeOutput.failed(result, [...stored, recorded]);
    }

    await announceCacheMiss(step, request, result.usage, { pass, node: this.name });
    const generated = stepMessage([
      AiGeneratedSchema.parse({
        dispatchedRequest: result.dispatchedRequest,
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

export function modelNode(name: string, options: { instructions?: string | null } = {}): Generate {
  return new Generate(name, options);
}

/** Input plus the requested reply over the window: this call asks for a smaller reply. */
async function withReplyThatFits(context: AiAgentContext, request: ModelInput, step: AiGraphStep): Promise<ModelInput> {
  if (request.settings.kind !== "text" || !operationSettings(context.settings.operations, OPERATIONS["compaction.context"].id).enabled) {
    return request;
  }
  const found = await step.generator.capabilities(request.settings.modelId);
  // A prompt ceiling bounds the input alone: only a combined window needs room for the reply.
  const window = isAiCallError(found) || (found.input.maxPromptTokens ?? null) !== null ? null : (found.input.maxTokens ?? null);
  if (window === null) {
    return request;
  }
  const room = window - aiAgentContextEstimatedTokens(context);
  return room < 1 || request.settings.maxOutputTokens <= room ? request : { ...request, settings: { ...request.settings, maxOutputTokens: room } };
}
