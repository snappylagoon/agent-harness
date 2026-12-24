import { expect, test } from "bun:test";
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { FAILURE_SCREENS, FailureScreen, Level, UiBudget, appUrlOf, defaultProbeConfig, findEdge, percentileOf, probeScript, startUi, summarizeProbe, uiBudgetVerdict } from "../../scripts/stress/Ui";
import type { RawProbe, UiSummary } from "../../scripts/stress/Ui";

const RAW: RawProbe = { elapsedMs: 60_000, longTasks: [], frames: [], domNodes: 10, jsHeapBytes: null, hits: [], freeze: null };
const summaryOf = (patch: Partial<RawProbe> = {}): UiSummary => summarizeProbe({ ...RAW, ...patch });
const read = (path: string): string => readFileSync(join(import.meta.dir, "..", "..", path), "utf8");
const quiet = (): void => undefined;

test("percentiles use the nearest rank", () => {
  const frames = Array.from({ length: 100 }, (_, i) => i + 1);
  const { frame } = summaryOf({ frames });
  expect(frame).toEqual({ p50: 50, p95: 95, p99: 99, max: 100 });
  expect(percentileOf([], 95)).toBe(0);
});

test("long tasks over 200 ms are counted apart from all long tasks", () => {
  const s = summaryOf({ longTasks: [50, 200, 201, 900] });
  expect([s.longTaskCount, s.longTasksOver200, s.longTaskMaxMs]).toEqual([4, 2, 900]);
});

test("a missing heap and a missing freeze probe stay null", () => {
  const s = summaryOf();
  expect([s.jsHeapBytes, s.freezeVerdict]).toEqual([null, null]);
  expect(summaryOf({ jsHeapBytes: 5, freeze: ["long_task"] })).toMatchObject({ jsHeapBytes: 5, freezeVerdict: ["long_task"] });
});

test("failure screen hits are counted by kind", () => {
  const hits = [{ kind: FailureScreen.ErrorBoundary, atMs: 1 }, { kind: FailureScreen.ErrorBoundary, atMs: 2 }, { kind: FailureScreen.PluginPage, atMs: 3 }];
  expect(summaryOf({ hits }).failureScreenHits).toEqual({ error_boundary: 2, navigation_failed: 0, plugin_page: 1 });
});

const levelOf = (summary: UiSummary, elapsedS: number, id: UiBudget): Level => uiBudgetVerdict(summary, elapsedS).find((row) => row.id === id)!.level;

test.each([
  ["frame p95 below the limit", { frames: [...Array(94).fill(10), ...Array(6).fill(49)] }, UiBudget.FrameP95, Level.Pass],
  ["frame p95 at the limit", { frames: [...Array(94).fill(10), ...Array(6).fill(50)] }, UiBudget.FrameP95, Level.Warn],
  ["frame p99 below the limit", { frames: [...Array(98).fill(10), 99, 99] }, UiBudget.FrameP99, Level.Pass],
  ["frame p99 at the limit", { frames: [...Array(98).fill(10), 100, 100] }, UiBudget.FrameP99, Level.Warn],
  ["longest task below 1000 ms", { longTasks: [999] }, UiBudget.LongTaskMax, Level.Pass],
  ["longest task at 1000 ms", { longTasks: [1000] }, UiBudget.LongTaskMax, Level.Fail],
  ["4 long tasks in a minute", { longTasks: [300, 300, 300, 300] }, UiBudget.LongTasks, Level.Pass],
  ["5 long tasks in a minute", { longTasks: [300, 300, 300, 300, 300] }, UiBudget.LongTasks, Level.Warn],
  ["no failure screen", {}, UiBudget.FailureScreens, Level.Pass],
  ["one failure screen", { hits: [{ kind: FailureScreen.NavigationFailed, atMs: 1 }] }, UiBudget.FailureScreens, Level.Fail],
])("budget: %s", (_name, patch, id, level) => {
  expect(levelOf(summaryOf(patch), 60, id)).toBe(level);
});

test("the long task rate is per minute of the run", () => {
  const s = summaryOf({ longTasks: [300, 300, 300, 300, 300] });
  expect(levelOf(s, 120, UiBudget.LongTasks)).toBe(Level.Pass);
});

