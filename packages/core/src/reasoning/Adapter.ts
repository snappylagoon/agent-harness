/**
 * A reasoning adapter: everything one model family needs to be asked to think and to be handed its own thinking back.
 *
 * Models do not agree on any of it. Claude signs every thinking block and rejects a replay that lost, altered or never had
 * the signature (`messages.N.content.0.thinking.signature: Field required`); GLM, Kimi, Grok and DeepSeek return reasoning
 * with no signature, and some fail when it is sent back; Ollama takes it as a plain `thinking` string. So the rules live in
 * one adapter per family (`Registry.ts` lists them), and nothing else in the code asks "is this Claude?".
 *
 * What an adapter says:
 * - REQUEST: `requestFields` maps the common effort (off, low, medium, high, xhigh, max) and budget to the provider's own
 *   fields, or refuses what the family does not take. It is the validation that used to sit in `bedrock/Claude.ts`.
 * - RESPONSE: reasoning comes back through the protocol's own shape (Converse `reasoningContent`, Ollama `thinking`), which
 *   the protocol map turns into `AiReasoning` parts; the client then stamps each part with the adapter's `family`
 *   (`AiReasoning.origin`), so a later replay knows who wrote it.
 * - REPLAY: `replay` says which earlier reasoning parts this family is sent back. Default is to drop: a part is sent only to
 *   the family that wrote it, and where the provider signs, only signed and unmodified. A signature is never made up.
 */

import type { AiCallError } from "../Errors";
import type { AiResolvedTextSettings } from "../generation/Settings";
import type { AiReasoning } from "../Messages";

/** What a family is sent back of the reasoning in the history. */
export const ReasoningReplay = {
  /** Nothing: the family does not need it back, or fails when it is sent. */
  None: "none",
  /** Its own blocks, text as written (Ollama's `thinking`). */
  Own: "own",
  /** Its own blocks, and only the ones that carry the provider's signature or redacted data. */
  OwnSigned: "own_signed",
} as const;
export type ReasoningReplay = (typeof ReasoningReplay)[keyof typeof ReasoningReplay];

/** The wire fields a request adds for reasoning (`additionalModelRequestFields` on Converse). */
export type ReasoningFields = Record<string, unknown>;

export type AiReasoningAdapter = {
  /** The origin it stamps on the reasoning its models write, and the one it accepts back: the lab id. */
  readonly family: string;
  /** What it is sent back of the history. */
  readonly replay: ReasoningReplay;
  /** Takes a provider-side model id of this family (a Bedrock binding knows only the wire id). */
  readonly matchesModelId?: (modelId: string) => boolean;
  /** Whether the call thinks: an effort says so, and with none given the model's own default does. */
  thinks(settings: AiResolvedTextSettings): boolean;
  /** The wire fields that ask for the call's reasoning, or why it cannot be made. */
  requestFields(settings: AiResolvedTextSettings, options: { readonly display?: string }): ReasoningFields | AiCallError;
};

/**
 * Whether `part` may be sent to a model of this adapter's family. The one rule: only what the family wrote (a part of
 * unknown origin is taken as its own when the family takes plain text, and when it signs only if it carries a signature,
 * which proves the signer), and for `own_signed` only a block that carries a signature or redacted data.
 */
export function replayable(adapter: AiReasoningAdapter, part: AiReasoning): boolean {
  if (adapter.replay === ReasoningReplay.None) {
    return false;
  }
  if (adapter.replay === ReasoningReplay.Own) {
    return part.origin === null || part.origin === adapter.family;
  }
  // Of a block with no origin only a signature vouches: another family's redacted block (Grok sends one) proves nothing.
  const vouched = part.origin === null ? part.signature !== null : part.signature !== null || part.redactedData !== null;
  return vouched && (part.origin === null || part.origin === adapter.family);
}
