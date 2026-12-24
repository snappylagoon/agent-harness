import { expect, test } from "bun:test";

import type { Running } from "../../scripts/StopStaleDesktop";
import {
  APP_PROFILE,
  INITIAL_PROBE_STATE,
  ProcessClass,
  RSS_SLOPE_BUDGET_MB_PER_HOUR,
  Verdict,
  WEBVIEW_RSS_BUDGET_MB,
  assertStressCheckout,
  budgetLines,
  classifyProcess,
  niceTargets,
  parseAppFlags,
  parseProbeLine,
  planCommands,
  planStop,
  planText,
  probeVerdict,
  recordProbe,
  sumByClass,
  summarizeClass,
} from "../../scripts/stress/App";
import type { ClassSummary } from "../../scripts/stress/App";

const row = (id: number, name: string, parentId?: number, command: string | null = null): Running => ({ id, name, path: null, command, ...(parentId === undefined ? {} : { parentId }) });
const DATA = "C:\\Users\\x\\AppData\\Roaming\\com.agentharness.desktop-stress";
const ORIGINAL = "C:\\Users\\x\\AppData\\Roaming\\com.agentharness.desktop";
const WORKTREE = "C:\\w\\stress";
const MAIN = "C:\\w\\main";

test("flags have the documented defaults", () => {
  expect(parseAppFlags([])).toEqual({ name: "stress", durationS: 60, nice: true, dryRun: false, keep: false, stop: false, probeEveryS: 30, sampleEveryS: 5, readyTimeoutMin: 30, uia: true, modelProfile: APP_PROFILE });
});

test.each([
  [["--no-nice"], "nice", false],
  [["--no-uia"], "uia", false],
  [["--keep"], "keep", true],
  [["--stop"], "stop", true],
  [["--dry-run"], "dryRun", true],
  [["--duration", "120"], "durationS", 120],
  [["--probe-every=10"], "probeEveryS", 10],
  [["--name", "soak1"], "name", "soak1"],
])("flag %j sets %s", (argv, key, value) => {
  expect(parseAppFlags(argv)[key as keyof ReturnType<typeof parseAppFlags>]).toBe(value);
});

test.each([[["--bogus"]], [["--duration", "0"]], [["--duration", "x"]], [["--sample-every"]], [["--name", "Bad_Name"]], [["--tier=smoke"]]])("bad arguments %j throw", (argv) => {
  expect(() => parseAppFlags(argv)).toThrow();
});

const facts = (over: Partial<Parameters<typeof assertStressCheckout>[0]> = {}): Parameters<typeof assertStressCheckout>[0] => ({ root: WORKTREE, mainRoot: MAIN, dataDir: DATA, originalDataDir: ORIGINAL, running: [], records: [], ...over });

test("a dedicated worktree without a foreign app is accepted", () => {
  expect(() => assertStressCheckout(facts())).not.toThrow();
});

test("the main checkout is refused", () => {
  expect(() => assertStressCheckout(facts({ root: MAIN }))).toThrow(/main checkout/);
});

test("the default data folder is refused", () => {
  expect(() => assertStressCheckout(facts({ dataDir: ORIGINAL }))).toThrow(/default one/);
});

test("a non-parallel app of this checkout is refused", () => {
  const app = row(10, "agent-harness-app.exe", 1, `${WORKTREE}\\apps\\agent-harness-app\\src-tauri\\target\\debug\\agent-harness-app.exe`);
  expect(() => assertStressCheckout(facts({ running: [app] }))).toThrow(/non-parallel app/);
});

const record = { pid: 100, dataDir: DATA };
const tree = [
  row(100, "bun.exe", 1, "bun scripts/Tauri.ts"),
  row(101, "agent-harness-app.exe", 100),
  row(102, "msedgewebview2.exe", 101),
  row(103, "agent-harness-api-x86_64.exe", 101),
  row(200, "agent-harness-api.exe", 1, `agent-harness-api --data ${DATA}`),
  row(300, "agent-harness-api.exe", 1, `agent-harness-api --data ${DATA}-b`),
  row(400, "chrome.exe", 1, "chrome"),
  row(500, "bun.exe", 1, `bun stress/App.ts ${DATA}`),
];

test("nice targets are the tree and the data folder processes, not self, not look-alikes", () => {
  expect(niceTargets(tree, record, 500).map((one) => one.id).sort()).toEqual([100, 101, 102, 103, 200]);
});