test("the failure screen texts are the texts of the app", () => {
  const boundary = read("apps/agent-harness-app/src/lib/ErrorBoundary.tsx");
  const shell = read("apps/agent-harness-app/src/layout/Shell.tsx");
  const rule = (kind: FailureScreen) => FAILURE_SCREENS.find((r) => r.kind === kind)!;
  for (const text of rule(FailureScreen.ErrorBoundary).texts) expect(boundary).toContain(`>${text}<`);
  for (const text of rule(FailureScreen.NavigationFailed).texts) expect(shell).toContain(`"${text}"`);
  for (const button of rule(FailureScreen.NavigationFailed).alertButtons!) expect(shell).toContain(`>${button}</Button>`);
  expect(shell).toContain('role="alert"');
  for (const text of rule(FailureScreen.PluginPage).texts) expect(shell).toContain(text);
});

test("the browser-mode url carries the host and the token", () => {
  expect(appUrlOf("http://127.0.0.1:1", "http://127.0.0.1:2", "t k")).toBe("http://127.0.0.1:1/?api=http%3A%2F%2F127.0.0.1%3A2&token=t%20k");
});

test("findEdge returns the first known path that exists, or null", () => {
  expect(findEdge(() => false)).toBeNull();
  expect(findEdge((p) => p.includes("Program Files/"))).toContain("Program Files/Microsoft");
});

test("without Edge, startUi is skipped and starts nothing", async () => {
  let servers = 0;
  const result = await startUi({ hostUrl: "http://127.0.0.1:1", token: "t", pages: 2, shotDir: tmpdir(), log: quiet, findEdge: () => null, startServer: async () => (servers += 1, { url: "x", stop: async () => undefined }) });
  expect(result).toEqual({ skipped: true, reason: "Edge was not found" });
  expect(servers).toBe(0);
});

test("without playwright-core, startUi is skipped", async () => {
  const result = await startUi({ hostUrl: "h", token: "t", pages: 1, shotDir: tmpdir(), log: quiet, findEdge: () => "edge.exe", importPlaywright: () => Promise.reject(new Error("nope")) });
  expect(result).toMatchObject({ skipped: true });
  expect((result as { reason: string }).reason).toContain("nope");
});

test("a failed launch is skipped and the server it started is stopped", async () => {
  let stopped = 0;
  const playwright = { chromium: { launch: () => Promise.reject(new Error("no launch")) } } as never;
  const result = await startUi({ hostUrl: "h", token: "t", pages: 1, shotDir: tmpdir(), log: quiet, findEdge: () => "edge.exe", importPlaywright: async () => playwright, startServer: async () => ({ url: "http://127.0.0.1:9", stop: async () => void (stopped += 1) }) });
  expect(result).toMatchObject({ skipped: true });
  expect(stopped).toBe(1);
});

const edge = findEdge();
test.skipIf(edge === null)("a page that shows 'The app stopped working' counts one failure screen hit", async () => {
  const shots = mkdtempSync(join(tmpdir(), "stress-ui-test-"));
  const html = encodeURIComponent("<body><div id=x></div><script>setTimeout(()=>{document.getElementById('x').innerHTML='<h2>The app stopped working</h2>'},200)</script></body>");
  const dataUrl = `data:text/html,${html}`;
  const playwright = await import("playwright-core");
  const handle = await startUi({ hostUrl: "h", token: "t", pages: 1, shotDir: shots, log: quiet, actions: false, importPlaywright: async () => ({ ...playwright, chromium: { launch: (o: never) => playwright.chromium.launch(o) } }) as never, startServer: async () => ({ url: dataUrl, stop: async () => undefined }) });
  if (handle.skipped) throw new Error(handle.reason);
  try {
    await new Promise((resolve) => setTimeout(resolve, 1500));
  } finally {
    const report = await handle.stop();
    expect(report.failureScreenHits).toBe(1);
    expect(report.ok).toBe(false);
    expect(report.screenshots.length).toBe(1);
    expect(existsSync(report.screenshots[0]!)).toBe(true);
    rmSync(shots, { recursive: true, force: true });
  }
}, 60_000);

test("the probe config lists every failure screen once", () => {
  expect(defaultProbeConfig.screens.map((s) => s.kind).sort()).toEqual(Object.values(FailureScreen).sort());
  expect(typeof probeScript).toBe("function");
});
