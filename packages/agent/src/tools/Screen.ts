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

export const AiRedactionSchema = z
  .strictObject({
    text: z.string(),
    findings: z.record(z.string(), z.number().int()).default(() => ({})),
  })
  .readonly();
export type AiRedaction = z.infer<typeof AiRedactionSchema>;

export interface IAiRedactor {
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
