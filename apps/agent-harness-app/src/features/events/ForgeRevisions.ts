import { EventType } from "@agent-harness/event-bus";
import type { ForgeChangedPayload } from "@agent-harness/event-bus";

/**
 * The highest revision of a watched pull request that a `forge.pr_changed` event carried, per `provider|repo|number`.
 * A pure map, no timer and no polling: the bus handler writes it, the PR tab reads it. A lower revision never lowers it.
 */
const revisions = new Map<string, number>();
const listeners = new Set<() => void>();
let version = 0;

export const forgeRevisionKey = (provider: string, repo: string, number: number): string => `${provider}|${repo}|${number}`;

export function getRevision(key: string): number {
  return revisions.get(key) ?? 0;
}

/** Stores the revision when it is higher than the held one. Answers true when it grew. */
export function setRevision(key: string, revision: number): boolean {
  if (!Number.isSafeInteger(revision) || revision <= getRevision(key)) return false;
  revisions.set(key, revision);
  version += 1;
  for (const listener of [...listeners]) listener();
  return true;
}

/** For `useSyncExternalStore`: a snapshot that changes when any revision grows. */
export const subscribeRevisions = (listener: () => void): (() => void) => { listeners.add(listener); return () => { listeners.delete(listener); }; };
export const revisionsVersion = (): number => version;

export function resetRevisions(): void {
  revisions.clear();
  version += 1;
}

/** Called where the bus event is handled: records the revision of a `forge.pr_changed` event. */
export function recordForgeEvent(type: string, data: unknown): void {
  if (type !== EventType.ForgePrChanged || data === null || typeof data !== "object") return;
  const { provider, repo, number, revision } = data as Partial<ForgeChangedPayload>;
  if (typeof provider !== "string" || typeof repo !== "string" || typeof number !== "number" || typeof revision !== "number") return;
  setRevision(forgeRevisionKey(provider, repo, number), revision);
}
