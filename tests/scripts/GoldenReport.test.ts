import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, describe, expect, spyOn, test } from "bun:test";
import { HARNESS_NAME } from "@agent-harness/core/Identity";

import { ExitCode, LIVE_ENV, buildReport, selectSteps } from "../../scripts/Golden";
import type { GoldenReport, ReportMeta, RunOutcome, StepContext, StepRecord, StepStatus, Step } from "../../scripts/Golden";
import { calibrate, mergeReports, parseReportJson, readReport, renderCalibration, renderJson, renderMarkdown, writeReport, writeFreshReport } from "../../scripts/golden/Report";
import { bindFile, freshAcceptanceProblems, goldenInventory } from "../../scripts/golden/Provenance";
import type { FreshProvenance } from "../../scripts/golden/Provenance";
import { goldenBunCommand } from "../../scripts/golden/BunCommand";
import { STATIC_COMMANDS, buildSteps, classifyGoldenFile, classifyLog, isolationEnv, parseBunCounts, parseCosts, runCommandStep } from "../../scripts/golden/Steps";
import type { GoldenFile } from "../../scripts/golden/Steps";
import { ProcessRegistry } from "../../scripts/Golden";

const T0 = Date.parse("2026-12-09T10:00:00.000Z");

function record(id: string, tier: StepRecord["tier"], status: StepRecord["status"], over: Partial<StepRecord> = {}): StepRecord {
  return { id, tier, lane: tier === "live" ? "live" : tier === "app" ? "app" : "static", command: `cmd ${id}`, status, reason: undefined, startedAt: T0, endedAt: T0 + 10_000, seconds: 10, tests: { passed: 1, failed: 0, skipped: 0 }, logPath: `r/${id}.log`, ...over };
}

const META: ReportMeta = { commit: "abc", dirty: false, awsProfile: "root-dev", awsAccount: "1", models: [], usdPerModel: {}, warnings: [], tiers: ["fast", "live", "app"], gate: true };

function outcome(records: StepRecord[], over: Partial<RunOutcome> = {}): RunOutcome {
  return { records, laneWallMs: { static: 10_000 }, wallMs: 10_000, usd: 0, budgetExceeded: false, precondition: undefined, account: "1", ...over };
}

const report = (records: StepRecord[], meta: Partial<ReportMeta> = {}): GoldenReport => buildReport({ ...META, ...meta }, outcome(records));

describe("report.md", () => {
  test("the skipped count is on the first line", () => {
    const text = renderMarkdown(report([record("a", "fast", "PASS"), record("b", "live", "SKIP"), record("c", "live", "SKIP")]));
    expect(text.split("\n")[0]).toStartWith("skipped: 2");
  });

  test("a left-out live tier says NOT A MERGE GATE", () => {
    const text = renderMarkdown(report([record("a", "fast", "PASS")], { tiers: ["fast"], gate: false }));
    expect(text).toContain("NOT A MERGE GATE");
  });

  test("a tier that did not run is NOT RUN, never PASS", () => {
    const r = report([record("a", "fast", "PASS")], { tiers: ["fast"] });
    expect(r.tierStatus).toEqual({ fast: "PASS", live: "NOT RUN", app: "NOT RUN" });
    expect(renderMarkdown(r)).toContain("| live | NOT RUN |");
  });

  test("each step shows its lane, ISO start and end, and a retry note", () => {
    const text = renderMarkdown(report([record("L1", "live", "PASS", { retried: true })]));
    expect(text).toContain("| PASS | L1 |  |  | live | live | 2026-12-09T10:00:00.000Z | 2026-12-09T10:00:10.000Z |");
    expect(text).toContain("retried once: provider throttle");
  });

  test.each([
    ["a known id", record("G07", "live", "PASS"), "| PASS | G07 | Skill and tool picking | A prompt that needs one skill or tool picks it, and nothing else. |"],
    ["a step with several ids", record("G03a", "live", "PASS", { title: "Memory extraction; Memory recall", description: "x y" }), "| PASS | G03a | Memory extraction; Memory recall | x y |"],
    ["a step name with a golden prefix", record("G30-Seams", "fast", "PASS"), "| PASS | G30-Seams | MCP and skills seams | MCP install, skill authoring and skill hot reload work together. |"],
  ])("the Title and Description columns: %s", (_name, rec, row) => {
    const text = renderMarkdown(report([rec]));
    expect(text).toContain("| status | id | title | description | tier |");
    expect(text).toContain(row);
  });

  test("an advisory failure is marked and does not fail the live tier", () => {
    const r = report([record("L1", "live", "FAIL", { advisory: true }), record("L2", "live", "PASS")]);
    expect(r.tierStatus.live).toBe("PASS");
    expect(r.exitCode).toBe(ExitCode.Pass);
    expect(renderMarkdown(r)).toContain("FAIL (advisory)");
  });

  test("cost per model and the live flake rate", () => {
    const r = report([record("L1", "live", "FAIL"), record("L2", "live", "PASS")], { usdPerModel: { "m-a": 0.5 } });
    const text = renderMarkdown(r);
    expect(text).toContain("| m-a | 0.5000 |");
    expect(text).toContain("live flake rate: 1/2");
  });

  test("a calibration section appears only when given", () => {
    const r = report([record("L1", "live", "PASS")]);
    expect(renderMarkdown(r)).not.toContain("## Calibration");
    expect(renderMarkdown(r, calibrate([r]))).toContain("## Calibration");
  });
});

