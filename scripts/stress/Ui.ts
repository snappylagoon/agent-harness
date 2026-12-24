// Browser UI probes of the stress runner (docs/STRESS.md, "Browser UI probes"). Optional: without Edge or playwright-core every entry point returns `{ skipped: true, reason }` and never throws.
// Manual use: bun scripts/stress/Ui.ts --host-url U --token T --pages K --duration S
import { existsSync, mkdirSync, mkdtempSync } from "node:fs";
import os from "node:os";
import { join } from "node:path";

import type { Browser, Page } from "playwright-core";

import { freePort } from "../../tests/e2e/support/Ports";
import { lowerPriority } from "./Spawn";

const ROOT = join(import.meta.dir, "..", "..");
const APP_DIR = "apps/agent-harness-app";
export const STALE_UI_SERVER = "STALE: ui server";
export const EDGE_PATHS = ["C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe", "C:/Program Files/Microsoft/Edge/Application/msedge.exe"] as const;
const LAUNCH_TIMEOUT_MS = 15_000;
const SERVER_TIMEOUT_MS = 60_000;
const DETECT_EVERY_MS = 500;
const FRAME_RING_SIZE = 5000;
const ACTION_EVERY_MS = 3000;
const WATCH_EVERY_MS = 2000;
const PROGRESS_EVERY_MS = 10_000;

/** The long task limit of the app (`MAX_LONG_TASK_MS` in `apps/agent-harness-app/src/lib/FreezeProbe.ts`); the app code is not imported here. */
export const LONG_TASK_MS = 200;

/** The failure screens the probe looks for (design S7, section 3.2). */
export const FailureScreen = { ErrorBoundary: "error_boundary", NavigationFailed: "navigation_failed", PluginPage: "plugin_page" } as const;
export type FailureScreen = (typeof FailureScreen)[keyof typeof FailureScreen];

export type FailureScreenRule = {
  readonly kind: FailureScreen;
  /** One of these texts must show. */
  readonly texts: readonly string[];
  /** The texts must be inside an element with role alert, with all of these buttons. */
  readonly alertButtons?: readonly string[];
};

/** One table of the screen texts: `lib/ErrorBoundary.tsx:42`, `layout/Shell.tsx:59` and `:69`. */
export const FAILURE_SCREENS: readonly FailureScreenRule[] = [
  { kind: FailureScreen.ErrorBoundary, texts: ["The app stopped working"] },
  { kind: FailureScreen.NavigationFailed, texts: ["The workspace could not be loaded.", "This session or project no longer exists."], alertButtons: ["Retry", "Open Chats"] },
  { kind: FailureScreen.PluginPage, texts: ["stopped working."] },
];

export type FailureHit = { readonly kind: FailureScreen; readonly atMs: number };

/** What the in-page probe records. */
export type RawProbe = {
  readonly elapsedMs: number;
  readonly longTasks: readonly number[];
  readonly frames: readonly number[];
  readonly domNodes: number;
  readonly jsHeapBytes: number | null;
  readonly hits: readonly FailureHit[];
  readonly freeze: readonly string[] | null;
};

export type FrameStats = { readonly p50: number; readonly p95: number; readonly p99: number; readonly max: number };

export type UiSummary = {
  readonly elapsedMs: number;
  readonly longTaskCount: number;
  readonly longTasksOver200: number;
  readonly longTaskMaxMs: number;
  readonly frame: FrameStats;
  readonly frameCount: number;
  readonly domNodes: number;
  readonly jsHeapBytes: number | null;
  readonly failureScreenHits: Readonly<Record<FailureScreen, number>>;
  readonly freezeVerdict: readonly string[] | null;
};

/** Nearest-rank percentile of a list (0 for an empty list). */
export function percentileOf(values: readonly number[], p: number): number {
  if (values.length === 0) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  return sorted[Math.min(sorted.length - 1, Math.max(0, Math.ceil((p / 100) * sorted.length) - 1))]!;
}

const round1 = (value: number): number => Math.round(value * 10) / 10;

