// A frame-time probe for drag-resizing (docs/APP.md, "Resize probe"). Hot paths call `probeCount(ProbeCounter.X)`: a no-op until the probe is armed.
// While armed, a requestAnimationFrame loop records the frame deltas and a PerformanceObserver records long tasks. `disarm()` returns the report.
// `window.__resizeProbe.run(...)` drags a real resize handle with pointer events along a back-and-forth path and returns the report.
// Diagnostic only: it changes no resize behaviour and holds no content.

/** The hot paths that are counted. One home for the names (a report key is one of these). */
export const ProbeCounter = {
  DockLayout: "dock_layout",
  LayoutChanged: "layout_changed",
  NativeMeasure: "native_measure",
  NativeGeometryIpc: "native_geometry_ipc",
  SidebarRender: "sidebar_render",
  RightSidebarRender: "right_sidebar_render",
  PtyResize: "pty_resize",
  DragWidthWrite: "drag_width_write",
} as const;
export type ProbeCounter = (typeof ProbeCounter)[keyof typeof ProbeCounter];

export const ResizeTarget = { Left: "left", Right: "right", Dock: "dock" } as const;
export type ResizeTarget = (typeof ResizeTarget)[keyof typeof ResizeTarget];

/** The attribute that names a resize handle (`left` and `right` are the sidebar edges). */
export const RESIZE_HANDLE_ATTRIBUTE = "data-resize-handle";
/** The selector of each handle. The dock handle is the first vertical divider the dock library draws between two groups. */
export const HANDLE_SELECTOR: Readonly<Record<ResizeTarget, readonly string[]>> = {
  left: [`[${RESIZE_HANDLE_ATTRIBUTE}="left"]`],
  right: [`[${RESIZE_HANDLE_ATTRIBUTE}="right"]`],
  dock: [".dv-split-view-container.dv-horizontal > .dv-sash-container > .dv-sash", ".dv-sash"],
};

export const LONG_FRAME_MS = 20;

/** The frame budget of a sidebar or dock drag. Asserted only in a real window on a real report (`budgetVerdict`), never in the test DOM, which cannot measure speed. */
export const FRAME_BUDGET = { p95Ms: LONG_FRAME_MS, droppedFrameRatio: 0.05, maxWidthWritesPerFrame: 2, maxLayoutCallsPerFrame: 1 } as const;

/** The rules of the budget a report can break. */
export const BudgetRule = { P95: "p95", Dropped: "dropped", WidthWrites: "width_writes", LayoutCalls: "layout_calls" } as const;
export type BudgetRule = (typeof BudgetRule)[keyof typeof BudgetRule];

export type ProbeReport = {
  readonly durationMs: number;
  readonly frames: number;
  readonly p50: number;
  readonly p95: number;
  readonly p99: number;
  readonly maxFrameMs: number;
  readonly droppedFramesOver20ms: number;
  readonly droppedFrameRatio: number;
  readonly widthWritesPerFrame: number;
  readonly layoutCallsPerFrame: number;
  readonly longTasks: number;
  readonly counters: Readonly<Record<string, number>>;
};

/** Nearest-rank percentile of `values` (any order); 0 for no values. */
export function percentile(values: readonly number[], p: number): number {
  if (values.length === 0) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  const rank = Math.min(sorted.length, Math.max(1, Math.ceil((p / 100) * sorted.length)));
  return sorted[rank - 1] ?? 0;
}

const round = (value: number): number => Math.round(value * 100) / 100;

export function buildReport(input: { readonly durationMs: number; readonly deltas: readonly number[]; readonly longTasks: number; readonly counters: Readonly<Record<string, number>> }): ProbeReport {
  const { deltas } = input;
  const frames = deltas.length;
  const perFrame = (name: ProbeCounter): number => (frames === 0 ? 0 : round((input.counters[name] ?? 0) / frames));
  const dropped = deltas.filter((delta) => delta > LONG_FRAME_MS).length;
  return {
    durationMs: round(input.durationMs),
    frames: deltas.length,
    p50: round(percentile(deltas, 50)),
    p95: round(percentile(deltas, 95)),
    p99: round(percentile(deltas, 99)),
    maxFrameMs: round(deltas.length === 0 ? 0 : Math.max(...deltas)),
    droppedFramesOver20ms: dropped,
    droppedFrameRatio: frames === 0 ? 0 : round(dropped / frames),
    widthWritesPerFrame: perFrame(ProbeCounter.DragWidthWrite),
    layoutCallsPerFrame: perFrame(ProbeCounter.DockLayout),
    longTasks: input.longTasks,
    counters: { ...input.counters },
  };
}