describe("report.json", () => {
  test("round trip", () => {
    const r = report([record("a", "fast", "PASS"), record("L1", "live", "FAIL", { reason: "exit 1" })]);
    expect(parseReportJson(renderJson(r))).toEqual(r);
  });

  test("it carries ISO start and end of the run", () => {
    const parsed = JSON.parse(renderJson(report([record("a", "fast", "PASS")]))) as { startedAt: string; endedAt: string };
    expect([parsed.startedAt, parsed.endedAt]).toEqual(["2026-12-09T10:00:00.000Z", "2026-12-09T10:00:10.000Z"]);
  });

  test("not a report gives undefined", () => {
    expect([parseReportJson("nope"), parseReportJson("{}")]).toEqual([undefined, undefined]);
  });

  const dir = mkdtempSync(join(tmpdir(), "golden-report-"));
  afterAll(() => rmSync(dir, { recursive: true, force: true }));

  test("writeReport writes both files and readReport reads them back", () => {
    const r = report([record("a", "fast", "PASS")]);
    const text = writeReport(dir, r);
    expect(readFileSync(join(dir, "report.md"), "utf-8")).toBe(text);
    expect(readReport(dir)).toEqual(r);
  });
});

describe("merge of re-runs on the same sha", () => {
  const before = report([record("a", "fast", "PASS"), record("L1", "live", "FAIL"), record("L2", "live", "PASS")]);

  test("a re-run replaces its ids and keeps the rest, and the gate turns green", () => {
    const rerun = buildReport({ ...META, tiers: ["live"] }, outcome([record("L1", "live", "PASS")]));
    const merged = mergeReports(before, rerun);
    expect(merged.steps.map((s) => `${s.id}:${s.status}`)).toEqual(["a:PASS", "L1:PASS", "L2:PASS"]);
    expect(merged.exitCode).toBe(ExitCode.Pass);
    expect(merged.tierStatus.live).toBe("PASS");
  });

  test("a re-run that fails again stays red", () => {
    const rerun = buildReport({ ...META, tiers: ["live"] }, outcome([record("L1", "live", "FAIL")]));
    expect(mergeReports(before, rerun).exitCode).toBe(ExitCode.Fail);
  });

  test("another commit starts over", () => {
    const rerun = buildReport({ ...META, commit: "def", tiers: ["live"] }, outcome([record("L1", "live", "PASS")]));
    expect(mergeReports(before, rerun)).toBe(rerun);
  });

  test("no earlier report gives the new one", () => {
    expect(mergeReports(undefined, before)).toBe(before);
  });

  test("costs add up and the skipped count is recomputed", () => {
    const first = report([record("L1", "live", "SKIP")], { usdPerModel: { m: 1 } });
    const second = buildReport({ ...META, usdPerModel: { m: 2 } }, outcome([record("L2", "live", "PASS")]));
    const merged = mergeReports(first, second);
    expect([merged.skipped, merged.meta.usdPerModel.m]).toEqual([1, 3]);
  });
});

