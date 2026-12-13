/**
 * Prompt caching (`generation.promptCaching`): a cache point where the request's stable prefix ends.
 *
 * One cache point ends the last message a user turn added (the person's message, or the tool results the loop handed
 * back), so the next call of the turn, and the next turn, read the prefix back. It goes on the request only: the
 * transcript is not changed. A model that takes no cache points gets none (`capabilities.input.cachePoints`), so nothing
 * is refused for asking; a model whose capabilities cannot be read is sent the request as it was. A model that refuses one
 * after tool results (`capabilities.input.cacheAfterToolResults`: GLM 5.3, "Cache point cannot be inserted after the
 * preceding content block") gets it on the person's last message instead, so the conversation before the turn is still
 * read back.
 *
 * Three further things, each off or neutral unless the model's capabilities say what the provider documents:
 *
 * - `generation.cachePrefixPoints`: also a point after the system block and one after the tool list, so a miss late in a
 *   long tool loop still reads those back. Never more points than `capabilities.input.cachePointsMax` (Bedrock: 4 for
 *   Claude, the message-end point and any the request already carries included); a model with no known maximum gets none.
 *   Unset, it follows `capabilities.input.cachePrefixPointsDefault`, which only Anthropic Claude models carry (on); `true` asks
 *   for it on any model that allows points, `false` turns it off.
 * - `generation.cacheTtl: "1h"`: the points ask for the 1-hour lifetime, only where `capabilities.input.cacheTtl1h` is true
 *   (a model that takes only 5 minutes can refuse the field). The default is the provider's 5 minutes.
 * - A prefix that is certainly shorter than `capabilities.input.cacheMinTokens` gets no point there: the provider would
 *   ignore it silently, so a later hit-rate view can tell "too small" from "broken". When the size is unknown (no minimum
 *   on the card, or a file in the prefix) the point is placed.
 */

import { AiCacheTtl, AiMessageSchema, AiRole, aiMessageText, type AiMessage, roughContextShares, isAiCallError } from "@agent-harness/core";
import { AiCachePointSchema, aiMessageCachePoints } from "@agent-harness/core/Messages";
import { ModelInputSchema } from "../records/ModelInput";
import type { ModelInput } from "../records/ModelInput";
import type { AiGraphStep } from "./Step";

const USER_TURN: readonly AiRole[] = [AiRole.USER, AiRole.TOOL];

/**
 * The rough token count (`Tokens.ts`) can be off by tens of percent, so a prefix is "certainly too small" only when twice
 * its estimate is still below the provider's minimum.
 */
const CERTAINLY_SMALL_FACTOR = 2;

/**
 * Whether the prefix `request` makes up to a cache point (the tools, then the system, then the messages, each included
 * only when `through` reaches it) is certainly below `minTokens`. A file in it makes its size unknown: not too small.
 */
export function cachePrefixTooSmall(request: ModelInput, minTokens: number, through: "tools" | "system" | "messages"): boolean {
  const messages = through === "messages" ? request.messages : [];
  const system = through === "tools" ? null : request.system;
  if ([system, ...messages].some((message) => message?.content.some((part) => part.kind === "file"))) {
    return false;
  }
  const shares = roughContextShares(system, messages, request.tools);
  const estimate = shares.toolDefinitions + shares.system + shares.user + shares.assistant + shares.toolCall + shares.toolResult;
  return estimate * CERTAINLY_SMALL_FACTOR < minTokens;
}

function pointCount(request: ModelInput): number {
  const inMessages = request.messages.reduce((total, message) => total + aiMessageCachePoints(message).length, 0);
  return inMessages + (request.systemCachePoint === undefined ? 0 : 1) + (request.toolsCachePoint === undefined ? 0 : 1);
}

export async function withCachePoint(request: ModelInput, step: AiGraphStep): Promise<ModelInput> {
  if (!step.promptCaching) {
    return request;
  }
  const capabilities = await step.generator.capabilities(request.settings.modelId);
  if (isAiCallError(capabilities) || !capabilities.input.cachePoints) {
    return request;
  }
  const input = capabilities.input;
  const point = AiCachePointSchema.parse(step.cacheTtl === AiCacheTtl.OneHour && input.cacheTtl1h === true ? { ttl: AiCacheTtl.OneHour } : {});
  const tooSmall = (through: "tools" | "system" | "messages"): boolean =>
    input.cacheMinTokens !== undefined && cachePrefixTooSmall(request, input.cacheMinTokens, through);
  let placed = pointCount(request);
  let out = request;
  const messageEnd = tooSmall("messages") ? null : endOfLastTurn(request, input.cacheAfterToolResults ? USER_TURN : [AiRole.USER]);
  if (messageEnd !== null) {
    const messages: AiMessage[] = [...request.messages];
    const message = messages[messageEnd] as AiMessage;
    messages[messageEnd] = AiMessageSchema.parse({ ...message, content: [...message.content, point] });
    out = ModelInputSchema.parse({ ...out, messages });
    placed += 1;
  }
  const room = (): boolean => input.cachePointsMax !== undefined && placed < input.cachePointsMax;
  if (step.cachePrefixPoints ?? input.cachePrefixPointsDefault === true) {
    const system = out.system;
    if (system !== null && out.systemCachePoint === undefined && room() && !tooSmall("system") && aiMessageText(system).trim() !== "") {
      out = ModelInputSchema.parse({ ...out, systemCachePoint: point });
      placed += 1;
    }
    if (out.tools.length > 0 && out.toolsCachePoint === undefined && room() && !tooSmall("tools")) {
      out = ModelInputSchema.parse({ ...out, toolsCachePoint: point });
      placed += 1;
    }
  }
  return out;
}

/** The index of the message the message-end point goes on, or `null` when it is already there or no message qualifies. */
function endOfLastTurn(request: ModelInput, ends: readonly AiRole[]): number | null {
  for (let at = request.messages.length - 1; at >= 0; at -= 1) {
    const message = request.messages[at] as AiMessage;
    if (ends.includes(message.role)) {
      return aiMessageCachePoints(message).length === 0 ? at : null;
    }
  }
  return null;
}