test.each([
  ["agent-harness-app.exe", ProcessClass.Shell],
  ["AGENT-HARNESS-APP.EXE", ProcessClass.Shell],
  ["msedgewebview2.exe", ProcessClass.Webview],
  ["agent-harness-api-x86_64-pc-windows-msvc.exe", ProcessClass.Host],
  ["bun.exe", ProcessClass.Other],
])("classify %s as %s", (name, cls) => {
  expect(classifyProcess({ name })).toBe(cls);
});

test("megabytes are summed per class and a missing sample counts for nothing", () => {
  const sums = sumByClass(tree.slice(0, 4), new Map([[101, 80], [102, 300], [103, 120]]));
  expect(sums).toEqual({ host: 120, webview: 300, shell: 80, other: 0 });
});

const series = (perMinuteMb: number, minutes: number, startMb = 500) => Array.from({ length: minutes + 1 }, (_, i) => ({ atMs: i * 60_000, mb: startMb + perMinuteMb * i }));

test("a series gives max, last and slope in MB per hour", () => {
  const s = summarizeClass(series(1, 20));
  expect([s.maxMb, s.lastMb, Math.round(s.slopeMbPerHour)]).toEqual([520, 520, 60]);
});

const sum = (webview: ClassSummary, host: ClassSummary = webview): Record<ProcessClass, ClassSummary> => ({ webview, host, shell: webview, other: webview });

test("a flat series within the budget passes every row", () => {
  expect(budgetLines(sum(summarizeClass(series(0, 20)))).map((line) => line.verdict)).toEqual([Verdict.Pass, Verdict.Pass, Verdict.Pass]);
});

test("a webview above the RSS budget fails its row", () => {
  const lines = budgetLines(sum(summarizeClass(series(0, 20, WEBVIEW_RSS_BUDGET_MB + 1))));
  expect(lines[0]?.verdict).toBe(Verdict.Fail);
});

test("a slope above the budget fails the slope row", () => {
  const per = (RSS_SLOPE_BUDGET_MB_PER_HOUR * 2) / 60;
  expect(budgetLines(sum(summarizeClass(series(per, 20))))[1]?.verdict).toBe(Verdict.Fail);
});

test("a short soak skips the slope rows", () => {
  expect(budgetLines(sum(summarizeClass(series(5, 2)))).map((line) => line.verdict)).toEqual([Verdict.Pass, Verdict.Skip, Verdict.Skip]);
});

test.each([
  ['{"ok":true,"ms":42}', { ok: true, ms: 42 }],
  ['noise\n{"ok":false,"ms":7,"error":"no window"}\n', { ok: false, ms: 7, error: "no window" }],
  ["not json at all", { ok: false, ms: 0, error: "no result line" }],
  ["{broken", { ok: false, ms: 0, error: "unreadable result line" }],
])("probe line %j", (text, expected) => {
  expect(parseProbeLine(text)).toEqual(expected);
});

const failed = { ok: false, ms: 0 } as const;

test("three failures in a row fail the run", () => {
  const state = [failed, failed, failed].reduce(recordProbe, INITIAL_PROBE_STATE);
  expect(probeVerdict(state).verdict).toBe(Verdict.Fail);
});

test("an ok probe resets the failures in a row", () => {
  const state = [failed, failed, { ok: true, ms: 5 }, failed, failed].reduce(recordProbe, INITIAL_PROBE_STATE);
  expect(probeVerdict(state).verdict).toBe(Verdict.Pass);
});

test("the stop plan stops one instance by name and never by image", () => {
  const argv = planStop("soak1");
  expect([argv[0], argv[2], argv[3], argv[4]]).toEqual(["bun", "--name", "soak1", "--stop"]);
  expect(JSON.stringify(planCommands({ name: "soak1", modelProfile: APP_PROFILE, dryRun: false }))).not.toMatch(/stopStaleDesktop|taskkill|\/IM/i);
});

test("the dry run plan names the worktree, the profile, nice and the probe", () => {
  const flags = parseAppFlags(["--dry-run"]);
  const text = planText({ flags, root: WORKTREE, stateDir: "S", dataDir: DATA }).join("\n");
  expect(text).toContain(WORKTREE);
  expect(text).toContain(`profile         ${APP_PROFILE}`);
  expect(text).toContain("nice            on");
  expect(text).toContain("uia probe       every 30 s");
  expect(text).toContain("--dry-run");
});
