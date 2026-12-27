export const DEFAULT_MAX_LIVE_SUBAGENTS_PER_TREE = 128;
export const DEFAULT_MAX_CONCURRENT_STARTS = 8;

function positiveOr(limit: number | undefined, fallback: number): number {
  return limit !== undefined && Number.isInteger(limit) && limit >= 1 ? limit : fallback;
}

let treeLimit = DEFAULT_MAX_LIVE_SUBAGENTS_PER_TREE;

export function setMaxLiveSubagentsPerTree(limit: number | undefined): void {
  treeLimit = positiveOr(limit, DEFAULT_MAX_LIVE_SUBAGENTS_PER_TREE);
}

export function maxLiveSubagentsPerTree(): number {
  return treeLimit;
}

let startLimit = DEFAULT_MAX_CONCURRENT_STARTS;

export function setMaxConcurrentStarts(limit: number | undefined): void {
  startLimit = positiveOr(limit, DEFAULT_MAX_CONCURRENT_STARTS);
}

export function maxConcurrentStarts(): number {
  return startLimit;
}

export type AiTreeReservation = {
  readonly treeId: string;
  release(): void;
};

export type AiTreeFull = {
  readonly full: true;
  readonly treeId: string;
  readonly running: number;
  readonly limit: number;
};

export function isTreeFull(result: AiTreeReservation | AiTreeFull): result is AiTreeFull {
  return "full" in result;
}

export function treeFullMessage(full: Pick<AiTreeFull, "running" | "limit">): string {
  return `no more sub-agents can start in this task tree: ${full.running} of ${full.limit} are live. Wait for one to finish, then try again.`;
}

/** A pool that rejects at the limit (it never queues): live sub-agents per task tree. */
export class AiTreeSlots {
  private readonly live = new Map<string, number>();

  running(treeId: string): number {
    return this.live.get(treeId) ?? 0;
  }

  /** Synchronous on purpose: the caller reserves before any await, so no window exists. */
  reserve(treeId: string, limit: number): AiTreeReservation | AiTreeFull {
    const running = this.running(treeId);
    if (running >= limit) {
      return { full: true, treeId, running, limit };
    }
    this.live.set(treeId, running + 1);
    let released = false;
    return {
      treeId,
      release: () => {
        if (released) {
          return;
        }
        released = true;
        const left = this.running(treeId) - 1;
        if (left <= 0) {
          this.live.delete(treeId);
        } else {
          this.live.set(treeId, left);
        }
      },
    };
  }
}

export const treeSlots = new AiTreeSlots();
