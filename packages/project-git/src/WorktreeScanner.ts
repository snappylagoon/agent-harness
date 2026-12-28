import { normalizePath } from "./Git";
import type { GitRunnerLike } from "./GitAsync";
import { scanWorktrees, worktreeFingerprint } from "./WorktreeScan";
import type { IScanOptions, IWorktreeScan } from "./WorktreeScan";
import { IDLE_SCAN, lastGood, reduceScan, ScanEventKind, ScanPhase } from "./WorktreeScanState";
import type { IKnownScan, ScanEvent, ScanState } from "./WorktreeScanState";

export const SCAN_TTL_MS = 2_000;

export interface IScanOutcome {
  readonly scan: IWorktreeScan;
  readonly error: string | null;
}

export interface IWorktreeScannerOptions {
  readonly git?: GitRunnerLike;
  readonly ttlMs?: number;
  readonly now?: () => number;
  readonly scan?: (start: string, options: IScanOptions) => Promise<IWorktreeScan>;
  readonly fingerprint?: (commonDir: string) => string;
}

interface Slot {
  state: ScanState;
  running: Promise<IScanOutcome> | null;
}

const messageOf = (error: unknown): string => ((error instanceof Error ? error.message : String(error)).split(/\r?\n/)[0] ?? "").trim().slice(0, 200);

export class WorktreeScanner {
  private readonly git: GitRunnerLike | undefined;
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

  stateOf(start: string): ScanState {
    return this.slots.get(normalizePath(start))?.state ?? IDLE_SCAN;
  }

  invalidate(start: string): void {
    const slot = this.slots.get(normalizePath(start));
    if (slot !== undefined) slot.state = reduceScan(slot.state, { kind: ScanEventKind.Invalidated });
  }

  invalidateRepo(commonDir: string): void {
    const key = normalizePath(commonDir);
    for (const slot of this.slots.values()) {
      const known = lastGood(slot.state);
      if (known !== null && normalizePath(known.scan.commonDir) === key) slot.state = reduceScan(slot.state, { kind: ScanEventKind.Invalidated });
    }
  }

  forget(start: string): void {
    this.slots.delete(normalizePath(start));
  }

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
      if (last !== null && last.scan.source !== "files" && this.fingerprintOf(last.scan.commonDir) === last.fingerprint) {
        this.feed(slot, { kind: ScanEventKind.Unchanged, now: this.now() });
      } else {
        const scan = await this.scanFn(start, this.git === undefined ? {} : { git: this.git });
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