/** The budget rules a real-window report breaks (empty: within budget). Pure; the person calls it on a report from `window.__resizeProbe.run`. */
export function budgetVerdict(report: ProbeReport): BudgetRule[] {
  const broken: BudgetRule[] = [];
  if (report.p95 > FRAME_BUDGET.p95Ms) broken.push(BudgetRule.P95);
  if (report.droppedFrameRatio > FRAME_BUDGET.droppedFrameRatio) broken.push(BudgetRule.Dropped);
  if (report.widthWritesPerFrame > FRAME_BUDGET.maxWidthWritesPerFrame) broken.push(BudgetRule.WidthWrites);
  if (report.layoutCallsPerFrame > FRAME_BUDGET.maxLayoutCallsPerFrame) broken.push(BudgetRule.LayoutCalls);
  return broken;
}

export type ProbeEnv = {
  readonly now: () => number;
  readonly requestFrame: (run: (time: number) => void) => number;
  readonly cancelFrame: (id: number) => void;
  /** Starts counting long tasks; returns the stop function and a reader. */
  readonly observeLongTasks: () => { readonly stop: () => void; readonly count: () => number };
};

function browserEnv(): ProbeEnv {
  return {
    now: () => performance.now(),
    requestFrame: (run) => requestAnimationFrame(run),
    cancelFrame: (id) => cancelAnimationFrame(id),
    observeLongTasks: () => {
      let count = 0;
      let observer: PerformanceObserver | undefined;
      try {
        observer = new PerformanceObserver((list) => {
          count += list.getEntries().length;
        });
        observer.observe({ entryTypes: ["longtask"] });
      } catch {
        // a webview without the longtask entry type: the frames are still measured
      }
      return { stop: () => observer?.disconnect(), count: () => count };
    },
  };
}

export type ResizeProbe = {
  readonly arm: () => void;
  readonly disarm: () => ProbeReport;
  readonly count: (name: string) => void;
  readonly armed: () => boolean;
};

export function createResizeProbe(env: ProbeEnv = browserEnv()): ResizeProbe {
  let on = false;
  let counters: Record<string, number> = {};
  let deltas: number[] = [];
  let startedAt = 0;
  let last: number | undefined;
  let frameId = 0;
  let longTasks: ReturnType<ProbeEnv["observeLongTasks"]> | undefined;

  const tick = (time: number): void => {
    if (!on) return;
    if (last !== undefined) deltas.push(time - last);
    last = time;
    frameId = env.requestFrame(tick);
  };

  return {
    arm() {
      if (on) return;
      on = true;
      counters = {};
      deltas = [];
      last = undefined;
      startedAt = env.now();
      longTasks = env.observeLongTasks();
      frameId = env.requestFrame(tick);
    },
    disarm() {
      const durationMs = on ? env.now() - startedAt : 0;
      if (on) env.cancelFrame(frameId);
      on = false;
      longTasks?.stop();
      const report = buildReport({ durationMs, deltas, longTasks: longTasks?.count() ?? 0, counters });
      longTasks = undefined;
      return report;
    },
    count(name) {
      if (!on) return;
      counters[name] = (counters[name] ?? 0) + 1;
    },
    armed: () => on,
  };
}

/** The one probe of the window. */
export const resizeProbe = createResizeProbe();

/** Bump a counter of a hot path. A no-op (one flag read) unless the probe is armed. */
export const probeCount = (name: ProbeCounter): void => resizeProbe.count(name);

export type RunOptions = {
  readonly target: ResizeTarget;
  readonly distancePx?: number;
  readonly steps?: number;
  readonly stepDelayMs?: number;
};

export const RUN_DEFAULTS = { distancePx: 200, steps: 60, stepDelayMs: 16 } as const;

