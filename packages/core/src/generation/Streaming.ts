
import { z } from "zod";
import { assertNever } from "@agent-harness/protocol/Never";

import { repr } from "../Base";
import { AiCallErrorKind } from "../Errors";
import type { AiCallError } from "../Errors";
import {
  AiMessageSchema,
  AiReasoningSchema,
  AiRole,
  AiTextSchema,
  AiToolUseSchema,
} from "../Messages";
import type { AiContent, AiMessage } from "../Messages";
import { AiTurnSchema, AiStopReason, AiStopReasonSchema, AiUsageSchema, aiCallError } from "./Result";
import type { AiTurn, AiUsage } from "./Result";
import { AiErrorCode } from "../ErrorCodes";
import { TEXT_DELTA_PHASES } from "../TextDeltaPhase";

export const AiTextDeltaSchema = z
  .strictObject({
    kind: z.literal("text").default("text"),
    index: z.number().int().min(0),
    text: z.string(),
    /** Commentary or the final answer; absent (legacy) reads as the final answer. */
    phase: z.enum(TEXT_DELTA_PHASES).optional(),
  })
  .readonly();
export type AiTextDelta = z.infer<typeof AiTextDeltaSchema>;

export const AiReasoningDeltaSchema = z
  .strictObject({
    kind: z.literal("reasoning").default("reasoning"),
    index: z.number().int().min(0),
    text: z.string().default(""),
    signature: z.string().nullable().default(null),
    redactedData: z.string().nullable().default(null),
  })
  .readonly();
export type AiReasoningDelta = z.infer<typeof AiReasoningDeltaSchema>;

export const AiToolUseStartSchema = z
  .strictObject({
    kind: z.literal("tool_use_start").default("tool_use_start"),
    index: z.number().int().min(0),
    toolUseId: z.string().min(1),
    name: z.string().min(1),
  })
  .readonly();
export type AiToolUseStart = z.infer<typeof AiToolUseStartSchema>;

export const AiToolUseInputDeltaSchema = z
  .strictObject({
    kind: z.literal("tool_use_input").default("tool_use_input"),
    index: z.number().int().min(0),
    partialJson: z.string(),
  })
  .readonly();
export type AiToolUseInputDelta = z.infer<typeof AiToolUseInputDeltaSchema>;

export const AiContentStopSchema = z
  .strictObject({
    kind: z.literal("content_stop").default("content_stop"),
    index: z.number().int().min(0),
  })
  .readonly();
export type AiContentStop = z.infer<typeof AiContentStopSchema>;

export const AiMessageStopSchema = z
  .strictObject({
    kind: z.literal("message_stop").default("message_stop"),
    stopReason: AiStopReasonSchema,
    providerStopReason: z.string().min(1).optional(),
  })
  .readonly();
export type AiMessageStop = z.infer<typeof AiMessageStopSchema>;

export const AiUsageFrameSchema = z
  .strictObject({
    kind: z.literal("usage").default("usage"),
    usage: AiUsageSchema,
  })
  .readonly();
export type AiUsageFrame = z.infer<typeof AiUsageFrameSchema>;

export const AiUnrecognisedSchema = z
  .strictObject({
    kind: z.literal("unrecognised").default("unrecognised"),
    source: z.string(),
    what: z.string(),
  })
  .readonly();
export type AiUnrecognised = z.infer<typeof AiUnrecognisedSchema>;

export const AiDeltaSchema = z.discriminatedUnion("kind", [
  AiTextDeltaSchema,
  AiReasoningDeltaSchema,
  AiToolUseStartSchema,
  AiToolUseInputDeltaSchema,
  AiContentStopSchema,
  AiMessageStopSchema,
  AiUsageFrameSchema,
  AiUnrecognisedSchema,
]);
export type AiDelta = z.infer<typeof AiDeltaSchema>;

export type AiStreamEvent = AiDelta | AiTurn | AiCallError;


const BlockPhase = { Open: "open", Closed: "closed" } as const;
type BlockPhase = (typeof BlockPhase)[keyof typeof BlockPhase];

