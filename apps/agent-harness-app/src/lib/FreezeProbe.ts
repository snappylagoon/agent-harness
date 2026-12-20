
export const FreezeMark = { Send: "send", TurnEnd: "turn_end" } as const;
export type FreezeMark = (typeof FreezeMark)[keyof typeof FreezeMark];

export const FreezeRule = { InertOn: "inert_on", LongTask: "long_task", TurnEndRequests: "turn_end_requests" } as const;
export type FreezeRule = (typeof FreezeRule)[keyof typeof FreezeRule];

export const MAX_LONG_TASK_MS = 200;
export const MAX_TURN_END_REQUESTS = 10;

export type InertChange = { readonly atMs: number; readonly on: boolean };
export type InertInterval = { readonly startMs: number; readonly endMs: number };

export type FreezeReport = {
  readonly durationMs: number;
  readonly longTasks: number;
  readonly maxLongTaskMs: number;
  readonly inertIntervals: readonly InertInterval[];
  readonly inertTotalMs: number;
  readonly requests: number;
  readonly requestsByMark: Readonly<Record<string, number>>;
  readonly marks: Readonly<Record<string, number>>;
};

const round = (value: number): number => Math.round(value * 100) / 100;

export function inertIntervals(changes: readonly InertChange[], endMs: number): InertInterval[] {
  const out: InertInterval[] = [];
  let openAt: number | undefined;
  for (const change of changes) {
    if (change.on) openAt ??= change.atMs;
    else if (openAt !== undefined) {
      out.push({ startMs: round(openAt), endMs: round(change.atMs) });
      openAt = undefined;
    }
  }
  if (openAt !== undefined) out.push({ startMs: round(openAt), endMs: round(endMs) });
  return out;
}

export function freezeVerdict(report: FreezeReport): FreezeRule[] {
  const broken: FreezeRule[] = [];
  const sentAt = report.marks[FreezeMark.Send];
  if (report.inertIntervals.some((interval) => sentAt === undefined || interval.endMs > sentAt)) broken.push(FreezeRule.InertOn);
  if (report.maxLongTaskMs > MAX_LONG_TASK_MS) broken.push(FreezeRule.LongTask);
  if ((report.requestsByMark[FreezeMark.TurnEnd] ?? 0) > MAX_TURN_END_REQUESTS) broken.push(FreezeRule.TurnEndRequests);
  return broken;
}

export type FreezeEnv = {
  readonly now: () => number;
  readonly observeLongTasks: (onTask: (durationMs: number) => void) => () => void;
  readonly observeInert: (onChange: (on: boolean) => void) => () => void;
  readonly observeRequests: (onRequest: () => void) => () => void;
};

function browserEnv(target: Window & typeof globalThis): FreezeEnv {
  return {
    now: () => performance.now(),
    observeLongTasks: (onTask) => {
      let observer: PerformanceObserver | undefined;
      try {
        observer = new PerformanceObserver((list) => {
          for (const entry of list.getEntries()) onTask(entry.duration);
        });
        observer.observe({ entryTypes: ["longtask"] });
      } catch {
      }
      return () => observer?.disconnect();
    },
    observeInert: (onChange) => {
      const observer = new MutationObserver((records) => {
        for (const record of records) {
          if (record.attributeName === "inert") onChange((record.target as Element).hasAttribute("inert"));
        }
      });
      observer.observe(target.document.body, { subtree: true, attributes: true, attributeFilter: ["inert"] });
      return () => observer.disconnect();
    },
    observeRequests: (onRequest) => {
      const original = target.fetch;
      target.fetch = ((...args: Parameters<typeof fetch>) => {
        onRequest();
        return original.apply(target, args);
      }) as typeof fetch;
      return () => {
        target.fetch = original;
      };
    },
  };
}

export type FreezeProbe = {
  readonly start: () => void;
  readonly stop: () => FreezeReport;
  readonly report: () => FreezeReport;
  readonly mark: (name: string) => void;
  readonly started: () => boolean;
};

export function createFreezeProbe(env: FreezeEnv): FreezeProbe {
  let on = false;
  let startedAt = 0;
  let endedAt = 0;
  let longTasks: number[] = [];
  let changes: InertChange[] = [];
  let requests = 0;
  let requestsByMark: Record<string, number> = {};
  let marks: Record<string, number> = {};
  let currentMark: string | undefined;
  let stops: Array<() => void> = [];

  const report = (): FreezeReport => {
    const end = on ? env.now() - startedAt : endedAt;
    const intervals = inertIntervals(changes, end);
    return {
      durationMs: round(end),
      longTasks: longTasks.length,
      maxLongTaskMs: round(longTasks.length === 0 ? 0 : Math.max(...longTasks)),
      inertIntervals: intervals,
      inertTotalMs: round(intervals.reduce((sum, interval) => sum + (interval.endMs - interval.startMs), 0)),
      requests,
      requestsByMark: { ...requestsByMark },
      marks: { ...marks },
    };
  };

  return {
    start() {
      if (on) return;
      on = true;
      startedAt = env.now();
      endedAt = 0;
      longTasks = [];
      changes = [];
      requests = 0;
      requestsByMark = {};
      marks = {};
      currentMark = undefined;
      stops = [
        env.observeLongTasks((ms) => void longTasks.push(ms)),
        env.observeInert((isOn) => void changes.push({ atMs: env.now() - startedAt, on: isOn })),
        env.observeRequests(() => {
          requests += 1;
          if (currentMark !== undefined) requestsByMark[currentMark] = (requestsByMark[currentMark] ?? 0) + 1;
        }),
      ];
    },
    stop() {
      if (on) {
        endedAt = env.now() - startedAt;
        for (const stopOne of stops) stopOne();
        stops = [];
        const final = report();
        on = false;
        return final;
      }
      return report();
    },
    report,
    mark(name) {
      if (!on) return;
      marks[name] = round(env.now() - startedAt);
      currentMark = name;
      requestsByMark[name] ??= 0;
    },
    started: () => on,
  };
}

export type FreezeProbeApi = {
  readonly start: () => void;
  readonly stop: () => FreezeReport;
  readonly report: () => FreezeReport;
  readonly mark: (name: string) => void;
  readonly verdict: () => FreezeRule[];
};

export function installFreezeProbe(target: Window & typeof globalThis, probe: FreezeProbe = createFreezeProbe(browserEnv(target))): void {
  const api: FreezeProbeApi = {
    start: () => probe.start(),
    stop: () => probe.stop(),
    report: () => probe.report(),
    mark: (name) => probe.mark(name),
    verdict: () => freezeVerdict(probe.report()),
  };
  (target as unknown as { __freezeProbe?: FreezeProbeApi }).__freezeProbe = api;
}