describe("calibration", () => {
  const run = (statuses: Record<string, StepRecord["status"]>): GoldenReport => report(Object.entries(statuses).map(([id, status]) => record(id, "live", status)));
  const runs = [run({ G01: "PASS", G02: "FAIL" }), run({ G01: "PASS", G02: "PASS" }), run({ G01: "PASS", G02: "STALE" }), run({ G01: "PASS", G02: "SKIP" })];

  test("pass rate per test, the advisory list and the flake rate", () => {
    const c = calibrate(runs);
    expect(c.rows).toEqual([
      { id: "G01", passes: 4, runs: 4, rate: 1 },
      { id: "G02", passes: 1, runs: 3, rate: 1 / 3 },
    ]);
    expect(c.advisory).toEqual(["G02"]);
    expect(c.flakeRate).toBeCloseTo(2 / 7);
    expect(c.gate).toBe(false);
  });

  test("no live executions gives rate 0 and an empty list", () => {
    expect(calibrate([report([record("a", "fast", "PASS")])])).toMatchObject({ rows: [], advisory: [], flakeRate: 0 });
  });

  test("the text says it is not a gate and lists the advisory tests", () => {
    const text = renderCalibration(calibrate(runs));
    expect(text.split("\n")[0]).toContain("NOT A MERGE GATE");
    expect(text).toContain("advisory list (below 100 percent): G02");
  });
});

describe("parseBunCounts", () => {
  const rows: [string, string, [number, number, number]][] = [
    ["a green run", " 12 pass\n 0 fail\n 30 expect() calls\nRan 12 tests across 2 files.", [12, 0, 0]],
    ["failures and skips", " 3 pass\n 2 skip\n 1 fail\n", [3, 1, 2]],
    ["no summary", "something else", [0, 0, 0]],
    ["the last summary wins", " 1 pass\n 0 fail\n 5 pass\n 1 fail\n", [5, 1, 0]],
  ];
  test.each(rows)("%s", (_name, text, [passed, failed, skipped]) => {
    expect(parseBunCounts(text)).toEqual({ passed, failed, skipped });
  });
});

describe("classifyLog", () => {
  const rows: [string, string, ReturnType<typeof classifyLog>][] = [
    ["throttling exception", "ThrottlingException: Too many requests", "throttle"],
    ["http 429", "status 429 from the provider", "throttle"],
    ["expired token", "ExpiredTokenException: the security token", "credentials"],
    ["no credentials provider", "CredentialsProviderError: could not load", "credentials"],
    ["sso token", "The SSO token has expired", "credentials"],
    ["credentials win over a throttle", "ThrottlingException then ExpiredToken", "credentials"],
    ["a plain failure", "expect(received).toBe(expected)", "none"],
    ["passing credential test name", "(pass) classifyLog > sso token", "none"],
    ["colored passing credential test", "\u001b[32m(pass)\u001b[0m classifyLog > CredentialsProviderError", "none"],
    ["failed test title is not a provider diagnostic", "(fail) rejects an expired SSO token", "none"],
    ["passing throttle test name", "(pass) classifyLog > ThrottlingException", "none"],
    ["passing title plus a real credential error", "(pass) classifyLog > sso token\nCredentialsProviderError: could not load", "credentials"],
  ];
  test.each(rows)("%s", (_name, text, expected) => {
    expect(classifyLog(text)).toBe(expected);
  });
});