class Block {
  readonly pieces: string[] = [];
  signature: string | null = null;
  redactedData: string | null = null;
  phase: BlockPhase = BlockPhase.Open;

  constructor(
    readonly kind: "text" | "reasoning" | "tool_use",
    readonly toolUseId: string = "",
    readonly name: string = "",
  ) {}
}

const AssemblyPhaseKind = { Open: "open", Stopped: "stopped", Finished: "finished", Failed: "failed" } as const;
type AssemblyPhase =
  | { readonly kind: typeof AssemblyPhaseKind.Open }
  | { readonly kind: typeof AssemblyPhaseKind.Stopped; readonly stopReason: AiStopReason; readonly providerStopReason?: string }
  | { readonly kind: typeof AssemblyPhaseKind.Finished; readonly stopReason: AiStopReason; readonly providerStopReason?: string; readonly usage: AiUsage }
  | { readonly kind: typeof AssemblyPhaseKind.Failed; readonly error: AiCallError };

export class StreamAssembler {
  private readonly blocks = new Map<number, Block>();
  private phase: AssemblyPhase = { kind: AssemblyPhaseKind.Open };
  readonly unrecognised: AiUnrecognised[] = [];
  private readonly cap: number | null;

  constructor(options: { readonly maxOutputTokens?: number | null } = {}) {
    this.cap = options.maxOutputTokens ?? null;
  }

  get error(): AiCallError | null {
    return this.phase.kind === AssemblyPhaseKind.Failed ? this.phase.error : null;
  }

  private get stopReason(): AiStopReason | null {
    return this.phase.kind === AssemblyPhaseKind.Stopped || this.phase.kind === AssemblyPhaseKind.Finished ? this.phase.stopReason : null;
  }

  add(delta: AiDelta): AiCallError | null {
    switch (this.phase.kind) {
      case AssemblyPhaseKind.Failed:
        return this.phase.error;
      case AssemblyPhaseKind.Finished:
        if (delta.kind === "unrecognised") {
          this.unrecognised.push(delta);
          return null;
        }
        return this.outOfOrder(`${repr(delta.kind)} after the usage frame, which comes last`);
      case AssemblyPhaseKind.Stopped:
        if (delta.kind !== "usage" && delta.kind !== "unrecognised") {
          return this.outOfOrder(`${repr(delta.kind)} after message_stop, where only usage follows`);
        }
        break;
      case AssemblyPhaseKind.Open:
        break;
      default:
        return assertNever(this.phase, "stream phase");
    }
    switch (delta.kind) {
      case "text": {
        const block = this.open(delta.index, "text");
        if (block !== null) {
          block.pieces.push(delta.text);
        }
        break;
      }
      case "reasoning": {
        const block = this.open(delta.index, "reasoning");
        if (block !== null) {
          block.pieces.push(delta.text);
          block.signature = delta.signature || block.signature;
          block.redactedData = delta.redactedData || block.redactedData;
        }
        break;
      }
      case "tool_use_start": {
        if (this.blocks.has(delta.index)) {
          return this.outOfOrder(`tool_use opened at index ${delta.index}, already in use`);
        }
        this.blocks.set(delta.index, new Block("tool_use", delta.toolUseId, delta.name));
        break;
      }
      case "tool_use_input": {
        const block = this.blocks.get(delta.index);
        if (block === undefined || block.kind !== "tool_use") {
          return this.outOfOrder(`tool input at index ${delta.index}, which is no tool_use`);
        }
        if (block.phase === BlockPhase.Closed) {
          return this.outOfOrder(`tool input after index ${delta.index} closed`);
        }
        block.pieces.push(delta.partialJson);
        break;
      }
      case "content_stop": {
        const block = this.blocks.get(delta.index);
        if (block === undefined) {
          return this.outOfOrder(`content_stop for index ${delta.index}, never opened`);
        }
        block.phase = BlockPhase.Closed;
        break;
      }
      case "message_stop": {
        this.phase = { kind: AssemblyPhaseKind.Stopped, stopReason: delta.stopReason,
          ...(delta.providerStopReason === undefined ? {} : { providerStopReason: delta.providerStopReason }) };
        break;
      }
      case "usage": {
        if (this.phase.kind !== AssemblyPhaseKind.Stopped) {
          return this.outOfOrder("usage frame before message_stop");
        }
        this.phase = { ...this.phase, kind: AssemblyPhaseKind.Finished, usage: delta.usage };
        break;
      }
      case "unrecognised": {
        this.unrecognised.push(delta);
        break;
      }
      default:
        return assertNever(delta, "stream delta");
    }
    return this.error;
  }

