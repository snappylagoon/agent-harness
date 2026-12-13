/**
 * The pieces a stream delivers, and `StreamAssembler`, which adds them up to one `AiTurn`.
 *
 * A stream is not a different result type: these deltas are how the same value arrives in pieces. Their shapes are the
 * intersection of what providers emit: a block opens at an `index`, grows by deltas, closes, then the message stops and
 * one authoritative usage frame arrives last. Every binding translates its wire frames into these deltas and lets the
 * one assembler judge them.
 */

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

export const AiTextDeltaSchema = z
  .strictObject({
    kind: z.literal("text").default("text"),
    index: z.number().int().min(0),
    text: z.string(),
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

/** A `tool_use` block opening. Its input follows as partial JSON that only parses once complete. */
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
  })
  .readonly();
export type AiMessageStop = z.infer<typeof AiMessageStopSchema>;

/** Arrives last and is authoritative. A stream that ends without one is incomplete. */
export const AiUsageFrameSchema = z
  .strictObject({
    kind: z.literal("usage").default("usage"),
    usage: AiUsageSchema,
  })
  .readonly();
export type AiUsageFrame = z.infer<typeof AiUsageFrameSchema>;

/**
 * A frame the binding did not recognise: the provider sent something this version knows nothing of (a new event kind, a new
 * delta type). It is recorded, never dropped without a trace, and it adds nothing to the message: the assembler keeps it in
 * `unrecognised`, where a call's record can read it, as the CLI bindings record an `unrecognised` event.
 */
export const AiUnrecognisedSchema = z
  .strictObject({
    kind: z.literal("unrecognised").default("unrecognised"),
    /** The binding that met it (`bedrock`, `ollama`). */
    source: z.string(),
    /** What it was: the event's name or the delta's type. */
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

/**
 * What `AiGenerator.stream` yields: deltas, then exactly one terminal value, the same `AiTurn` or `AiCallError`
 * that `generate` would have returned.
 */
export type AiStreamEvent = AiDelta | AiTurn | AiCallError;

// ── the assembler: deltas in, the one terminal value out ──────────────────────

/** Whether a block is still being filled; a closed one takes nothing more. */
const BlockPhase = { Open: "open", Closed: "closed" } as const;
type BlockPhase = (typeof BlockPhase)[keyof typeof BlockPhase];

/** One content block while the stream is still filling it. */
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

/**
 * Where a stream is, in the one order it may go: `open` (blocks arrive), `stopped` (`message_stop` came, only usage may
 * follow), `finished` (the usage frame came, nothing may), and `failed` (the first error: it spends the assembler). A delta
 * out of that order is one `stream_out_of_order` failure, written in `outOfOrder` and nowhere else.
 */
const AssemblyPhaseKind = { Open: "open", Stopped: "stopped", Finished: "finished", Failed: "failed" } as const;
type AssemblyPhase =
  | { readonly kind: typeof AssemblyPhaseKind.Open }
  | { readonly kind: typeof AssemblyPhaseKind.Stopped; readonly stopReason: AiStopReason }
  | { readonly kind: typeof AssemblyPhaseKind.Finished; readonly stopReason: AiStopReason; readonly usage: AiUsage }
  | { readonly kind: typeof AssemblyPhaseKind.Failed; readonly error: AiCallError };

/**
 * Adds a stream's deltas up to the `AiTurn` that `generate` would have returned.
 *
 * Pure: no provider and no I/O, so every binding's stream is judged by the same rules. A `tool_use` block's input is
 * buffered as fragments and parsed only when the block closes. A block that never closes, a stream without
 * `message_stop`, and a stream without its usage frame are each a `transport` error, never a generation with guessed
 * parts. The first error spends the assembler: a partially assembled message is discarded, never returned.
 *
 * Two stops are never a generation either, and say which cap was hit: a `tool_use` cut off by `max_tokens` is
 * `output_truncated` (naming `maxOutputTokens`, the call's cap, when the binding gives it), and a `context_window` stop
 * is `context_window_exceeded`, whatever arrived before it.
 */
export class StreamAssembler {
  private readonly blocks = new Map<number, Block>();
  private phase: AssemblyPhase = { kind: AssemblyPhaseKind.Open };
  /** The frames the binding did not recognise, in order. They are no part of the message. */
  readonly unrecognised: AiUnrecognised[] = [];
  // What the call asked for, for the truncation's message only.
  private readonly cap: number | null;

  constructor(options: { readonly maxOutputTokens?: number | null } = {}) {
    this.cap = options.maxOutputTokens ?? null;
  }

  get error(): AiCallError | null {
    return this.phase.kind === AssemblyPhaseKind.Failed ? this.phase.error : null;
  }

  /** Why the stream stopped, once `message_stop` has come. */
  private get stopReason(): AiStopReason | null {
    return this.phase.kind === AssemblyPhaseKind.Stopped || this.phase.kind === AssemblyPhaseKind.Finished ? this.phase.stopReason : null;
  }

  /** Fold one delta in. Returns the error that spent the assembler, if there is one. */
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
        this.phase = { kind: AssemblyPhaseKind.Stopped, stopReason: delta.stopReason };
        break;
      }
      case "usage": {
        if (this.phase.kind !== AssemblyPhaseKind.Stopped) {
          return this.outOfOrder("usage frame before message_stop");
        }
        this.phase = { kind: AssemblyPhaseKind.Finished, stopReason: this.phase.stopReason, usage: delta.usage };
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

  /** The terminal value: the assembled generation, or why there is none. */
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
    const { stopReason, usage } = this.phase;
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
      });
    } catch (error) {
      if (error instanceof z.ZodError) {
        const reason = error.issues.map((issue) => issue.message).join("; ");
        return this.fail(AiErrorCode.InconsistentStream, `the assembled generation is not valid: ${reason}`);
      }
      throw error;
    }
  }

  /**
   * What arrived before the stream stopped short: its text and reasoning, in order, or `null` when there is none. A tool
   * call is left out, since half of one cannot be run or replayed.
   */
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
        // An empty block with nothing to replay is no block at all.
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

  /**
   * A tool call the output cap cut off. Not retryable: the same call under the same cap is cut off the same way, and
   * reasoning counts against the cap, so the budget can be gone before the call's input starts. The message names the
   * tokens spent, the cap and whether the model reasoned first; `partial` is the cut-off call with an empty input (its
   * name and id, never half an input), so a loop can answer it.
   */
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

  /** A delta that came in the wrong order or place: the one `stream_out_of_order` failure. */
  private outOfOrder(message: string): AiCallError {
    return this.fail(AiErrorCode.StreamOutOfOrder, message);
  }

  /** The assembler is spent by its first error: later ones are not recorded. */
  private failWith(error: AiCallError): AiCallError {
    if (this.phase.kind !== AssemblyPhaseKind.Failed) {
      this.phase = { kind: AssemblyPhaseKind.Failed, error };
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

/**
 * A call the model's context window stopped: what was sent and what it had said filled it. Not retryable as it stands,
 * and a larger `maxOutputTokens` does not help: only sending less does.
 */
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

/** Fold a whole delta sequence at once, for fixtures and for bindings that buffer. */
export function assemble(deltas: Iterable<AiDelta>): AiTurn | AiCallError {
  const assembler = new StreamAssembler();
  for (const delta of deltas) {
    if (assembler.add(delta) !== null) {
      break;
    }
  }
  return assembler.finish();
}