describe("command failure classification", () => {
  const rows: [string, boolean, string, StepStatus][] = [
    ["offline credential diagnostics fail", false, "CredentialsProviderError: missing", "FAIL"],
    ["live test titles cannot hide assertion failures", true, "(pass) classifyLog > sso token", "FAIL"],
    ["live credential diagnostics require setup", true, "CredentialsProviderError: missing", "PRECONDITION"],
  ];
  test.each(rows)("%s", async (_name, live, text, status) => {
    const child = {
      pid: 4242, exited: Promise.resolve(1),
      stdout: new Blob([text]).stream(), stderr: new Blob([]).stream(),
    };
    const spawn = spyOn(Bun, "spawn").mockReturnValue(child as never);
    const registry = { add() {}, remove() {} } as unknown as ProcessRegistry;
    const ctx: StepContext = { id: "fixture", logPath: "unused", log() {}, signal: new AbortController().signal };
    try {
      expect((await runCommandStep(ctx, { argv: ["bun", "test", "fixture.test.ts"], env: {}, cwd: ".", live, registry })).status).toBe(status);
      expect(spawn).toHaveBeenCalledTimes(1);
    } finally { spawn.mockRestore(); }
  });
});

describe("parseCosts", () => {
  test("sums the cost lines per model and ignores other lines", () => {
    const text = ["noise", "GOLDEN_COST_USD haiku 0.01", "GOLDEN_COST_USD sonnet 0.5", "GOLDEN_COST_USD haiku 0.02", "GOLDEN_COST_USD broken x"].join("\n");
    const costs = parseCosts(text);
    expect([Object.keys(costs).sort(), costs.haiku, costs.sonnet]).toEqual([["haiku", "sonnet"], 0.03, 0.5]);
  });
});

describe("golden file discovery", () => {
  const file = (path: string, text: string): GoldenFile => ({ path, text });
  const rows: [string, GoldenFile, { name: string; ids: string[]; kind: string; alone: boolean; advisory: boolean }][] = [
    ["a live manifest", file("tests/golden/FullFlow.golden.test.ts", 'defineManifest({ id: "G01", tier: "live", cost: "dollar" })'), { name: "G01", ids: ["G01"], kind: "live", alone: false, advisory: false }],
    ["two manifests in one file", file("tests/golden/operations/Decisions.golden.test.ts", '{ id: "G04a" } { id: "G04b" }'), { name: "G04a", ids: ["G04a", "G04b"], kind: "live", alone: false, advisory: false }],
    ["an alone lane", file("tests/golden/x/A.golden.test.ts", 'defineManifest({ id: "G09", lane: "alone" })'), { name: "G09", ids: ["G09"], kind: "live", alone: true, advisory: false }],
    ["an advisory test", file("tests/golden/x/B.golden.test.ts", 'defineManifest({ id: "G12", advisory: true })'), { name: "G12", ids: ["G12"], kind: "live", alone: false, advisory: true }],
    ["an offline file without a manifest", file("tests/golden/mcp/Seams.golden.test.ts", "// G30 (offline): seams"), { name: "G30-Seams", ids: ["G30"], kind: "offline", alone: false, advisory: false }],
    ["an app file", file("tests/golden/host/Sidecar.golden.test.ts", '// G50 (tier app, free)\nspawnSidecar({ id: "G50" })'), { name: "G50", ids: ["G50"], kind: "app", alone: false, advisory: false }],
    ["an advisory app file", file("tests/golden/host/Stress.golden.test.ts", "// G68 (tier app): smoke\n// advisory: true"), { name: "G68-Stress", ids: ["G68"], kind: "app", alone: false, advisory: true }],
    ["no id at all falls back to the file name", file("tests/golden/x/Odd.golden.test.ts", "test()"), { name: "Odd", ids: ["Odd"], kind: "live", alone: false, advisory: false }],
  ];
  test.each(rows)("%s", (_name, input, expected) => {
    expect(classifyGoldenFile(input)).toMatchObject(expected);
  });
});