  finish(): AiTurn | AiCallError {
    switch (this.phase.kind) {
      case AssemblyPhaseKind.Failed:
        return this.phase.error;
      case AssemblyPhaseKind.Open:
        return this.fail(AiErrorCode.IncompleteStream, "the stream ended without message_stop");
      case AssemblyPhaseKind.Stopped:
        return this.fail(AiErrorCode.MissingUsage, "the stream ended without its usage frame; usage is never guessed");
      case AssemblyPhaseKind.Finished:
        break;
      default:
        return assertNever(this.phase, "stream phase");
    }
    const { stopReason, usage, providerStopReason } = this.phase;
    if (stopReason === AiStopReason.ContextWindow) {
      return this.failWith(contextWindowExceeded(usage));
    }
    const openBlocks = [...this.blocks]
      .sort(([a], [b]) => a - b)
      .filter(([, block]) => block.phase === BlockPhase.Open && block.kind !== "tool_use")
      .map(([index]) => index);
    if (openBlocks.length > 0) {
      return this.fail(AiErrorCode.IncompleteBlock, `the stream ended with block ${openBlocks[0]} never closed`);
    }
    const content: AiContent[] = [];
    for (const [index, block] of [...this.blocks].sort(([a], [b]) => a - b)) {
      const part = this.part(index, block);
      if (part !== null && isError(part)) {
        return part;
      }
      if (part !== null) {
        content.push(part);
      }
    }
    try {
      return AiTurnSchema.parse({
        message: AiMessageSchema.parse({
          role: AiRole.ASSISTANT,
          content: content.length > 0 ? content : [AiTextSchema.parse({ text: "" })],
        }),
        stopReason,
        usage,
        ...(providerStopReason === undefined ? {} : { providerStopReason }),
      });
    } catch (error) {
      if (error instanceof z.ZodError) {
        const reason = error.issues.map((issue) => issue.message).join("; ");
        return this.fail(AiErrorCode.InconsistentStream, `the assembled generation is not valid: ${reason}`);
      }
      throw error;
    }
  }

  partial(): AiMessage | null {
    const content: AiContent[] = [];
    for (const [, block] of [...this.blocks].sort(([a], [b]) => a - b)) {
      const joined = block.pieces.join("");
      if (block.kind === "text" && joined) {
        content.push(AiTextSchema.parse({ text: joined }));
      } else if (block.kind === "reasoning" && joined) {
        content.push(AiReasoningSchema.parse({ text: joined, signature: block.signature }));
      }
    }
    return content.length > 0 ? AiMessageSchema.parse({ role: AiRole.ASSISTANT, content }) : null;
  }

  private open(index: number, kind: "text" | "reasoning"): Block | null {
    let block = this.blocks.get(index);
    if (block === undefined) {
      block = new Block(kind);
      this.blocks.set(index, block);
    }
    if (block.kind !== kind) {
      this.outOfOrder(`${kind} delta at index ${index}, which holds ${block.kind}`);
      return null;
    }
    if (block.phase === BlockPhase.Closed) {
      this.outOfOrder(`${kind} delta after index ${index} closed`);
      return null;
    }
    return block;
  }

