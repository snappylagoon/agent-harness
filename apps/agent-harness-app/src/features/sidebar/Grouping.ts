import { AttentionTier, compareAttention } from "@agent-harness/client-sdk";
import { MODEL_LABEL } from "../chat/Settings";
import { isArchived } from "../sessions/Edit";

// What the sidebar's session list shows, as plain data: the filter and the order (the archived sessions are not listed: Settings > Sessions > Archived has them). The component only draws it.

export type SessionRow = { readonly id: string; readonly title: string | null; readonly agentRef: string; readonly state: string; readonly updatedAt: string; readonly labels: Readonly<Record<string, string>>; readonly ownerId?: string };

/** The list in the order it is drawn: `attention` (a pending approval) first, then `rest`. There is no header between them. */
export type SessionGroups<T extends SessionRow> = { readonly attention: T[]; readonly rest: T[] };

export const sessionTitle = (row: SessionRow): string => row.title ?? "Untitled session";

/** The longest owner label a row shows. */
const OWNER_LABEL_MAX = 12;

/** Who owns a row that is not the current person's (a project member's session, with `access.project_roles`): a short id; null for your own or when unknown. */
export function ownerLabel(row: SessionRow, me: string | null): string | null {
  const owner = row.ownerId ?? null;
  return owner === null || me === null || owner === me ? null : owner.slice(0, OWNER_LABEL_MAX);
}

export const modelOf = (row: SessionRow): string | null => row.labels[MODEL_LABEL] ?? null;

/** Does the row fit what was typed? Every word must appear in the title, the agent, the model or the id (case does not matter). */
export function matchesQuery(row: SessionRow, query: string): boolean {
  const words = query.toLowerCase().split(/\s+/).filter((word) => word !== "");
  const haystack = `${sessionTitle(row)} ${row.agentRef} ${modelOf(row) ?? ""} ${row.id}`.toLowerCase();
  return words.every((word) => haystack.includes(word));
}

/** How the list is ordered: by the time of the last change (default), or by how much each session asks for attention (the tier the host stamps). */
export const SortMode = { Recent: "recent", Smart: "smart" } as const;
export type SortMode = (typeof SortMode)[keyof typeof SortMode];

/** One row of `sessions.attention`, as the client returns it. */
export type AttentionItem = { readonly sessionId: string; readonly tier: AttentionTier; readonly stampedAt: string; readonly lastActivityAt: string; readonly restored: boolean };

export type GroupOptions = { readonly sort?: SortMode; readonly tiers?: ReadonlyMap<string, AttentionItem> };

const TIER_LABEL: Readonly<Record<AttentionTier, string>> = {
  [AttentionTier.NeedsInput]: "Needs input",
  [AttentionTier.RecentlyDone]: "Recently done",
  [AttentionTier.Working]: "Working",
  [AttentionTier.Stale]: "Stale",
  [AttentionTier.Idle]: "Idle",
};

/** The short text of a tier on a row; a restored row (no live event confirmed it yet) adds "Unconfirmed". The host already decays a quiet restored row to stale. */
export const rowTierLabel = (item: AttentionItem): string => (item.restored ? `${TIER_LABEL[item.tier]} · Unconfirmed` : TIER_LABEL[item.tier]);

/** Status indicator on a plain session row: a spinner while working, an indication dot when done and not yet checked, or none. */
export const RowIndicator = { None: "none", Working: "working", DoneUnseen: "done_unseen" } as const;
export type RowIndicator = (typeof RowIndicator)[keyof typeof RowIndicator];

/** Which status indicator a plain session row shows, from its attention tier, whether it is the open session and whether a sub-agent of it is working: a sub-agent's work is the session's work in progress, so it shows the spinner too. */
export function rowIndicatorOf(tier: AttentionTier | undefined, current: boolean, subAgentWorking = false): RowIndicator {
  if (tier === AttentionTier.Working || subAgentWorking) {
    return RowIndicator.Working;
  }
  if (tier === AttentionTier.RecentlyDone && !current) {
    return RowIndicator.DoneUnseen;
  }
  return RowIndicator.None;
}

const byUpdated = (a: SessionRow, b: SessionRow): number => Date.parse(b.updatedAt) - Date.parse(a.updatedAt);

/**
 * The rows that fit `query`, most recent first: the live sessions (any state but archived), the ones that need attention (a pending approval)
 * first. Whether a turn is running is not in the sessions list. With `sort: Smart` the rest is in tier order (needs input, recently done, working,
 * stale, idle; the newest activity first inside a tier) and a row with no tier comes last, newest first.
 */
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
  return { attention, rest };
}
