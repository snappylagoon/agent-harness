/**
 * Admission scheduler for git children and forge (gh) children. Pure: no process is spawned here, the clock is injected.
 *
 * Rules:
 * - Every request has a class (general, network, checkout, forge) and a priority tier (Background, Normal, Interactive).
 * - Each class has its own budget of slots (`GIT_BUDGETS`). An Interactive request may also use the class's
 *   reserve slots (`GIT_INTERACTIVE_RESERVE` extra). Waiting work never uses a reserve slot, whatever its age.
 * - A free slot goes to the queued request with the highest rank: `priority + floor(waited / GIT_AGING_MS)`
 *   (not capped, so waiting work cannot starve). Equal rank: first in, first out.
 * - For a known repository, concurrent reads share access and a write is exclusive across classes.
 *   A waiting noninteractive writer lets one interactive read through before it takes its turn.
 * - A slot is held until the caller calls `release()` (the git child has exited and is drained).
 * - Queue cap: when `GIT_BACKGROUND_QUEUE_CAP` Background requests already wait, a new Background read is
 *   rejected with `GitQueueFull`. An Interactive or Normal request, or any write, is never rejected.
 */

export const GitPriority = { Background: 0, Normal: 1, Interactive: 2 } as const;
export type GitPriority = (typeof GitPriority)[keyof typeof GitPriority];

export const GitClass = { General: "general", Network: "network", Checkout: "checkout", Forge: "forge" } as const;
export type GitClass = (typeof GitClass)[keyof typeof GitClass];

export const GIT_BUDGETS: Readonly<Record<GitClass, number>> = { general: 4, network: 3, checkout: 2, forge: 4 };
/** Extra slots per class that only an Interactive request may take. */
export const GIT_INTERACTIVE_RESERVE = 1;
/** Waiting work rises one rank every this many milliseconds. */
export const GIT_AGING_MS = 15_000;
/** The most Background requests that may wait in the queue. */
export const GIT_BACKGROUND_QUEUE_CAP = 32;

export class GitQueueFull extends Error {
  constructor(readonly cls: GitClass) {
    super(`background queue full (${cls})`);
    this.name = "GitQueueFull";
  }
}

export class GitScheduleAborted extends Error {
  constructor() {
    super("aborted");
    this.name = "GitScheduleAborted";
  }
}

export interface IGitRequest {
  readonly cls: GitClass;
  readonly priority: GitPriority;
  /** A write call is never dropped by the queue cap. */
  readonly write: boolean;
  readonly repository?: string;
}

export interface IGitSchedulerOptions {
  readonly now?: () => number;
  readonly budgets?: Partial<Record<GitClass, number>>;
  readonly reserve?: number;
  readonly agingMs?: number;
  readonly backgroundCap?: number;
}

type Entry = {
  readonly request: IGitRequest;
  readonly queuedAt: number;
  readonly seq: number;
  yieldedToInteractive?: true;
  readonly grant: (release: () => void) => void;
  readonly reject: (error: Error) => void;
  readonly cleanup: () => void;
};

const NETWORK = new Set(["fetch", "pull", "push", "clone", "ls-remote"]);
const CHECKOUT = new Set(["checkout", "switch", "restore", "reset", "merge", "rebase", "stash", "clean", "cherry-pick", "revert"]);
const WORKTREE_CHECKOUT = new Set(["add", "remove", "move"]);

/** The class of a git call, by its first command (options and `-c key=value` pairs are skipped). */
export function classifyGit(args: readonly string[]): GitClass {
  let at = 0;
  while (at < args.length && (args[at] === "-c" || args[at]!.startsWith("-"))) at += args[at] === "-c" ? 2 : 1;
  const command = args[at];
  if (command === undefined) return GitClass.General;
  if (NETWORK.has(command)) return GitClass.Network;
  if (command === "remote") return args[at + 1] === "update" ? GitClass.Network : GitClass.General;
  if (command === "worktree") return WORKTREE_CHECKOUT.has(args[at + 1] ?? "") ? GitClass.Checkout : GitClass.General;
  if (command === "clone") return GitClass.Network;
  return CHECKOUT.has(command) ? GitClass.Checkout : GitClass.General;
}

export class GitScheduler {
  private readonly now: () => number;
  private readonly budgets: Record<GitClass, number>;
  private readonly reserve: number;
  private readonly agingMs: number;
  private readonly backgroundCap: number;
  private readonly repositories = new Map<string, "writing" | number>();
  private readonly active = Object.fromEntries(Object.values(GitClass).map((cls) => [cls, 0])) as Record<GitClass, number>;
  private queue: Entry[] = [];
  private seq = 0;