export function summarizeProbe(raw: RawProbe): UiSummary {
  const hits = { [FailureScreen.ErrorBoundary]: 0, [FailureScreen.NavigationFailed]: 0, [FailureScreen.PluginPage]: 0 } as Record<FailureScreen, number>;
  for (const hit of raw.hits) hits[hit.kind] += 1;
  return {
    elapsedMs: raw.elapsedMs,
    longTaskCount: raw.longTasks.length,
    longTasksOver200: raw.longTasks.filter((ms) => ms > LONG_TASK_MS).length,
    longTaskMaxMs: round1(raw.longTasks.reduce((max, ms) => Math.max(max, ms), 0)),
    frame: { p50: round1(percentileOf(raw.frames, 50)), p95: round1(percentileOf(raw.frames, 95)), p99: round1(percentileOf(raw.frames, 99)), max: round1(raw.frames.reduce((max, ms) => Math.max(max, ms), 0)) },
    frameCount: raw.frames.length,
    domNodes: raw.domNodes,
    jsHeapBytes: raw.jsHeapBytes ?? null,
    failureScreenHits: hits,
    freezeVerdict: raw.freeze ?? null,
  };
}

export const Level = { Pass: "PASS", Warn: "WARN", Fail: "FAIL" } as const;
export type Level = (typeof Level)[keyof typeof Level];

export const UiBudget = { FailureScreens: "failure_screens", FrameP95: "frame_p95", FrameP99: "frame_p99", LongTasks: "long_tasks_per_minute", LongTaskMax: "long_task_max" } as const;
export type UiBudget = (typeof UiBudget)[keyof typeof UiBudget];

export const UI_LIMITS = { frameP95Ms: 50, frameP99Ms: 100, longTasksPerMinute: 5, longTaskMaxMs: 1000 } as const;

export type BudgetRow = { readonly id: UiBudget; readonly level: Level; readonly value: number; readonly limit: number };

/** The design budgets of one page. Failure screens and the longest task block (FAIL); the frame and long task rates warn. All limits are "below": a value at the limit fails the row. */
export function uiBudgetVerdict(summary: UiSummary, elapsedS: number): BudgetRow[] {
  const hits = Object.values(summary.failureScreenHits).reduce((a, b) => a + b, 0);
  const perMinute = elapsedS <= 0 ? summary.longTasksOver200 : round1((summary.longTasksOver200 * 60) / elapsedS);
  const row = (id: UiBudget, value: number, limit: number, bad: Level, ok: boolean): BudgetRow => ({ id, level: ok ? Level.Pass : bad, value, limit });
  return [
    { id: UiBudget.FailureScreens, level: hits === 0 ? Level.Pass : Level.Fail, value: hits, limit: 0 },
    row(UiBudget.FrameP95, summary.frame.p95, UI_LIMITS.frameP95Ms, Level.Warn, summary.frame.p95 < UI_LIMITS.frameP95Ms),
    row(UiBudget.FrameP99, summary.frame.p99, UI_LIMITS.frameP99Ms, Level.Warn, summary.frame.p99 < UI_LIMITS.frameP99Ms),
    row(UiBudget.LongTasks, perMinute, UI_LIMITS.longTasksPerMinute, Level.Warn, perMinute < UI_LIMITS.longTasksPerMinute),
    row(UiBudget.LongTaskMax, summary.longTaskMaxMs, UI_LIMITS.longTaskMaxMs, Level.Fail, summary.longTaskMaxMs < UI_LIMITS.longTaskMaxMs),
  ];
}

export const worstLevel = (rows: readonly BudgetRow[]): Level => (rows.some((r) => r.level === Level.Fail) ? Level.Fail : rows.some((r) => r.level === Level.Warn) ? Level.Warn : Level.Pass);

export type ProbeConfig = { readonly screens: readonly FailureScreenRule[]; readonly frameRing: number; readonly detectEveryMs: number };

