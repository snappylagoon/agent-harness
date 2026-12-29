import { AttentionTier, type SessionListItem } from "@agent-harness/client-sdk";
import { SessionActivity } from "@agent-harness/protocol";
import { MODEL_LABEL } from "../chat/Settings";
import { isArchived } from "../sessions/Edit";


export type SessionRow = { readonly id: string; readonly title: string | null; readonly agentRef: string; readonly state: string; readonly createdAt: string; readonly lastUserRequestAt?: SessionListItem["lastUserRequestAt"]; readonly updatedAt: string; readonly labels: Readonly<Record<string, string>>; readonly ownerId?: string; readonly sessionType?: string };

export type SessionGroups<T extends SessionRow> = { readonly attention: T[]; readonly pinned: T[]; readonly rest: T[] };

export const sessionTitle = (row: SessionRow): string => row.title ?? "Untitled session";

const OWNER_LABEL_MAX = 12;

export function ownerLabel(row: SessionRow, me: string | null): string | null {
  const owner = row.ownerId ?? null;
  return owner === null || me === null || owner === me ? null : owner.slice(0, OWNER_LABEL_MAX);
}

export const modelOf = (row: SessionRow): string | null => row.labels[MODEL_LABEL] ?? null;

export function matchesQuery(row: SessionRow, query: string): boolean {
  const words = query.toLowerCase().split(/\s+/).filter((word) => word !== "");
  const haystack = `${sessionTitle(row)} ${row.agentRef} ${modelOf(row) ?? ""} ${row.id}`.toLowerCase();
  return words.every((word) => haystack.includes(word));
}

export type AttentionItem = { readonly sessionId: string; readonly tier: AttentionTier; readonly stampedAt: string; readonly lastActivityAt: string; readonly restored: boolean };

export type GroupOptions = { readonly pinned?: ReadonlySet<string>; readonly keep?: (row: SessionRow) => boolean };

const TIER_LABEL: Readonly<Record<AttentionTier, string>> = {
  [AttentionTier.NeedsInput]: "Needs input",
  [AttentionTier.RecentlyDone]: "Recently done",
  [AttentionTier.Working]: "Working",
  [AttentionTier.Stale]: "Stale",
  [AttentionTier.Idle]: "Idle",
};

export const rowTierLabel = (item: AttentionItem): string => (item.restored ? `${TIER_LABEL[item.tier]} · Unconfirmed` : TIER_LABEL[item.tier]);

/** What a row shows beside its title. A spinner comes from the session's activity only; the tier gives the done-unseen dot. */
export const RowIndicator = { None: "none", ...SessionActivity, DoneUnseen: "done_unseen" } as const;
export type RowIndicator = (typeof RowIndicator)[keyof typeof RowIndicator];

export function rowIndicatorOf(activity: SessionActivity | undefined, tier: AttentionTier | undefined, current: boolean): RowIndicator {
  if (activity !== undefined) {
    return activity;
  }
  return tier === AttentionTier.RecentlyDone && !current ? RowIndicator.DoneUnseen : RowIndicator.None;
}

const requestTime = (row: SessionRow) => Date.parse(row.lastUserRequestAt ?? row.createdAt);

export const byLastUserRequest = (a: SessionRow, b: SessionRow) =>
  requestTime(b) - requestTime(a) || a.id.localeCompare(b.id);

export function groupSessions<T extends SessionRow>(rows: readonly T[], needsApproval: ReadonlySet<string>, query: string, options: GroupOptions = {}): SessionGroups<T> {
  const sorted = rows.filter((row) => !isArchived(row) && matchesQuery(row, query) && (options.keep?.(row) ?? true))
    .sort(byLastUserRequest);
  const attention: T[] = [];
  const rest: T[] = [];
  const pins = new Map<string, T>();
  for (const row of sorted) {
    if (needsApproval.has(row.id)) attention.push(row);
    else if (options.pinned?.has(row.id)) pins.set(row.id, row);
    else rest.push(row);
  }
  const pinned: T[] = [];
  for (const id of options.pinned ?? []) {
    const row = pins.get(id);
    if (row) pinned.push(row);
  }
  return { attention, pinned, rest };
}
