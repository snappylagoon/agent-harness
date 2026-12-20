
export type VersionTimeline = { readonly id: string; readonly parentTimelineId: string | null; readonly branchReason: string };

export type TurnsByTimeline = Readonly<Record<string, readonly string[]>>;

export type Cycle = { readonly index: number; readonly count: number; readonly previous: string | null; readonly next: string | null };

export type Cycles = {
  readonly answer: Cycle | null;
  readonly user: Cycle | null;
};

type Version = {
  readonly turnId: string;
  readonly userKey: string;
  readonly holders: readonly string[];
};

const at = (list: readonly string[] | undefined, index: number): string | null => list?.[index] ?? null;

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
    const target = owner.branchReason === "regenerate" && owner.parentTimelineId !== null ? at(turns[owner.parentTimelineId], position) : null;
    const key = target !== null && target !== turnId && holders.has(target) ? userKey(target) : turnId;
    keyOf.set(turnId, key);
    return key;
  };
  return order.map((turnId) => ({ turnId, userKey: userKey(turnId), holders: holders.get(turnId)! }));
}

const timelineOfVersion = (version: Version): string => version.holders[version.holders.length - 1]!;

function cycleOf(shown: number, ids: readonly string[]): Cycle | null {
  if (ids.length < 2) {
    return null;
  }
  return { index: shown + 1, count: ids.length, previous: shown > 0 ? ids[shown - 1]! : null, next: shown < ids.length - 1 ? ids[shown + 1]! : null };
}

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