/** Runs inside the page (`page.addInitScript`). It must not use imports or outer variables: it is serialized. */
export function probeScript(config: ProbeConfig): void {
  const w = window as unknown as Record<string, unknown>;
  if (w["__stressUi"] !== undefined) return;
  const begin = performance.now();
  const longTasks: number[] = [];
  const frames: number[] = [];
  const hits: { kind: string; atMs: number }[] = [];
  try {
    new PerformanceObserver((list) => {
      for (const entry of list.getEntries()) longTasks.push(entry.duration);
    }).observe({ type: "longtask", buffered: true });
  } catch {
    // The browser has no long task entries.
  }
  let last = performance.now();
  const tick = (now: number): void => {
    frames.push(now - last);
    if (frames.length > config.frameRing) frames.shift();
    last = now;
    requestAnimationFrame(tick);
  };
  requestAnimationFrame(tick);
  const visible = new Set<string>();
  const detect = (): void => {
    const body = document.body;
    if (body === null) return;
    const text = body.innerText ?? "";
    for (const screen of config.screens) {
      let found = false;
      if (screen.alertButtons === undefined) found = screen.texts.some((t) => text.includes(t));
      else {
        for (const alert of Array.from(document.querySelectorAll('[role="alert"]'))) {
          const own = (alert as HTMLElement).innerText ?? "";
          const names = Array.from(alert.querySelectorAll("button")).map((b) => (b.textContent ?? "").trim());
          if (screen.texts.some((t) => own.includes(t)) && screen.alertButtons.every((b) => names.includes(b))) found = true;
        }
      }
      if (found && !visible.has(screen.kind)) hits.push({ kind: screen.kind, atMs: performance.now() - begin });
      if (found) visible.add(screen.kind);
      else visible.delete(screen.kind);
    }
  };
  setInterval(detect, config.detectEveryMs);
  w["__stressUi"] = {
    snapshot: () => {
      detect();
      const memory = (performance as unknown as { memory?: { usedJSHeapSize: number } }).memory;
      const freeze = (w["__freezeProbe"] as { verdict?: () => string[] } | undefined)?.verdict;
      return {
        elapsedMs: performance.now() - begin,
        longTasks: longTasks.slice(),
        frames: frames.slice(),
        domNodes: document.getElementsByTagName("*").length,
        jsHeapBytes: memory === undefined ? null : memory.usedJSHeapSize,
        hits: hits.slice(),
        freeze: freeze === undefined ? null : freeze(),
      };
    },
  };
}

export const defaultProbeConfig: ProbeConfig = { screens: FAILURE_SCREENS, frameRing: FRAME_RING_SIZE, detectEveryMs: DETECT_EVERY_MS };

export type UiSkipped = { readonly skipped: true; readonly reason: string };

export function findEdge(exists: (path: string) => boolean = existsSync): string | null {
  return EDGE_PATHS.find((path) => exists(path)) ?? null;
}

type Playwright = typeof import("playwright-core");

export async function browserAvailable(deps: { readonly findEdge?: () => string | null; readonly importPlaywright?: () => Promise<Playwright> } = {}): Promise<UiSkipped | { readonly skipped: false; readonly edge: string; readonly playwright: Playwright }> {
  const edge = (deps.findEdge ?? findEdge)();
  if (edge === null) return { skipped: true, reason: "Edge was not found" };
  try {
    const playwright = await (deps.importPlaywright ?? (() => import("playwright-core")))();
    return { skipped: false, edge, playwright };
  } catch (error) {
    return { skipped: true, reason: `playwright-core cannot be imported: ${error instanceof Error ? error.message : String(error)}` };
  }
}

export type PageReport = { readonly index: number; readonly summary: UiSummary; readonly budget: readonly BudgetRow[]; readonly level: Level; readonly screenshot: string | null };
export type UiReport = { readonly skipped: false; readonly ok: boolean; readonly elapsedS: number; readonly pages: readonly PageReport[]; readonly screenshots: readonly string[]; readonly failureScreenHits: number };
export type UiResult = UiReport | UiSkipped;

export type StartUiOptions = {
  readonly hostUrl: string;
  readonly token: string;
  readonly uiUrl?: string;
  readonly pages: number;
  readonly signal?: AbortSignal;
  readonly shotDir: string;
  readonly log: (line: string) => void;
  /** Test seams. */
  readonly findEdge?: () => string | null;
  readonly importPlaywright?: () => Promise<Playwright>;
  readonly startServer?: (log: (line: string) => void) => Promise<UiServer>;
  readonly actions?: boolean;
};

export type UiHandle = { readonly skipped: false; sample(): Promise<PageReport[]>; stop(): Promise<UiReport> };

export type UiServer = { readonly url: string; stop(): Promise<void> };