describe("offline Bun command policy", () => {
  const rows: [string, string[], boolean, string[]][] = [
    ["test child", ["bun", "test", "x.test.ts"], false, ["bun", "--no-env-file", "--no-install", "test", "x.test.ts"]],
    ["nested runtime", [process.execPath, "script.ts"], false, [process.execPath, "--no-env-file", "--no-install", "script.ts"]],
    ["already isolated", ["bun", "--no-env-file", "--no-install", "test"], false, ["bun", "--no-env-file", "--no-install", "test"]],
    ["script-owned arguments", ["bun", "script.ts", "--no-env-file"], false, ["bun", "--no-env-file", "--no-install", "script.ts", "--no-env-file"]],
    ["live child", ["bun", "test", "live.test.ts"], true, ["bun", "test", "live.test.ts"]],
    ["compiled sidecar", ["engine.exe", "--port", "0"], false, ["engine.exe", "--port", "0"]],
  ];
  test.each(rows)("%s", (_name, argv, live, expected) => {
    expect(goldenBunCommand(argv, live)).toEqual(expected);
  });

  const scripts = ["pretypecheck", "typecheck", "test", "test:unit", "bdd", "test:guards", "docs:check", "app:test", "test:plugin-lint", "lint:architecture:strict"];
  const nested = [...scripts.map((script) => ["package.json", script] as const), ["packages/i18n/package.json", "typecheck"] as const];
  test.each(nested)("nested offline script %s/%s keeps flags on every Bun invocation", (manifest, name) => {
    const pkg = JSON.parse(readFileSync(join(import.meta.dir, "../..", manifest), "utf8"));
    const commands = (pkg.scripts[name] as string).split(" && ").filter((command) => command.startsWith("bun "));
    expect(commands.length).toBeGreaterThan(0);
    for (const command of commands) expect(command).toStartWith("bun --no-env-file --no-install ");
    if (name === "pretypecheck") expect(pkg.scripts[name]).toContain("--check");
  });
});

