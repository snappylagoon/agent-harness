/**
 * What the tool nodes ask of the hooks (`hooks/`): the four events of the tool pipeline, in the order a call meets them.
 *
 * 1. `pre_tool_use` (the `approval` node, before anything decides the call): a block ends the call with `hook_blocked`, a
 *    modified input (checked against the tool's schema) is what the call carries from there on, `ask` makes the call take
 *    the approval route even when the tool would not ask. `allow` goes on: it never skips the approver.
 * 2. `permission_request` (the `approval` node, when it would ask a person): the hooks answer first.
 * 3. `post_tool_use` (`run tools`, on a successful result, after the redaction): may replace the output, refuse it, or add a note.
 * 4. `post_tool_batch` (`run tools`, once every call has settled): observed.
 *
 * Every call here is a no-op when no hook is registered, so a run without hooks is what it always was.
 */

import { HookDecisionKind } from "../../hooks/Decision";
import { HookEvent } from "../../hooks/Names";
import { HookApprovalVia, toolCallFields } from "../../hooks/Projections";
import type { AiGraphStep } from "../../engine/Step";
import { AiToolCallState } from "../../tools/Call";
import type { AiToolCall } from "../../tools/Call";
import { AiToolErrorKind, AiToolErrorSchema, aiToolCompleted, aiToolFailed } from "../../tools/Contract";
import type { AiToolCompleted, AiToolError, AiToolFailed, AiToolSpec } from "../../tools/Contract";
import { BadSchema, invalid } from "../../tools/InputCheck";
import { AiErrorCode } from "@agent-harness/core";
import type { JsonValue } from "@agent-harness/core";

/** What the `pre_tool_use` hooks decided for one call. */
export type PreToolUse =
  | { readonly kind: "block"; readonly error: AiToolError }
  | { readonly kind: "go"; readonly ask: boolean; readonly input: Record<string, JsonValue> | null };

/** A call a hook refused: the model reads the reason. */
export function hookBlockedError(reason: string): AiToolError {
  return AiToolErrorSchema.parse({ kind: AiToolErrorKind.Denied, code: AiErrorCode.HookBlocked, message: reason, retryable: false });
}

function reasonOf(verdict: { readonly reason: string | null; readonly blockedBy: string | null }, what: string): string {
  return verdict.reason ?? `a hook${verdict.blockedBy !== null ? ` (${verdict.blockedBy})` : ""} blocked ${what}`;
}

/** The gates of `pre_tool_use` for one call. */
async function preOne(step: AiGraphStep, call: AiToolCall, spec: AiToolSpec): Promise<PreToolUse | null> {
  const verdict = await step.hooks.gate(HookEvent.PreToolUse, { ...toolCallFields(call), step: call.step, access: spec.access, permissions: step.permissions });
  if (verdict.ran === 0) {
    return null;
  }
  if (verdict.decision === HookDecisionKind.Block) {
    return { kind: "block", error: hookBlockedError(reasonOf(verdict, `the call to ${call.name}`)) };
  }
  let input: Record<string, JsonValue> | null = null;
  if (verdict.modifiedInput !== undefined) {
    const changed = verdict.modifiedInput;
    let why: string | null;
    if (typeof changed === "string") {
      why = "it is not an object";
    } else {
      try {
        why = invalid(spec.tool.inputSchema, changed);
      } catch (error) {
        why = error instanceof BadSchema ? `the schema of ${call.name} cannot be checked: ${error.message}` : String(error);
      }
    }
    if (why !== null) {
      return { kind: "block", error: hookBlockedError(`a pre_tool_use hook changed the input of ${call.name} to one that does not fit it: ${why}`) };
    }
    input = changed as Record<string, JsonValue>;
  }
  return { kind: "go", ask: verdict.decision === HookDecisionKind.Ask, input };
}

/**
 * `pre_tool_use` for each of `calls` that can be gated, side by side (a slow gate on one call holds back no other). A call
 * the hooks had no say in is not in the map.
 */