/** The browser-mode URL of the app (`connection/Plan.ts`). */
export const appUrlOf = (uiUrl: string, hostUrl: string, token: string): string => `${uiUrl}/?api=${encodeURIComponent(hostUrl)}&token=${encodeURIComponent(token)}`;

function killTree(pid: number): void {
  try {
    if (process.platform === "win32") Bun.spawnSync(["taskkill", "/PID", String(pid), "/T", "/F"], { stdout: "ignore", stderr: "ignore" });
    else process.kill(pid, "SIGTERM");
  } catch {
    // Already gone.
  }
}

/** Starts the Vite dev server of the app on a free port at below-normal priority. Stops only its own pid tree. */
export async function startViteServer(log: (line: string) => void, timeoutMs: number = SERVER_TIMEOUT_MS): Promise<UiServer> {
  const port = await freePort();
  const child = Bun.spawn(["bun", "run", "--cwd", APP_DIR, "dev", "--", "--host", "127.0.0.1", "--port", String(port), "--strictPort"], { cwd: ROOT, stdout: "ignore", stderr: "ignore", stdin: "ignore" });
  lowerPriority(child.pid);
  const url = `http://127.0.0.1:${port}`;
  const stop = async (): Promise<void> => {
    killTree(child.pid);
    await Promise.race([child.exited, new Promise((resolve) => setTimeout(resolve, 5000))]);
  };
  log(`ui: vite server pid ${child.pid} on ${url}`);
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    const up = await fetch(url, { signal: AbortSignal.timeout(2000) }).then((r) => r.ok, () => false);
    if (up) return { url, stop };
    if (Date.now() >= deadline || child.exitCode !== null) {
      log(STALE_UI_SERVER);
      await stop();
      throw new Error(STALE_UI_SERVER);
    }
    await new Promise((resolve) => setTimeout(resolve, 500));
  }
}

const errorText = (error: unknown): string => (error instanceof Error ? error.message : String(error));

