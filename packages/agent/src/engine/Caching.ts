
import { AiCacheTtl, AiMessageSchema, AiRole, aiMessageText, type AiMessage, roughContextShares, isAiCallError } from "@agent-harness/core/Authoring";
import { AiCachePointSchema, aiMessageCachePoints } from "@agent-harness/core/Authoring";
import { ModelInputSchema } from "../records/ModelInput";
import type { ModelInput } from "../records/ModelInput";
import type { AiGraphStep } from "./Step";

const USER_TURN: readonly AiRole[] = [AiRole.USER, AiRole.TOOL];

const CERTAINLY_SMALL_FACTOR = 2;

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

function endOfLastTurn(request: ModelInput, ends: readonly AiRole[]): number | null {
  for (let at = request.messages.length - 1; at >= 0; at -= 1) {
    const message = request.messages[at] as AiMessage;
    if (ends.includes(message.role)) {
      return aiMessageCachePoints(message).length === 0 ? at : null;
    }
  }
  return null;
}
