/** Runs a flush once per animation frame; falls back to a timer when rAF is missing or the page is hidden. */
export const FRAME_MS = 16;

export type FrameEnv = {
  readonly raf?: (run: () => void) => number;
  readonly caf?: (id: number) => void;
  readonly hidden: () => boolean;
  readonly setTimer: (run: () => void, ms: number) => number;
  readonly clearTimer: (id: number) => void;
};

export type FrameHandle = { readonly kind: "raf" | "timer"; readonly id: number };

export type FrameScheduler = {
  schedule(run: () => void): FrameHandle;
  cancel(handle: FrameHandle): void;
};

export function frameScheduler(env: FrameEnv): FrameScheduler {
  return {
    schedule: (run) => {
      if (env.raf !== undefined && env.caf !== undefined && !env.hidden()) return { kind: "raf", id: env.raf(run) };
      return { kind: "timer", id: env.setTimer(run, FRAME_MS) };
    },
    cancel: (handle) => {
      if (handle.kind === "raf") env.caf?.(handle.id);
      else env.clearTimer(handle.id);
    },
  };
}

/** The scheduler on the real globals, read at each call so a test that installs rAF later is honoured. */
export const browserFrames: FrameScheduler = {
  schedule: (run) => frameScheduler(browserEnv()).schedule(run),
  cancel: (handle) => frameScheduler(browserEnv()).cancel(handle),
};

function browserEnv(): FrameEnv {
  const g = globalThis as { requestAnimationFrame?: (run: () => void) => number; cancelAnimationFrame?: (id: number) => void; document?: { visibilityState?: string } };
  return {
    raf: g.requestAnimationFrame?.bind(globalThis),
    caf: g.cancelAnimationFrame?.bind(globalThis),
    hidden: () => g.document?.visibilityState === "hidden",
    setTimer: (run, ms) => setTimeout(run, ms) as unknown as number,
    clearTimer: (id) => clearTimeout(id),
  };
}