  private part(index: number, block: Block): AiContent | AiCallError | null {
    const joined = block.pieces.join("");
    if (block.kind === "text") {
      return AiTextSchema.parse({ text: joined });
    }
    if (block.kind === "reasoning") {
      if (!joined && block.redactedData === null && block.signature === null) {
        return null;
      }
      return AiReasoningSchema.parse({ text: joined, signature: block.signature, redactedData: block.redactedData });
    }
    if (block.phase === BlockPhase.Open) {
      if (this.stopReason === AiStopReason.MaxTokens) {
        return this.truncated(block);
      }
      return this.fail(AiErrorCode.IncompleteToolUse, `tool_use ${repr(block.toolUseId)} at index ${index} never closed`);
    }
    if (!joined.trim() && this.stopReason === AiStopReason.MaxTokens) {
      return this.truncated(block);
    }
    let parsed: unknown;
    try {
      parsed = joined.trim() ? JSON.parse(joined) : {};
    } catch (error) {
      if (this.stopReason === AiStopReason.MaxTokens) {
        return this.truncated(block);
      }
      const reason = error instanceof Error ? error.message : String(error);
      return this.fail(AiErrorCode.MalformedToolInput, `tool_use ${repr(block.toolUseId)} input is not JSON: ${reason}`);
    }
    if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
      return this.fail(AiErrorCode.MalformedToolInput, `tool_use ${repr(block.toolUseId)} input is not a JSON object`);
    }
    return AiToolUseSchema.parse({ toolUseId: block.toolUseId, name: block.name, input: parsed });
  }

  private truncated(block: Block): AiCallError {
    if (this.phase.kind === AssemblyPhaseKind.Failed) {
      return this.phase.error;
    }
    const usage = this.phase.kind === AssemblyPhaseKind.Finished ? this.phase.usage : null;
    const spent = usage !== null ? ` after ${usage.outputTokens} output tokens` : "";
    const cap = this.cap !== null ? ` of a cap of ${this.cap}` : "";
    const reasoned = [...this.blocks.values()].some(
      (candidate) => candidate.kind === "reasoning" && (candidate.pieces.join("") || candidate.redactedData),
    );
    return this.failWith(
      aiCallError({
        kind: AiCallErrorKind.Request,
        code: AiErrorCode.OutputTruncated,
        message:
          `the model ran out of output tokens in tool_use ${repr(block.toolUseId)} (${block.name})` +
          `${spent}${cap}${reasoned ? ", reasoning included" : ""}: ` +
          "give a larger `max_output_tokens` (reasoning counts against it)",
        retryable: false,
        partial: AiMessageSchema.parse({
          role: AiRole.ASSISTANT,
          content: [AiToolUseSchema.parse({ toolUseId: block.toolUseId, name: block.name, input: {} })],
        }),
      }),
    );
  }

  private outOfOrder(message: string): AiCallError {
    return this.fail(AiErrorCode.StreamOutOfOrder, message);
  }

  private failWith(error: AiCallError): AiCallError {
    if (this.phase.kind !== AssemblyPhaseKind.Failed) {
      const raw = this.phase.kind === AssemblyPhaseKind.Open ? undefined : this.phase.providerStopReason;
      this.phase = { kind: AssemblyPhaseKind.Failed, error: raw === undefined || error.providerStopReason !== undefined
        ? error : aiCallError({ ...error, providerStopReason: raw }) };
    }
    return this.phase.error;
  }

  private fail(code: AiErrorCode, message: string): AiCallError {
    return this.failWith(aiCallError({ kind: AiCallErrorKind.Transport, code, message, retryable: true }));
  }
}

function isError(value: AiContent | AiCallError): value is AiCallError {
  return "code" in value && "retryable" in value;
}

export function contextWindowExceeded(usage: AiUsage | null): AiCallError {
  const counted = usage !== null ? ` (${usage.inputTokens} input and ${usage.outputTokens} output tokens)` : "";
  return aiCallError({
    kind: AiCallErrorKind.Request,
    code: AiErrorCode.ContextWindowExceeded,
    message:
      `the conversation filled the model's context window${counted} before the answer ended: ` +
      "send less (a larger `max_output_tokens` does not help)",
    retryable: false,
  });
}

export function assemble(deltas: Iterable<AiDelta>): AiTurn | AiCallError {
  const assembler = new StreamAssembler();
  for (const delta of deltas) {
    if (assembler.add(delta) !== null) {
      break;
    }
  }
  return assembler.finish();
}