/** The x offsets of a back-and-forth drag: out to `distance` and back to 0 in `steps` moves (a triangle). The last offset is 0. */
export function dragPath(distance: number, steps: number): number[] {
  const count = Math.max(2, Math.floor(steps));
  const half = Math.floor(count / 2);
  const offsets: number[] = [];
  for (let i = 1; i <= count; i += 1) {
    offsets.push(Math.round(i <= half ? (distance * i) / half : (distance * (count - i)) / (count - half)));
  }
  return offsets;
}

export function findHandle(root: ParentNode, target: ResizeTarget): HTMLElement | null {
  for (const selector of HANDLE_SELECTOR[target]) {
    const found = root.querySelector<HTMLElement>(selector);
    if (found !== null) return found;
  }
  return null;
}

function pointer(type: string, x: number, y: number, buttons: number): Event {
  const init = { bubbles: true, cancelable: true, composed: true, clientX: x, clientY: y, button: 0, buttons, pointerId: 1, pointerType: "mouse", isPrimary: true };
  return typeof PointerEvent === "function" ? new PointerEvent(type, init) : new MouseEvent(type, init);
}

const sleep = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

/** Drag the handle of `target` out and back with real pointer events (down, moves, up), armed, and return the report. The right handle grows to the left, so its path is mirrored. */
export async function runDrag(probe: ResizeProbe, options: RunOptions, root: Document = document): Promise<ProbeReport> {
  const handle = findHandle(root, options.target);
  if (handle === null) throw new Error(`resize probe: no handle for "${options.target}"`);
  const distance = (options.distancePx ?? RUN_DEFAULTS.distancePx) * (options.target === ResizeTarget.Right ? -1 : 1);
  const delay = options.stepDelayMs ?? RUN_DEFAULTS.stepDelayMs;
  const box = handle.getBoundingClientRect();
  const x0 = box.left + box.width / 2;
  const y = box.top + box.height / 2;
  probe.arm();
  try {
    handle.dispatchEvent(pointer("pointerdown", x0, y, 1));
    for (const offset of dragPath(distance, options.steps ?? RUN_DEFAULTS.steps)) {
      handle.dispatchEvent(pointer("pointermove", x0 + offset, y, 1));
      await sleep(delay);
    }
    handle.dispatchEvent(pointer("pointerup", x0, y, 0));
    await sleep(delay * 2);
  } catch (error) {
    probe.disarm();
    throw error;
  }
  return probe.disarm();
}

/** One short line of a report (at most 200 characters, the client log limit): the numbers, no content. */
export function reportMessage(report: ProbeReport): string {
  const counters = Object.entries(report.counters).map(([name, value]) => `${name}=${value}`).join(" ");
  return `frames=${report.frames} p50=${report.p50} p95=${report.p95} p99=${report.p99} max=${report.maxFrameMs} dropped=${report.droppedFramesOver20ms} w/f=${report.widthWritesPerFrame} l/f=${report.layoutCallsPerFrame} longtasks=${report.longTasks} ${counters}`.slice(0, 200);
}

export const RESIZE_PROBE_LOG_PREFIX = "RESIZE_PROBE";

export type ResizeProbeApi = {
  readonly arm: () => void;
  readonly disarm: () => ProbeReport;
  readonly run: (options: RunOptions) => Promise<ProbeReport>;
};

/** Put the probe on `target.__resizeProbe`. `onReport` gets each report of `run` (the host log); the report is also logged as one JSON line. */
export function installResizeProbe(target: Window & typeof globalThis, onReport?: (options: RunOptions, report: ProbeReport) => void, probe: ResizeProbe = resizeProbe): void {
  const api: ResizeProbeApi = {
    arm: () => probe.arm(),
    disarm: () => probe.disarm(),
    run: async (options) => {
      const report = await runDrag(probe, options, target.document);
      console.info(`${RESIZE_PROBE_LOG_PREFIX} ${JSON.stringify({ target: options.target, ...report })}`);
      try {
        onReport?.(options, report);
      } catch {
        // reporting must never break the probe
      }
      return report;
    },
  };
  (target as unknown as { __resizeProbe?: ResizeProbeApi }).__resizeProbe = api;
}
