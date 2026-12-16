import { z } from "zod";

import {
  AiToolErrorKind,
  AiToolProvenanceSchema,
  aiToolCompleted,
  aiToolFailedWith,
  type AiToolInvocation,
  type AiToolList,
  type AiToolOutcome,
  type AiToolSpec,
  type IAiToolRuntime,
  type AiUnaskedCall,
} from "./Contract";

/**
 * Screening tool results before the model reads them (`AgentSpec.redactToolResults`).
 *
 *     new ScreenedRuntime(runtime, redactor)   every completed result passes through `redactor`; what it took out is the
 *                                              outcome's `provenance.redacted`, which the loop announces as `tool.redacted`
 *
 * The host gives the screen (`IAiRedactor`: a PII scrubber, a secrets filter). **Fail-closed**: a screen that throws
 * fails the call (`screen_failed`), so the model never reads text the screen could not check. A failed call's error is
 * the runtime's own words and is not screened; neither is a mocked answer (`MockToolRuntime` wraps this, outside it).
 */
export const AiRedactionSchema = z
  .strictObject({
    /** What the model may read. */
    text: z.string(),
    /** What was taken out, counted by kind. */
    findings: z.record(z.string(), z.number().int()).default(() => ({})),
  })
  .readonly();
export type AiRedaction = z.infer<typeof AiRedactionSchema>;

export interface IAiRedactor {
  /** `text` with what must not reach the model taken out, and what that was. */
  redact(text: string): Promise<AiRedaction>;
}

export class ScreenedRuntime implements IAiToolRuntime {
  constructor(
    private readonly runtime: IAiToolRuntime,
    private readonly redactor: IAiRedactor,
  ) {}

  async tools(enabled: AiToolList): Promise<AiToolSpec[]> {
    return this.runtime.tools(enabled);
  }

  /** Whether the runtime it wraps says this call needs no asking (see `IAiToolRuntime.unasked`). */
  unasked(call: AiUnaskedCall): boolean {
    return this.runtime.unasked?.(call) === true;
  }

  async invoke(call: AiToolInvocation): Promise<AiToolOutcome> {
    const outcome = await this.runtime.invoke(call);
    if (outcome.kind !== "completed" || !outcome.output) {
      return outcome;
    }
    let screened: AiRedaction;
    try {
      screened = await this.redactor.redact(outcome.output);
    } catch (error) {
      console.warn(`the screen failed on a result of ${call.tool}: the call fails, unread`, error);
      return aiToolFailedWith(
        AiToolErrorKind.Target,
        "screen_failed",
        "the result could not be screened, so it was not passed on",
        false,
      );
    }
    if (Object.keys(screened.findings).length === 0) {
      return outcome;
    }
    const provenance = AiToolProvenanceSchema.parse({ ...(outcome.provenance ?? {}), redacted: { ...screened.findings } });
    return aiToolCompleted(screened.text, provenance, outcome.files);
  }

  async aclose(): Promise<void> {
    await this.runtime.aclose?.();
  }
}