export async function preToolUse(
  step: AiGraphStep,
  calls: readonly AiToolCall[],
  skip: (call: AiToolCall, spec: AiToolSpec) => boolean,
): Promise<ReadonlyMap<string, PreToolUse>> {
  const found = new Map<string, PreToolUse>();
  if (!step.hooks.active) {
    return found;
  }
  const gated = calls.flatMap((call) => {
    const spec = step.toolset.specs.get(call.name);
    return call.state === AiToolCallState.Pending && spec !== undefined && !skip(call, spec) ? [[call, spec] as const] : [];
  });
  const settled = await Promise.all(gated.map(async ([call, spec]) => await preOne(step, call, spec)));
  gated.forEach(([call], index) => {
    const decided = settled[index];
    if (decided !== null && decided !== undefined) {
      found.set(call.toolUseId, decided);
    }
  });
  return found;
}

/** What the `permission_request` hooks answered, when they had an opinion. */
export type PermissionAnswer =
  | { readonly kind: "allow"; readonly reason: string }
  | { readonly kind: "block"; readonly by: string; readonly reason: string };

/** `permission_request`: the hooks answer a call's approval before a person is asked. `ask` and `defer` leave it to the person. */
export async function permissionRequest(
  step: AiGraphStep,
  call: AiToolCall,
  spec: AiToolSpec,
  ask: { readonly id: string; readonly title: string },
  deadline: Date | null,
): Promise<PermissionAnswer | null> {
  if (!step.hooks.active) {
    return null;
  }
  const verdict = await step.hooks.gate(HookEvent.PermissionRequest, {
    via: HookApprovalVia.ToolApproval,
    ask_id: ask.id,
    title: ask.title,
    ...toolCallFields(call),
    access: spec.access,
    access_reason: spec.accessReason ?? null,
    capability: null,
    scope: null,
    duration: null,
    deadline: deadline === null ? null : deadline.toISOString(),
  });
  if (verdict.decision === HookDecisionKind.Block) {
    return { kind: "block", by: `hook:${verdict.blockedBy ?? "hook"}`, reason: reasonOf(verdict, `the approval of ${call.name}`) };
  }
  if (verdict.decision === HookDecisionKind.Allow) {
    return { kind: "allow", reason: verdict.reason ?? "a permission_request hook allowed the call" };
  }
  return null;
}

/**
 * `post_tool_use` for a successful result (already redacted): the outcome the model reads. A block turns it into the
 * refusal (`hook_blocked`); a modified output replaces it (the original is on the hook's record); added context follows it.
 */
export async function postToolUse(step: AiGraphStep, call: AiToolCall, outcome: AiToolCompleted): Promise<AiToolCompleted | AiToolFailed> {
  if (!step.hooks.active) {
    return outcome;
  }
  const verdict = await step.hooks.gate(HookEvent.PostToolUse, { ...toolCallFields(call), tool_response: outcome.output });
  if (verdict.decision === HookDecisionKind.Block) {
    return aiToolFailed(hookBlockedError(reasonOf(verdict, `the result of ${call.name}`)), outcome.provenance);
  }
  let output = outcome.output;
  if (verdict.modifiedOutput !== undefined) {
    output = typeof verdict.modifiedOutput === "string" ? verdict.modifiedOutput : (JSON.stringify(verdict.modifiedOutput) ?? "null");
  }
  if (verdict.additionalContext !== null) {
    output = `${output}\n\n[note from a hook] ${verdict.additionalContext}`;
  }
  return output === outcome.output ? outcome : aiToolCompleted(output, outcome.provenance, outcome.files);
}

/** `post_tool_batch`: the batch settled. `settled` is each call as it ended. */
export function postToolBatch(step: AiGraphStep, calls: readonly AiToolCall[]): void {
  if (!step.hooks.active || calls.length === 0) {
    return;
  }
  const blocked = (call: AiToolCall): boolean =>
    call.state === AiToolCallState.Denied || (call.error !== null && call.error.code === AiErrorCode.HookBlocked);
  step.hooks.emit(HookEvent.PostToolBatch, {
    step: calls[0]?.step ?? 0,
    call_count: calls.length,
    tool_names: calls.map((call) => call.name),
    failed: calls.filter((call) => call.state === AiToolCallState.Failed && !blocked(call)).length,
    blocked: calls.filter(blocked).length,
    calls: calls.map((call) => ({ tool_name: call.name, tool_use_id: call.toolUseId, state: call.state })),
  });
}
