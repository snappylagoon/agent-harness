import type { AiCaller } from "@agent-harness/core/Authoring";
import { TimedOut, withTimeout } from "@agent-harness/core/Async";
import { shown } from "@agent-harness/core/Authoring";
import {
  AiToolErrorKind,
  AiToolErrorSchema,
  aiToolCompleted,
  aiToolFailed,
  aiToolFailedWith,
  aiToolListLists,
  type AiToolError,
  type AiToolInvocation,
  type AiToolList,
  type AiToolOutcome,
  type AiToolSpec,
  type IAiToolRuntime,
} from "./Contract";
import { MAX_OUTPUT_CHARS } from "./Content";
import { AiToolFiles } from "./Local";

export type HostedAnswer = (
  input: Record<string, unknown>,
  caller: AiCaller | null,
  where: { readonly conversationId: string | null; readonly callId: string; readonly signal: AbortSignal },
) => Promise<string | AiToolFiles | AiToolError>;

export class HostedTool implements IAiToolRuntime {
  constructor(
    private readonly spec: AiToolSpec,
    private readonly answer: HostedAnswer,
    private readonly timeoutSeconds: number | null = spec.timeoutSeconds ?? 15,
  ) {}

  async tools(enabled: AiToolList): Promise<AiToolSpec[]> {
    return aiToolListLists(enabled, this.spec.tool.name) ? [this.spec] : [];
  }

  async invoke(call: AiToolInvocation): Promise<AiToolOutcome> {
    const name = this.spec.tool.name;
    if (call.tool !== name || !aiToolListLists(call.enabled, name)) {
      return aiToolFailedWith(AiToolErrorKind.Denied, "not_enabled", `${call.tool} is not a tool of this session`, false);
    }
    const seconds = this.timeoutSeconds;
    const answer = (signal: AbortSignal) => this.answer(call.input, call.caller, {
      conversationId: call.conversationId ?? null, callId: call.callId, signal,
    });
    try {
      const found = seconds === null
        ? await answer(call.signal ?? new AbortController().signal)
        : await withTimeout(seconds, timeout => answer(call.signal === undefined ? timeout : AbortSignal.any([timeout, call.signal])));
      if (found instanceof AiToolFiles) return aiToolCompleted(shown(found.text, MAX_OUTPUT_CHARS), null, found.files);
      if (typeof found !== "string") {
        const error = AiToolErrorSchema.parse(found);
        return aiToolFailed(error);
      }
      return aiToolCompleted(shown(found, MAX_OUTPUT_CHARS));
    } catch (error) {
      if (error instanceof TimedOut) {
        return aiToolFailedWith(AiToolErrorKind.Timeout, `${name}_timeout`, `${name} did not answer in ${seconds}s`, false);
      }
      throw error;
    }
  }
}