describe("buildSteps", () => {
  const files = {
    golden: [
      { path: "tests/golden/FullFlow.golden.test.ts", text: 'id: "G01"' },
      { path: "tests/golden/a/Alone.golden.test.ts", text: 'id: "G09", lane: "alone"' },
      { path: "tests/golden/mcp/Seams.golden.test.ts", text: "// G30 (offline)" },
      { path: "tests/golden/host/Sidecar.golden.test.ts", text: '// G50 (tier app)\nspawnSidecar({ id: "G50" })' },
    ],
    helpers: ["tests/golden/support/Support.test.ts"],
  };
  const build = (skipOllama: boolean) => buildSteps({ args: { skipOllama }, registry: new ProcessRegistry(), root: ".", files });
  const byId = (id: string) => build(false).find((s) => s.id === id);

  test("lanes, tiers and timeouts", () => {
    const rows = build(false).map((s) => `${s.id}:${s.tier}/${s.lane}${s.alone ? "/alone" : ""}`);
    expect(rows).toEqual([
      "G00-guards:fast/static",
      "G00-docs:fast/static",
      "G00-typecheck:fast/static",
      "G00-unit:fast/static",
      "G00-bdd:fast/static",
      "G00-app:fast/static/alone",
      "G00-host-smoke:fast/static",
      "G00-golden:fast/static",
      "G30-Seams:fast/static",
      "G00-full:fast/full",
      "G01:live/live",
      "G09:live/live/alone",
      "G50:app/app/alone",
      "G51:app/app/alone",
    ]);
    expect([byId("G01")?.timeoutMs, byId("G09")?.timeoutMs, byId("G00-full")?.timeoutMs]).toEqual([20 * 60_000, 5 * 60_000, 75 * 60_000]);
  });

  test("an app file marked advisory gives an advisory app step, a plain one does not", () => {
    const withStress = { ...files, golden: [...files.golden, { path: "tests/golden/host/Stress.golden.test.ts", text: "// G68 (tier app): smoke\n// advisory: true" }] };
    const steps = buildSteps({ args: { skipOllama: false }, registry: new ProcessRegistry(), root: ".", files: withStress });
    const advisory = (id: string) => steps.find((s) => s.id === id)?.advisory;
    expect([advisory("G68-Stress"), advisory("G50")]).toEqual([true, false]);
  });

  test("the real G68 file is an app step, so it is not in the fast tier", () => {
    const text = readFileSync(join(import.meta.dir, "..", "golden", "host", "Stress.golden.test.ts"), "utf8");
    const info = classifyGoldenFile({ path: "tests/golden/host/Stress.golden.test.ts", text });
    expect([info.kind, info.ids, info.advisory]).toEqual(["app", ["G68"], true]);
  });

  test("G00-app owns sequential fresh processes and waits for cancellation", () => {
    expect(byId("G00-app")).toMatchObject({ alone: true, settlesOnAbort: true, timeoutMs: 30 * 60_000 });
    expect(byId("G00-app")?.command).toContain("sequential shards of at most 8 files");
    expect(byId("G00-app")?.command).not.toContain("run app:test");
  });

  test("every fast command declares its offline Bun flags", () => {
    for (const step of build(false).filter((step) => step.tier === "fast")) {
      expect(step.command, step.id).toStartWith("bun --no-env-file --no-install ");
    }
  });

  test("a live step shows LIVE=1 in its command and the live env is the shared constant", () => {
    expect(byId("G01")?.command).toContain("(LIVE=1)");
    expect(byId("G01")?.command).not.toContain("--no-env-file");
    expect(byId("G01")?.command).not.toContain("--no-install");
    expect(LIVE_ENV.LIVE).toBe("1");
  });

  test("the host smoke step is a separate isolated offline step for the scripted CLI and API cases", () => {
    const smoke = byId("G00-host-smoke");
    expect(smoke).toMatchObject({
      tier: "fast",
      lane: "static",
      command: "bun --no-env-file --no-install test --timeout=60000 tests/golden/host/Cli.golden.test.ts tests/golden/host/Api.golden.test.ts",
    });
    expect(smoke?.covers).toBeUndefined();
    expect(STATIC_COMMANDS.find((c) => c.id === "G00-host-smoke")?.isolated).toBe(true);
  });

  test("the G40/G41 live host selection and LIVE=1 commands are preserved", () => {
    const hostFiles = {
      golden: [
        { path: "tests/golden/host/Cli.golden.test.ts", text: readFileSync(join(import.meta.dir, "..", "golden", "host", "Cli.golden.test.ts"), "utf8") },
        { path: "tests/golden/host/Api.golden.test.ts", text: readFileSync(join(import.meta.dir, "..", "golden", "host", "Api.golden.test.ts"), "utf8") },
      ],
      helpers: [],
    };
    const steps = buildSteps({ args: { skipOllama: false }, registry: new ProcessRegistry(), root: ".", files: hostFiles });
    const hostStep = (id: string) => steps.find((s) => s.id === id);
    expect([hostStep("G40")?.tier, hostStep("G40")?.lane, hostStep("G40")?.covers]).toEqual(["live", "live", ["G40"]]);
    expect(hostStep("G40")?.command).toContain("(LIVE=1)");
    expect([hostStep("G41")?.tier, hostStep("G41")?.lane, hostStep("G41")?.covers]).toEqual(["live", "live", ["G41"]]);
    expect(hostStep("G41")?.command).toContain("(LIVE=1)");
    expect(selectSteps(steps, { tier: "all", only: ["G00-host-smoke"], skipLive: true }).map((s) => s.id)).toEqual(["G00-host-smoke"]);
    expect(selectSteps(steps, { tier: "all", only: ["G40"], skipLive: false }).map((s) => s.id)).toEqual(["G40"]);
    expect(selectSteps(steps, { tier: "all", only: ["G41"], skipLive: false }).map((s) => s.id)).toEqual(["G41"]);
    expect(selectSteps(steps, { tier: "all", only: ["G40", "G41"], skipLive: false }).map((s) => s.id)).toEqual(["G40", "G41"]);
  });

  test("the live steps cover their golden ids for --only", () => {
    expect(byId("G01")?.covers).toEqual(["G01"]);
  });

  test("isolation: each step gets its own directories", () => {
    const a = isolationEnv(join("r", "work", "G01"));
    const b = isolationEnv(join("r", "work", "G09"));
    expect(Object.keys(a).filter((k) => a[k] === b[k])).toEqual([]);
  });
});

