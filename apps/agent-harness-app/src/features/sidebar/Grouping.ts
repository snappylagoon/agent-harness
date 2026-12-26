import { AttentionTier, compareAttention } from "@agent-harness/client-sdk";
import { SessionActivity } from "@agent-harness/protocol";
import { MODEL_LABEL } from "../chat/Settings";
import { isArchived } from "../sessions/Edit";


export type SessionRow = { readonly id: string; readonly title: string | null; readonly agentRef: string; readonly state: string; readonly updatedAt: string; readonly labels: Readonly<Record<string, string>>; readonly ownerId?: string; readonly sessionType?: string };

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

export const SortMode = { Recent: "recent", Smart: "smart" } as const;
export type SortMode = (typeof SortMode)[keyof typeof SortMode];

export type AttentionItem = { readonly sessionId: string; readonly tier: AttentionTier; readonly stampedAt: string; readonly lastActivityAt: string; readonly restored: boolean };

export type GroupOptions = { readonly sort?: SortMode; readonly tiers?: ReadonlyMap<string, AttentionItem>; readonly pinned?: ReadonlySet<string> };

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

const byUpdated = (a: SessionRow, b: SessionRow): number => Date.parse(b.updatedAt) - Date.parse(a.updatedAt);

export function groupSessions<T extends SessionRow>(rows: readonly T[], needsApproval: ReadonlySet<string>, query: string, options: GroupOptions = {}): SessionGroups<T> {
  const sorted = rows.filter((row) => !isArchived(row) && matchesQuery(row, query)).sort(byUpdated);
  const attention = sorted.filter((row) => needsApproval.has(row.id));
  const rest = sorted.filter((row) => !needsApproval.has(row.id));
  const tiers = options.tiers;
  if (options.sort === SortMode.Smart && tiers !== undefined) {
    const key = (row: T) => {
      const item = tiers.get(row.id);
      return item === undefined ? null : { id: row.id, tier: item.tier, lastActivityAt: item.lastActivityAt };
    };
    rest.sort((a, b) => {
      const left = key(a);
      const right = key(b);
      if (left === null || right === null) {
        return left === right ? 0 : left === null ? 1 : -1;
      }
      return compareAttention(left, right);
    });
  }
  const pinnedIds = options.pinned;
  const pinned = pinnedIds === undefined ? [] : rest.filter((row) => pinnedIds.has(row.id));
  const others = pinnedIds === undefined ? rest : rest.filter((row) => !pinnedIds.has(row.id));
  return { attention, pinned, rest: others };
}
