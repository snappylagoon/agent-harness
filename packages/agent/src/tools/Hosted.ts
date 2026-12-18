import type { AiCaller } from "@agent-harness/core/Caller";
import { TimedOut, withTimeout } from "@agent-harness/core/Async";
import { shown } from "@agent-harness/core/Truncate";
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

/**
 * One tool answered by a function its host gives it: the tool declares its spec and does not know where its answer comes from
 * (the host's storage, its tenant, its policy). `answer` gets the call's input as the model wrote it, to be parsed by the
 * host's own schema, and the caller of the call (never the input) as the person the call is for. It returns the text the model
 * reads, or the call's error.
 *
 * What comes back is bounded: a text over `MAX_OUTPUT_CHARS` is cut and the cut is said. A host bounds what it returns tighter
 * than that, in a form that stays valid (a result is data, and a JSON block cut in the middle is not). A call that does not
 * answer within the spec's timeout is the call's error (`timeout`), and the turn goes on.
 */
export type HostedAnswer = (
  input: Record<string, unknown>,
  caller: AiCaller | null,
  /** Where the call runs: the conversation of the turn (a session's id without dashes), when the loop gave one. */
  where: { readonly conversationId: string | null; readonly callId: string; readonly signal: AbortSignal },
) => Promise<string | AiToolFiles | AiToolError>;

export class HostedTool implements IAiToolRuntime {
  constructor(
    private readonly spec: AiToolSpec,
    private readonly answer: HostedAnswer,
  ) {}

  async tools(enabled: AiToolList): Promise<AiToolSpec[]> {
    return aiToolListLists(enabled, this.spec.tool.name) ? [this.spec] : [];
  }

  async invoke(call: AiToolInvocation): Promise<AiToolOutcome> {
    const name = this.spec.tool.name;
    if (call.tool !== name || !aiToolListLists(call.enabled, name)) {
      return aiToolFailedWith(AiToolErrorKind.Denied, "not_enabled", `${call.tool} is not a tool of this session`, false);
    }
    const seconds = this.spec.timeoutSeconds ?? 15;
    try {
      const found = await withTimeout(seconds, timeout => this.answer(call.input, call.caller, { conversationId: call.conversationId ?? null, callId: call.callId, signal: call.signal === undefined ? timeout : AbortSignal.any([timeout, call.signal]) }));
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
