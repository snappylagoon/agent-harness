import { AiCallErrorKind } from "@agent-harness/core/Authoring";
import type { AiCallError } from "@agent-harness/core/Authoring";
import { AiSlots, hasFixedModelStreams, maxModelStreams, modelStreamSlots } from "./Slots";
import type { AiSlot } from "./Slots";

const SAMPLE_MS = 100;
const LAG_TARGET_MS = 50;
const INITIAL = 4;
const RECOVERY_MS = 1000;
const windows = new Map<string, ProviderWindow>();

export type StreamWindow = { readonly limit: number; readonly late?: boolean; readonly resumeAt: number; readonly growAt: number };
export type StreamSignal =
  | { kind: "sample"; now: number; lateMs: number }
  | { kind: "throttle"; now: number; retryMs: number };

export function adjustWindow(state: StreamWindow, event: StreamSignal, ceiling: number): StreamWindow {
  if (event.kind === "throttle") {
    const resumeAt = Math.max(state.resumeAt, event.now + Math.max(SAMPLE_MS, event.retryMs));
    return {
      limit: event.now < state.resumeAt ? state.limit : Math.max(1, Math.floor(state.limit / 2)),
      resumeAt, growAt: resumeAt + RECOVERY_MS,
    };
  }
  if (event.now < state.growAt) return state;
  if (event.lateMs > LAG_TARGET_MS) {
    if (!state.late) return { ...state, late: true };
    return { ...state, late: false, limit: Math.max(1, Math.floor(state.limit / 2)), growAt: event.now + RECOVERY_MS };
  }
  return { ...state, late: false, limit: Math.min(ceiling, state.limit + 1) };
}

class ProviderWindow {
  private state: StreamWindow = { limit: INITIAL, resumeAt: 0, growAt: 0 };
  private timer: ReturnType<typeof setTimeout> | undefined;
  private readonly slots = new AiSlots("provider_streams", () => this.schedule(), "max_model_streams",
    () => this.state.resumeAt > performance.now() ? 0 : this.state.limit);

  constructor(private readonly key: string) {}

  throttle(error: AiCallError, delaySeconds = 1): void {
    if (error.kind !== AiCallErrorKind.Throttle && error.status !== 429) return;
    this.state = adjustWindow(this.state, {kind: "throttle", now: performance.now(), retryMs: delaySeconds * 1000}, maxModelStreams());
    this.schedule();
  }

  private schedule(): void {
    if (this.timer !== undefined) {
      if (!this.slots.waiting) (this.timer as { unref?: () => void }).unref?.();
      return;
    }
    const now = performance.now();
    const idle = this.slots.waiting === 0;
    if (idle && this.slots.running > 0) return;
    if (idle && this.state.growAt <= now) {
      if (windows.get(this.key) === this) windows.delete(this.key);
      return;
    }
    const due = Math.max(now + SAMPLE_MS, idle ? this.state.growAt : this.state.resumeAt);
    this.timer = setTimeout(() => {
      this.timer = undefined;
      const at = performance.now();
      if (this.slots.waiting > 0) {
        this.state = adjustWindow(this.state, {kind: "sample", now: at, lateMs: at - due}, maxModelStreams());
        this.slots.pump();
      }
      this.schedule();
    }, Math.min(2147483647, due - now));
    if (idle) (this.timer as { unref?: () => void }).unref?.();
  }

  async acquire(signal: AbortSignal): Promise<AiSlot | null> {
    const since = performance.now();
    const admission = this.slots.acquire(this.state.limit, signal);
    if (this.timer && this.slots.waiting === 1) {
      clearTimeout(this.timer);
      this.timer = undefined;
    }
    this.schedule();
    const local = await admission;
    if (!local) { this.schedule(); return null; }
    const global = await modelStreamSlots.acquire(maxModelStreams(), signal);
    if (!global || signal.aborted) {
      global?.release();
      local.release();
      return null;
    }
    // A provider can report a throttle while this caller waits for the shared ceiling.
    if (this.state.resumeAt > performance.now()) {
      global.release();
      local.release();
      const retry = await this.acquire(signal);
      return retry && { waitedMs: performance.now() - since, release: retry.release };
    }
    return {
      waitedMs: performance.now() - since,
      release() { global.release(); local.release(); },
    };
  }
}

export function modelAdmission(address: string) {
  if (hasFixedModelStreams()) return null;
  const separator = address.indexOf(":");
  const key = separator > 0 ? address.slice(0, separator) : "";
  let window = windows.get(key);
  if (!window) {
    window = new ProviderWindow(key);
    windows.set(key, window);
  }
  return window;
}
