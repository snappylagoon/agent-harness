import type { TurnView } from "../../feed/TurnView";

export const SentTargetKind = { Turn: "turn", Message: "message" } as const;
export type SentTarget = { readonly kind: (typeof SentTargetKind)[keyof typeof SentTargetKind]; readonly id: string };

export function sentTargetOf(turnId: string | null, messageId?: string | null): SentTarget | null {
  if (turnId !== null) return { kind: SentTargetKind.Turn, id: turnId };
  return messageId == null ? null : { kind: SentTargetKind.Message, id: messageId };
}

const hasBubble = (message: TurnView["userMessages"][number]): boolean => message.text !== "" || message.attachments.length > 0;

/** Match only rendered turns, and accept a live bubble once its user message arrives on the feed. */
export function hasSentMessage(target: SentTarget, rendered: readonly TurnView[], stored: readonly TurnView[], liveWithUser: string | null): boolean {
  const saved = target.kind === SentTargetKind.Turn
    ? stored.find((row) => row.turnId === target.id && row.userMessages.some(hasBubble))
    : stored.find((row) => row.userMessages.some((message) => message.messageId === target.id && hasBubble(message)));
  const turnId = saved?.turnId ?? (target.kind === SentTargetKind.Turn && target.id === liveWithUser ? liveWithUser : null);
  return turnId !== null && rendered.some((view) => view.turnId === turnId && view.userMessages.some(hasBubble));
}
