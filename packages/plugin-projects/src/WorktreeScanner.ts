import { normalizePath } from "./Git";
import type { GitRunner } from "./Git";
import { scanWorktrees, worktreeFingerprint } from "./WorktreeScan";
import type { IScanOptions, IWorktreeScan } from "./WorktreeScan";
import { IDLE_SCAN, lastGood, reduceScan, ScanEventKind, ScanPhase } from "./WorktreeScanState";
import type { IKnownScan, ScanEvent, ScanState } from "./WorktreeScanState";

/** How long a scan counts as fresh, in ms. After that the next request checks the fingerprint, and runs git only when it changed. */
export const SCAN_TTL_MS = 2_000;

/** What a request gets: the scan, and the error of the newest scan when it failed and the answer is the last good one. */
export interface IScanOutcome {
  readonly scan: IWorktreeScan;
  /** Null when the scan is current. A message when the newest scan failed and `scan` is the last good one. */
  readonly error: string | null;
}

export interface IWorktreeScannerOptions {
  readonly git?: GitRunner;
  readonly ttlMs?: number;
  readonly now?: () => number;
  /** Replaces the scan (tests). */
  readonly scan?: (start: string, options: IScanOptions) => Promise<IWorktreeScan>;
  /** Replaces the fingerprint (tests). */
  readonly fingerprint?: (commonDir: string) => string;
}

interface Slot {
  state: ScanState;
  running: Promise<IScanOutcome> | null;
}

const messageOf = (error: unknown): string => ((error instanceof Error ? error.message : String(error)).split(/\r?\n/)[0] ?? "").trim().slice(0, 200);

/**
 * One scan per repository at a time (`start` is the repository's folder), a short cache, and a fingerprint check that skips the git call
 * when nothing changed. Concurrent requests share the running scan. A failed scan answers with the last good one and its error.
 * The state of each slot moves only through `reduceScan`.
 */
export class WorktreeScanner {
  private readonly git: GitRunner | undefined;
  private readonly ttlMs: number;
  private readonly now: () => number;
  private readonly scanFn: (start: string, options: IScanOptions) => Promise<IWorktreeScan>;
  private readonly fingerprintOf: (commonDir: string) => string;
  private readonly slots = new Map<string, Slot>();

  constructor(options: IWorktreeScannerOptions = {}) {
    this.git = options.git;
    this.ttlMs = options.ttlMs ?? SCAN_TTL_MS;
    this.now = options.now ?? Date.now;
    this.scanFn = options.scan ?? scanWorktrees;
    this.fingerprintOf = options.fingerprint ?? worktreeFingerprint;
  }

  /** The state of the repository at `start`, for tests and diagnostics. */
  stateOf(start: string): ScanState {
    return this.slots.get(normalizePath(start))?.state ?? IDLE_SCAN;
  }

  /** Says the repository at `start` may have changed (a watcher fired): the next request checks again. */
  invalidate(start: string): void {
    const slot = this.slots.get(normalizePath(start));
    if (slot !== undefined) slot.state = reduceScan(slot.state, { kind: ScanEventKind.Invalidated });
  }

  /** Says every scan of the repository with this git common dir may be old (a watcher saw its admin files change). */
  invalidateRepo(commonDir: string): void {
    const key = normalizePath(commonDir);
    for (const slot of this.slots.values()) {
      const known = lastGood(slot.state);
      if (known !== null && normalizePath(known.scan.commonDir) === key) slot.state = reduceScan(slot.state, { kind: ScanEventKind.Invalidated });
    }
  }

  /** Forgets the repository at `start`. */
  forget(start: string): void {
    this.slots.delete(normalizePath(start));
  }

  /** The worktrees of the repository at `start`. Throws only when there is no good scan to answer with. */
  async scan(start: string, options: { readonly force?: boolean } = {}): Promise<IScanOutcome> {
    const key = normalizePath(start);
    let slot = this.slots.get(key);
    if (slot === undefined) {
      slot = { state: IDLE_SCAN, running: null };
      this.slots.set(key, slot);
    }
    if (options.force === true) this.feed(slot, { kind: ScanEventKind.Invalidated });
    this.feed(slot, { kind: ScanEventKind.Requested, now: this.now(), ttlMs: this.ttlMs });
    if (slot.running !== null) return await slot.running;
    if (slot.state.phase !== ScanPhase.Scanning) return this.answer(slot.state);
    const running = this.run(slot, start).finally(() => {
      slot.running = null;
    });
    slot.running = running;
    return await running;
  }

  private feed(slot: Slot, event: ScanEvent): void {
    slot.state = reduceScan(slot.state, event);
  }

  private async run(slot: Slot, start: string): Promise<IScanOutcome> {
    const last = lastGood(slot.state);
    try {
      // a scan read from the files is never kept by its fingerprint: git is tried again (the scan itself backs off when git is down)
      if (last !== null && last.scan.source !== "files" && this.fingerprintOf(last.scan.commonDir) === last.fingerprint) {
        this.feed(slot, { kind: ScanEventKind.Unchanged, now: this.now() });
      } else {
        const scan = await this.scanFn(start, this.git === undefined ? {} : { git: this.git });
        // the fingerprint is read after the scan: a change that came in between shows at the next check
        const known: IKnownScan = { scan, fingerprint: this.fingerprintOf(scan.commonDir) };
        this.feed(slot, { kind: ScanEventKind.Succeeded, known, now: this.now() });
      }
    } catch (error) {
      this.feed(slot, { kind: ScanEventKind.Failed, error: messageOf(error), now: this.now() });
    }
    return this.answer(slot.state);
  }

  private answer(state: ScanState): IScanOutcome {
    const known = lastGood(state);
    if (state.phase === ScanPhase.Failed) {
      if (known === null) throw new Error(state.error);
      return { scan: known.scan, error: state.error };
    }
    if (known === null) throw new Error("no scan");
    return { scan: known.scan, error: null };
  }
}