test.skipIf(process.platform !== "win32")("taskkill failure is explicit and cannot become a passing command step", async () => {
  const child = { pid: 4242, exited: Promise.resolve(0), stdout: new Blob([]).stream(), stderr: new Blob([]).stream() };
  const spawn = spyOn(Bun, "spawn").mockReturnValue(child as never);
  const kill = spyOn(Bun, "spawnSync").mockReturnValue({ exitCode: 128, stderr: new TextEncoder().encode("fixture taskkill refused") } as never);
  const abort = new AbortController(); abort.abort();
  const lines: string[] = [];
  try {
    const result = await runCommandStep({ id: "fixture", logPath: "unused", signal: abort.signal, log: (line) => lines.push(line) }, {
      argv: ["bun", "test", "fixture.test.ts"], cwd: ".", env: {}, live: false, registry: { add() {}, remove() {} } as unknown as ProcessRegistry,
    });
    expect(result.status).toBe("FAIL");
    expect(lines.join(" ")).toContain("taskkill failed for owned process 4242: exit 128");
    expect(kill.mock.calls[0]?.[0]).toEqual(["taskkill", "/PID", "4242", "/T", "/F"]);
  } finally { spawn.mockRestore(); kill.mockRestore(); }
});


describe("fresh Golden execution provenance", () => {
  const revision = "a".repeat(40), digest = "b".repeat(64), runId = "golden-run-123456789";
  const source = { before: revision, after: revision, cleanBefore: true, cleanAfter: true };
  const generators = { "Golden.ts": digest, "Steps.ts": digest };
  function fresh() {
    const rows = [record("a", "fast", "PASS"), record("b", "live", "PASS"), record("c", "app", "PASS")];
    const steps: Step[] = rows.map((r) => ({ id: r.id, tier: r.tier, lane: r.lane, command: r.command, timeoutMs: 1000, run: async () => ({ status: "PASS" }) }));
    const inventory = goldenInventory(steps, revision, generators);
    const r = report(rows, { commit: revision });
    const p: FreshProvenance = {
      schemaVersion: 1, producer: `${HARNESS_NAME}/golden-run@1`, mode: "fresh", runId,
      startedAt: T0 - 1, endedAt: T0 + 10_001, source: { ...source },
      inventory: { path: "inventory.json", sha256: digest, bytes: 1 }, inventorySha256: digest,
      selectedIds: steps.map((step) => step.id), selection: { full: true, calibration: false },
      stepSources: Object.fromEntries(rows.map((row) => [row.id, { runId, startedAt: row.startedAt, endedAt: row.endedAt, source: { ...source }, logSha256: digest, log: { path: row.logPath, sha256: digest, bytes: 1 } }])),
      acceptanceEligible: true, problems: [],
    };
    r.provenance = p;
    return { r, p, inventory, steps };
  }
  test("inventory comes from the full runner before result selection", () => {
    const { r, p, inventory, steps } = fresh();
    expect(freshAcceptanceProblems(r, inventory, p)).toEqual([]);
    r.steps.pop();
    expect(inventory.steps.map((row) => row.id)).toEqual(["a", "b", "c"]);
    expect(freshAcceptanceProblems(r, inventory, p)).toContain("incomplete or duplicate inventory coverage");
    expect(() => goldenInventory([...steps, steps[0]!], revision, generators)).toThrow("duplicate");
  });
  const cases: [string, (f: ReturnType<typeof fresh>) => void][] = [
    ["partial selection", ({ p }) => { p.selection.full = false; }],
    ["calibration", ({ p }) => { p.selection.calibration = true; }],
    ["dirty before", ({ p }) => { p.source.cleanBefore = false; }],
    ["revision changed", ({ p }) => { p.source.after = "c".repeat(40); }],
    ["missing source", ({ p }) => { delete p.stepSources.a; }],
    ["other invocation", ({ p }) => { p.stepSources.a!.runId = "old-run"; }],
    ["step outside window", ({ p }) => { p.startedAt = T0 + 1; }],
    ["changed log", ({ p }) => { p.stepSources.a!.log.sha256 = "c".repeat(64); }],
    ["inventory digest mismatch", ({ p }) => { p.inventorySha256 = "c".repeat(64); }],
    ["duplicate result", ({ r }) => { r.steps[1] = r.steps[0]!; }],
    ["skipped tests", ({ r }) => { r.steps[0]!.tests.skipped = 1; }],
    ["invalid counts", ({ r }) => { r.steps[0]!.tests.passed = -1; }],
    ["dirty step after", ({ p }) => { p.stepSources.a!.source.cleanAfter = false; }],
  ];
  test.each(cases)("%s is not fresh acceptance", (_name, change) => {
    const f = fresh(); change(f);
    expect(freshAcceptanceProblems(f.r, f.inventory, f.p).length).toBeGreaterThan(0);
  });
  test("advisory failure retains nonblocking semantics when every required tier passed", () => {
    const { r, p, inventory } = fresh();
    const row = record("advisory", "app", "FAIL", { advisory: true, tests: { passed: 0, failed: 1, skipped: 0 } });
    r.steps.push(row);
    inventory.steps.push({ id: row.id, tier: row.tier, advisory: true });
    p.selectedIds.push(row.id);
    p.stepSources[row.id] = { runId, startedAt: row.startedAt, endedAt: row.endedAt, source, logSha256: digest, log: { path: row.logPath, sha256: digest, bytes: 1 } };
    expect(freshAcceptanceProblems(r, inventory, p)).toEqual([]);
    inventory.steps.at(-1)!.advisory = false;
    expect(freshAcceptanceProblems(r, inventory, p)).toContain("step incomplete or inconsistent: advisory");
  });
  test("green merged history stays usable but cannot become a fresh run", () => {
    const { r, p } = fresh();
    const merged = mergeReports(r, r);
    expect(merged.exitCode).toBe(0);
    expect(merged.provenance).toEqual({ schemaVersion: 1, mode: "merged", runIds: [runId], acceptanceEligible: false });
    expect(JSON.parse(renderJson(merged)).runProvenance).toMatchObject({ fresh: false, merged: true });
    expect(renderMarkdown(merged)).toContain("merged gate history; not a fresh acceptance run");
    expect(p.mode).toBe("fresh");
    const native = JSON.parse(renderJson(r));
    expect(native.runProvenance).toEqual({ id: runId, fresh: true, merged: false, sourceReportCount: 1, startedAt: p.startedAt, endedAt: p.endedAt, inventorySha256: digest });
    expect(native.startedAt).toBe(new Date(p.startedAt).toISOString());
  });
  const dir = mkdtempSync(join(tmpdir(), "golden-provenance-"));
  afterAll(() => rmSync(dir, { recursive: true, force: true }));
  test("retains fresh native/log digests separately from mutable recap", () => {
    const { r, p } = fresh();
    const empty = join(dir, "empty.log");
    writeFileSync(empty, "");
    expect(() => bindFile(empty)).toThrow("unusable evidence");
    const logPath = join(dir, "original.log");
    writeFileSync(logPath, "original result\n");
    const log = bindFile(logPath);
    r.steps[0]!.logPath = logPath;
    p.stepSources.a!.log = log; p.stepSources.a!.logSha256 = log.sha256;
    writeFreshReport(dir, r);
    const binding = JSON.parse(readFileSync(join(dir, "run-binding.json"), "utf8"));
    expect(binding.native).toEqual(bindFile(join(dir, "report.json")));
    expect(binding.run).toEqual(JSON.parse(readFileSync(join(dir, "report.json"), "utf8")).runProvenance);
    writeReport(join(dir, "recap"), mergeReports(r, r));
    expect(readReport(dir)?.provenance?.mode).toBe("fresh");
    expect(readFileSync(logPath, "utf8")).toBe("original result\n");
    expect(() => writeFreshReport(dir, r)).toThrow();
    writeFileSync(logPath, "changed result\n");
    expect(bindFile(logPath).sha256).not.toBe(binding.stepSources.a.logSha256);
  });
});