/** Starts the probes. Never throws: a missing browser or a failed start gives `{ skipped: true, reason }` and cleans up what it started. */
export async function startUi(options: StartUiOptions): Promise<UiHandle | UiSkipped> {
  const available = await browserAvailable({ ...(options.findEdge === undefined ? {} : { findEdge: options.findEdge }), ...(options.importPlaywright === undefined ? {} : { importPlaywright: options.importPlaywright }) });
  if (available.skipped) return available;
  const started = Date.now();
  let server: UiServer | undefined;
  let browser: Browser | undefined;
  const pages: Page[] = [];
  const shots = new Map<number, string>();
  const closeAll = async (): Promise<void> => {
    await Promise.all(pages.map((page) => page.close().catch(() => undefined)));
    await browser?.close().catch(() => undefined);
    await server?.stop().catch(() => undefined);
  };
  try {
    mkdirSync(options.shotDir, { recursive: true });
    let uiUrl = options.uiUrl;
    if (uiUrl === undefined) {
      server = await (options.startServer ?? startViteServer)(options.log);
      uiUrl = server.url;
    }
    browser = await available.playwright.chromium.launch({ executablePath: available.edge, channel: "msedge", timeout: LAUNCH_TIMEOUT_MS });
    for (let index = 0; index < options.pages; index += 1) {
      const page = await browser.newPage({ viewport: { width: 1280, height: 800 } });
      page.setDefaultTimeout(10_000);
      await page.addInitScript(probeScript, defaultProbeConfig);
      await page.goto(appUrlOf(uiUrl, options.hostUrl, options.token), { waitUntil: "commit" });
      pages.push(page);
    }
  } catch (error) {
    await closeAll();
    return { skipped: true, reason: `the browser probes did not start: ${errorText(error)}` };
  }
  options.log(`ui: ${pages.length} page(s) open`);

  const raw = async (page: Page): Promise<RawProbe | null> => page.evaluate(() => (window as unknown as { __stressUi?: { snapshot(): unknown } }).__stressUi?.snapshot() ?? null).then((v) => v as RawProbe | null, () => null);
  const shoot = async (page: Page, index: number): Promise<string | null> => {
    const known = shots.get(index);
    if (known !== undefined) return known;
    const path = join(options.shotDir, `ui-page${index + 1}-${Date.now()}.png`);
    try {
      await page.screenshot({ path });
      shots.set(index, path);
      return path;
    } catch {
      return null;
    }
  };
  const sample = async (): Promise<PageReport[]> => {
    const out: PageReport[] = [];
    for (const [index, page] of pages.entries()) {
      const data = await raw(page);
      if (data === null) continue;
      const summary = summarizeProbe(data);
      const budget = uiBudgetVerdict(summary, summary.elapsedMs / 1000);
      out.push({ index, summary, budget, level: worstLevel(budget), screenshot: shots.get(index) ?? null });
    }
    return out;
  };

  let running = true;
  const watch = setInterval(() => {
    void (async () => {
      for (const [index, page] of pages.entries()) {
        const data = await raw(page);
        if (data !== null && data.hits.length > 0 && !shots.has(index)) {
          options.log(`ui: failure screen on page ${index + 1}: ${data.hits.map((h) => h.kind).join(", ")}`);
          await shoot(page, index);
        }
      }
    })();
  }, WATCH_EVERY_MS);
  const driveActions = async (page: Page): Promise<void> => {
    while (running && options.signal?.aborted !== true) {
      await page.waitForTimeout(ACTION_EVERY_MS).catch(() => undefined);
      for (const name of [/^chats$/i, /^open chats$/i]) await page.getByRole("link", { name }).first().click({ timeout: 800 }).catch(() => undefined);
    }
  };
  const loops = options.actions === false ? [] : pages.map((page) => driveActions(page));

  let stopped: Promise<UiReport> | undefined;
  const stop = (): Promise<UiReport> =>
    (stopped ??= (async () => {
      running = false;
      clearInterval(watch);
      try {
        const reports = await sample();
        const finals: PageReport[] = [];
        for (const report of reports) {
          const page = pages[report.index]!;
          const shot = report.level === Level.Fail ? await shoot(page, report.index) : report.screenshot;
          finals.push({ ...report, screenshot: shot });
        }
        const hits = finals.reduce((sum, r) => sum + Object.values(r.summary.failureScreenHits).reduce((a, b) => a + b, 0), 0);
        return { skipped: false as const, ok: finals.every((r) => r.level !== Level.Fail), elapsedS: round1((Date.now() - started) / 1000), pages: finals, screenshots: [...shots.values()], failureScreenHits: hits };
      } finally {
        await Promise.all(loops).catch(() => undefined);
        await closeAll();
      }
    })());
  options.signal?.addEventListener("abort", () => void stop().catch(() => undefined), { once: true });
  return { skipped: false, sample, stop };
}

function argOf(argv: readonly string[], key: string): string | undefined {
  const at = argv.indexOf(`--${key}`);
  return at < 0 ? undefined : argv[at + 1];
}

async function main(): Promise<void> {
  const argv = process.argv.slice(2);
  const hostUrl = argOf(argv, "host-url");
  const token = argOf(argv, "token");
  if (hostUrl === undefined || token === undefined) {
    console.error("usage: bun scripts/stress/Ui.ts --host-url U --token T [--ui-url U] [--pages K] [--duration S]");
    process.exit(64);
  }
  const pages = Number(argOf(argv, "pages") ?? 1);
  const durationS = Number(argOf(argv, "duration") ?? 30);
  const uiUrl = argOf(argv, "ui-url");
  const abort = new AbortController();
  process.on("SIGINT", () => abort.abort());
  const handle = await startUi({ hostUrl, token, pages, shotDir: mkdtempSync(join(os.tmpdir(), "agent-harness-stress-ui-")), log: (line) => console.error(line), signal: abort.signal, ...(uiUrl === undefined ? {} : { uiUrl }) });
  if (handle.skipped) {
    console.log(JSON.stringify(handle));
    return;
  }
  const begin = Date.now();
  const progress = setInterval(() => console.error(`ui: t=${Math.round((Date.now() - begin) / 1000)} s`), PROGRESS_EVERY_MS);
  await Promise.race([new Promise((resolve) => setTimeout(resolve, durationS * 1000)), new Promise((resolve) => abort.signal.addEventListener("abort", resolve, { once: true }))]);
  clearInterval(progress);
  const report = await handle.stop();
  console.log(JSON.stringify(report, null, 2));
  process.exit(report.ok ? 0 : 1);
}

if (import.meta.main) await main();