  constructor(options: IGitSchedulerOptions = {}) {
    this.now = options.now ?? (() => performance.now());
    this.budgets = { ...GIT_BUDGETS, ...options.budgets };
    this.reserve = options.reserve ?? GIT_INTERACTIVE_RESERVE;
    this.agingMs = options.agingMs ?? GIT_AGING_MS;
    this.backgroundCap = options.backgroundCap ?? GIT_BACKGROUND_QUEUE_CAP;
  }

  /** The number of requests that wait (of one class, or of all classes without an argument). */
  depth(cls?: GitClass): number {
    return cls === undefined ? this.queue.length : this.queue.filter((entry) => entry.request.cls === cls).length;
  }

  /** The number of slots in use for a class. */
  running(cls: GitClass): number {
    return this.active[cls];
  }

  setBudgets(budgets: Partial<Record<GitClass, number>>): void {
    for (const cls of Object.values(GitClass)) {
      const next = budgets[cls];
      if (next !== undefined) this.budgets[cls] = Math.max(1, Math.floor(next));
    }
    this.pump();
  }

  /** Resolves with a `release` function when a slot is granted. Rejects with `GitQueueFull` or `GitScheduleAborted`. */
  schedule(request: IGitRequest, signal?: AbortSignal): Promise<() => void> {
    if (signal?.aborted === true) return Promise.reject(new GitScheduleAborted());
    if (request.priority === GitPriority.Background && !request.write && this.queuedBackground() >= this.backgroundCap &&
        (!this.admissible(request) || (request.repository && this.queue.some(e => e.request.write && e.request.repository === request.repository)))) {
      return Promise.reject(new GitQueueFull(request.cls));
    }
    return new Promise<() => void>((grant, reject) => {
      const onAbort = (): void => {
        this.queue = this.queue.filter((entry) => entry !== queued);
        reject(new GitScheduleAborted());
        this.pump();
      };
      const queued: Entry = {
        request,
        queuedAt: this.now(),
        seq: (this.seq += 1),
        grant,
        reject,
        cleanup: () => signal?.removeEventListener("abort", onAbort),
      };
      signal?.addEventListener("abort", onAbort, { once: true });
      this.queue.push(queued);
      this.pump();
    });
  }

  private queuedBackground(): number {
    return this.queue.reduce((n, entry) => n + (entry.request.priority === GitPriority.Background ? 1 : 0), 0);
  }

  private admissible(request: IGitRequest): boolean {
    const active = request.repository && this.repositories.get(request.repository);
    if (active && (active === "writing" || request.write)) return false;
    const limit = this.budgets[request.cls] + (request.priority === GitPriority.Interactive ? this.reserve : 0);
    return this.active[request.cls] < limit;
  }

  private rank(entry: Entry, at: number): number {
    return entry.request.priority + Math.floor(Math.max(0, at - entry.queuedAt) / this.agingMs);
  }

  private pump(): void {
    for (;;) {
      const at = this.now();
      let best: Entry | undefined;
      let bestRank = -1;
      // Each waiting writer may yield once to a foreground read. Aging a
      // large batch of writes must not block status for the entire batch.
      let yielding: Entry | undefined;
      const waitingWriters = new Map<string, Entry>();
      for (const entry of this.queue) {
        const key = entry.request.repository;
        let rank = this.rank(entry, at);
        const writer = key ? waitingWriters.get(key) : undefined;
        if (key && entry.request.write) {
          if (!writer || rank > this.rank(writer, at)) waitingWriters.set(key, entry);
        } else if (writer) {
          if (entry.request.priority !== GitPriority.Interactive || writer.yieldedToInteractive ||
              writer.request.priority === GitPriority.Interactive) continue;
          rank = Math.max(rank, this.rank(writer, at) + 1);
        }
        if (!this.admissible(entry.request)) continue;
        if (rank > bestRank || (rank === bestRank && best !== undefined && entry.seq < best.seq)) {
          yielding = entry.request.write ? undefined : writer;
          best = entry;
          bestRank = rank;
        }
      }
      if (best === undefined) return;
      this.queue = this.queue.filter((entry) => entry !== best);
      if (yielding) yielding.yieldedToInteractive = true;
      best.cleanup();
      const cls = best.request.cls;
      const key = best.request.repository;
      if (key) {
        const active = this.repositories.get(key);
        this.repositories.set(key, best.request.write ? "writing" : (typeof active === "number" ? active : 0) + 1);
      }
      this.active[cls] += 1;
      let released = false;
      best.grant(() => {
        if (released) return;
        released = true;
        if (key) {
          const active = this.repositories.get(key);
          if (typeof active === "number" && active > 1) this.repositories.set(key, active - 1);
          else this.repositories.delete(key);
        }
        this.active[cls] -= 1;
        this.pump();
      });
    }
  }
}
