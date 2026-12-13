// Versions of a message, derived from the timelines of a session (docs/AGENT_SESSIONS.md, "A regenerate or edit makes a new timeline that
// copies membership of the turns before the target"). A regenerate or an edit of turn T replaces the whole turn: the new timeline holds T's
// predecessors, then its own turn at the same position. So the versions at a position are the distinct turns that follow the same
// predecessor on any timeline. The timeline that first holds a version made it (timelines come oldest first), and its `branchReason` says how:
//   - root or edit: the version has its own user message; it starts a new user version.
//   - regenerate: the user message is the target's copy; only the answer is new, so it is another answer to the same user version.
// A branch from a message is a new session, with timelines of its own, so it never appears here: branches are not versions.

export type VersionTimeline = { readonly id: string; readonly parentTimelineId: string | null; readonly branchReason: string };

/** The turn ids of each timeline, in order (`turns.list`). A timeline not loaded yet counts as empty. */
export type TurnsByTimeline = Readonly<Record<string, readonly string[]>>;

/** One message's cycle: which version is shown, and the timeline to show for the version before and after. */
export type Cycle = { readonly index: number; readonly count: number; readonly previous: string | null; readonly next: string | null };

export type Cycles = {
  /** Answers to this user message made by regenerating: shown on the assistant message. */
  readonly answer: Cycle | null;
  /** Versions of the user message made by editing: shown under the user message. */
  readonly user: Cycle | null;
};

type Version = {
  readonly turnId: string;
  readonly userKey: string;
  /** The timelines that hold this version, oldest first. */
  readonly holders: readonly string[];
};

const at = (list: readonly string[] | undefined, index: number): string | null => list?.[index] ?? null;

/** The versions at one position, oldest first, for the turns that follow `predecessor`. */
function versionsAt(timelines: readonly VersionTimeline[], turns: TurnsByTimeline, position: number, predecessor: string | null): Version[] {
  const order: string[] = [];
  const holders = new Map<string, string[]>();
  for (const timeline of timelines) {
    const list = turns[timeline.id];
    const turnId = at(list, position);
    if (turnId === null || at(list, position - 1) !== predecessor) {
      continue;
    }
    if (!holders.has(turnId)) {
      order.push(turnId);
      holders.set(turnId, []);
    }
    holders.get(turnId)!.push(timeline.id);
  }
  const reasonOf = new Map(timelines.map((timeline) => [timeline.id, timeline] as const));
  const keyOf = new Map<string, string>();
  const userKey = (turnId: string): string => {
    const known = keyOf.get(turnId);
    if (known !== undefined) {
      return known;
    }
    const owner = reasonOf.get(holders.get(turnId)![0]!)!;
    // A regenerate answers the turn it was made from, which sits on the parent timeline at the same position.
    const target = owner.branchReason === "regenerate" && owner.parentTimelineId !== null ? at(turns[owner.parentTimelineId], position) : null;
    const key = target !== null && target !== turnId && holders.has(target) ? userKey(target) : turnId;
    keyOf.set(turnId, key);
    return key;
  };
  return order.map((turnId) => ({ turnId, userKey: userKey(turnId), holders: holders.get(turnId)! }));
}

/** The timeline that follows a version: the newest one that holds it, so the conversation after it is the latest. */
const timelineOfVersion = (version: Version): string => version.holders[version.holders.length - 1]!;

function cycleOf(shown: number, ids: readonly string[]): Cycle | null {
  if (ids.length < 2) {
    return null;
  }
  return { index: shown + 1, count: ids.length, previous: shown > 0 ? ids[shown - 1]! : null, next: shown < ids.length - 1 ? ids[shown + 1]! : null };
}

/** For each turn of `currentTimelineId` (by turn id): the cycles of its answer and of its user message; absent when there is one version. */
export function cyclesOf(timelines: readonly VersionTimeline[], turns: TurnsByTimeline, currentTimelineId: string): Readonly<Record<string, Cycles>> {
  const current = turns[currentTimelineId] ?? [];
  const result: Record<string, Cycles> = {};
  current.forEach((turnId, position) => {
    const versions = versionsAt(timelines, turns, position, at(current, position - 1));
    const shown = versions.find((version) => version.turnId === turnId);
    if (shown === undefined) {
      return;
    }
    const answers = versions.filter((version) => version.userKey === shown.userKey);
    const answer = cycleOf(
      answers.findIndex((version) => version === shown),
      answers.map(timelineOfVersion),
    );
    // One entry per user version, in order; going there shows its newest answer.
    const keys = [...new Set(versions.map((version) => version.userKey))];
    const user = cycleOf(
      keys.indexOf(shown.userKey),
      keys.map((key) => timelineOfVersion(versions.filter((version) => version.userKey === key).at(-1)!)),
    );
    if (answer !== null || user !== null) {
      result[turnId] = { answer, user };
    }
  });
  return result;
}
