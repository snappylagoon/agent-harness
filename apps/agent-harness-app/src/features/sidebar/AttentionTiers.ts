import { useQuery } from "@tanstack/react-query";

import { AttentionTier } from "@agent-harness/client-sdk";
import { EventType } from "@agent-harness/event-bus";

import { useClient } from "../../client/ClientProvider";
import { keys } from "../../client/Query";
import { stageOf, TurnStage } from "../../feed/TurnStage";
import type { AttentionItem } from "./Grouping";

export type AttentionBusEvent = {
  readonly type: string;
  readonly time?: string;
  readonly data?: unknown;
};

const sessionIdOf = (data: unknown): string | null => {
  if (data === null || typeof data !== "object" || !("session_id" in data)) return null;
  const id = (data as { readonly session_id?: unknown }).session_id;
  return typeof id === "string" && id.trim() !== "" ? id : null;
};

const turnEndTierOf = (data: unknown): AttentionTier => {
  if (data === null || typeof data !== "object") return AttentionTier.Idle;
  const record = data as { readonly state?: unknown; readonly outcome?: unknown };
  const raw = typeof record.state === "string" ? record.state : typeof record.outcome === "string" ? record.outcome : null;
  return stageOf(raw) === TurnStage.FinalAnswer ? AttentionTier.RecentlyDone : AttentionTier.Idle;
};

const nextTierOf = (type: string, data: unknown): AttentionTier | null => {
  switch (type) {
    case EventType.TurnStarted:
      return AttentionTier.Working;
    case EventType.TurnWaiting:
    case EventType.SessionQuestionAsked:
    case EventType.SessionApprovalAsked:
      return AttentionTier.NeedsInput;
    case EventType.TurnEnded:
      return turnEndTierOf(data);
    case EventType.TurnFailed:
    case EventType.TurnCancelled:
      return AttentionTier.Idle;
    default:
      return null;
  }
};

const validTimeOf = (time: unknown): string | null =>
  typeof time === "string" && time.trim() !== "" && !Number.isNaN(Date.parse(time)) ? time : null;

export function applyTurnEventToAttentionMap(
  current: ReadonlyMap<string, AttentionItem>,
  event: AttentionBusEvent,
): ReadonlyMap<string, AttentionItem> {
  const nextTier = nextTierOf(event.type, event.data);
  if (nextTier === null) return current;
  const sessionId = sessionIdOf(event.data);
  if (sessionId === null) return current;
  const existing = current.get(sessionId);
  if (existing === undefined) return current;
  const eventTime = validTimeOf(event.time);
  const lastActivityAt = eventTime ?? existing.lastActivityAt;
  const tierChanged = existing.tier !== nextTier;
  const stampedAt = tierChanged ? (eventTime ?? existing.stampedAt) : existing.stampedAt;
  if (!tierChanged && lastActivityAt === existing.lastActivityAt && stampedAt === existing.stampedAt && !existing.restored) {
    return current;
  }
  const next = new Map(current);
  next.set(sessionId, { ...existing, tier: nextTier, stampedAt, lastActivityAt, restored: false });
  return next;
}

export function useAttentionTiers(projectId: string | null, enabled = true) {
  const client = useClient();
  return useQuery({
    queryKey: keys.sessions.attention(projectId ?? ""),
    enabled,
    queryFn: async (): Promise<ReadonlyMap<string, AttentionItem>> => {
      const result = await client.sessions.attention(projectId === null ? { noProject: true, topLevel: true } : { projectId, topLevel: true });
      return new Map(result.items.map((item) => [item.sessionId, item]));
    },
  });
}
