import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";

import { HARNESS_NAME } from "@agent-harness/core/Identity";

import { DEFAULT_DEV_PORT } from "../../apps/agent-harness-app/DevPort";
import { PORT_FIRST, PORT_LAST, assertIsolated, findForeignApp, instanceEnv, mainWorktreeOf, instancePaths, parseFlags, pickPort, resourceCopies, tauriConfigOverride, validateSlug } from "../../scripts/DesktopParallel";
import type { Running } from "../../scripts/StopStaleDesktop";
import { digestHostLog, parseProbeFlags, percentile, runLoad, summarize } from "../../scripts/PerfProbe";

const app = join(import.meta.dir, "..", "..", "apps", `${HARNESS_NAME}-app`);
const { tauriDevOverlay } = (await import(join(app, "DevPort"))) as { tauriDevOverlay: Parameters<typeof tauriConfigOverride>[3] };
const base = JSON.parse(readFileSync(join(app, "src-tauri", "tauri.conf.json"), "utf8")) as Parameters<typeof tauriConfigOverride>[2];
const env = { APPDATA: "C:\\Users\\x\\AppData\\Roaming", LOCALAPPDATA: "C:\\Users\\x\\AppData\\Local" };

describe("validateSlug", () => {
  test.each(["a", "perf-1", "x".repeat(24), "0fix"])("accepts %p", (slug) => expect(validateSlug(slug)).toBe(slug));
  test.each([undefined, "", "-a", "a-", "A", "a_b", "a b", "../x", "a/b", "x".repeat(25)])("rejects %p", (slug) => expect(() => validateSlug(slug)).toThrow("--name"));
});

describe("instancePaths", () => {
  test("data folder is per slug and never the original", () => {
    const paths = instancePaths("fast", env);
    expect(paths.dataDir).toBe("C:\\Users\\x\\AppData\\Roaming\\com.agentharness.desktop-fast");
    expect(paths.dataDir).not.toBe(paths.originalDataDir);
    expect(paths.stateDir.startsWith("C:\\Users\\x\\AppData\\Local")).toBe(true);
  });
  test("needs the Windows folders", () => expect(() => instancePaths("fast", {})).toThrow("APPDATA"));
});

describe("pickPort", () => {
  test("skips taken and busy ports", async () => {
    const busy = new Set([14201]);
    expect(await pickPort(14200, 14210, async (p) => !busy.has(p), new Set([14200]))).toBe(14202);
  });
  test("rotates with the offset and wraps", async () => {
    expect(await pickPort(14200, 14202, async () => true, new Set(), 2)).toBe(14202);
    expect(await pickPort(14200, 14202, async (p) => p === 14200, new Set(), 2)).toBe(14200);
  });
  test("fails when nothing is free", async () => {
    await expect(pickPort(PORT_FIRST, PORT_FIRST + 2, async () => false, new Set())).rejects.toThrow(`no free port in ${PORT_FIRST}-${PORT_FIRST + 2}`);
    expect(PORT_LAST).toBeGreaterThan(PORT_FIRST);
  });
});

describe("tauriConfigOverride", () => {
  const config = tauriConfigOverride("fast", 14250, base, tauriDevOverlay) as { identifier: string; build: { devUrl: string }; app: { windows: { title: string; label: string; width: number }[]; security: { devCsp: string } } };
  test("identifier, devUrl and devCsp of the instance", () => {
    expect(config.identifier).toBe("com.agentharness.desktop-fast");
    expect(config.build.devUrl).toBe("http://localhost:14250");
    expect(config.app.security.devCsp).toContain("http://localhost:14250 ws://localhost:14250");
  });
  test("window keeps the base fields and names the slug in its title", () => {
    expect(config.app.windows[0]).toMatchObject({ label: "main", width: base.app.windows[0]!.width, title: "Agent Harness [fast]" });
  });
});

describe("instanceEnv", () => {
  const paths = instancePaths("fast", env);
  const flags = parseFlags(["--name", "fast"]);
  test("defaults to the SSO profiles", () => {
    const out = instanceEnv({}, flags, paths, 14250);
    expect(out).toMatchObject({ AGENT_HARNESS_MODEL_PROFILE: "pc-aws-sso", AGENT_HARNESS_DEV_AWS_PROFILE: "root-dev", AGENT_HARNESS_DATA_DIR: paths.dataDir, AGENT_HARNESS_DEV_PORT: "14250" });
    expect(out.CARGO_TARGET_DIR).toBeUndefined();
  });
  test("existing variable, then flag, win over the default", () => {
    expect(instanceEnv({ AGENT_HARNESS_MODEL_PROFILE: "other" }, flags, paths, 1).AGENT_HARNESS_MODEL_PROFILE).toBe("other");
    expect(instanceEnv({ AGENT_HARNESS_MODEL_PROFILE: "other" }, parseFlags(["--model-profile", "p3", "--aws-profile", "a3"]), paths, 1)).toMatchObject({ AGENT_HARNESS_MODEL_PROFILE: "p3", AGENT_HARNESS_DEV_AWS_PROFILE: "a3" });
  });
  test("passes the rest of the environment through (the SSO login)", () => expect(instanceEnv({ USERPROFILE: "C:\\u", AWS_PROFILE: "z" }, flags, paths, 1)).toMatchObject({ USERPROFILE: "C:\\u", AWS_PROFILE: "z" }));
});

describe("parseFlags", () => {
  test("reads the flags", () => expect(parseFlags(["--name", "a", "--stop", "--dry-run", "--dev-port", "14300"])).toMatchObject({ name: "a", stop: true, dryRun: true, devPort: 14300 }));
  test("reads --check", () => expect(parseFlags(["--name", "a", "--check"])).toMatchObject({ check: true, dryRun: false }));
  test.each([[["--clone-data"]], [["--dev-port", "99999"]], [["--name"]]])("rejects %p", (argv) => expect(() => parseFlags(argv)).toThrow());
});

test("resourceCopies lists the four resource files from config", () => {
  const copies = resourceCopies("C:\\r");
  expect(copies.map((c) => c.to.split(/[\\/]/).pop())).toEqual(["plugins.yaml", "model_labs.yaml", "model_providers.yaml", "system_prompt.md"]);
});

describe("PerfProbe numbers", () => {
  test.each([[[5, 1, 3, 2, 4], 50, 3], [[5, 1, 3, 2, 4], 95, 5], [[7], 95, 7]])("percentile %p p%p is %p", (values, p, expected) => expect(percentile(values, p)).toBe(expected));
  test("summarize", () => expect(summarize([10, 20, 30, 40], 1)).toEqual({ count: 4, errors: 1, p50: 20, p95: 40, max: 40 }));
  test("runLoad counts failures and bounds the concurrency", async () => {
    let inFlight = 0, peak = 0, calls = 0;
    const s = await runLoad(10, 3, async () => { peak = Math.max(peak, ++inFlight); await Bun.sleep(1); inFlight--; return ++calls % 5 !== 0; });
    expect(peak).toBeLessThanOrEqual(3);
    expect(s.count + s.errors).toBe(10);
    expect(s.errors).toBe(2);
  });
  test("digestHostLog counts only lines since the start", () => {
    const text = [
      JSON.stringify({ t: "2026-12-17T10:00:00.000Z", kind: "loop_lag", driftMs: 999 }),
      JSON.stringify({ t: "2026-12-17T10:00:05.000Z", kind: "loop_lag", driftMs: 300 }),
      JSON.stringify({ t: "2026-12-17T10:00:06.000Z", kind: "loop_lag", driftMs: 500 }),
      JSON.stringify({ t: "2026-12-17T10:00:07.000Z", kind: "slow_request", ms: 700 }),
      "not json",
    ].join("\n");
    const digest = digestHostLog(text, Date.parse("2026-12-17T10:00:01.000Z"));
    expect(digest.lines).toBe(3);
    expect(digest.loopLag).toMatchObject({ count: 2, p50: 300, max: 500 });
    expect(digest.loopLag.count).toBeGreaterThan(0);
    expect(digest.slowRequests.count).toBe(1);
  });
  test("parseProbeFlags validates", () => {
    expect(parseProbeFlags(["--name", "a", "--n", "5"])).toMatchObject({ name: "a", n: 5, concurrency: 12 });
    expect(() => parseProbeFlags(["--name", "a", "--n", "0"])).toThrow("--n");
  });
});

describe("assertIsolated", () => {
  const paths = instancePaths("stress", env);
  const good = { dataDir: paths.dataDir, originalDataDir: paths.originalDataDir, port: 14300, defaultPort: DEFAULT_DEV_PORT, root: "C:\\Work\\wt-stress", mainRoot: "C:\\Work\\main" };
  test("accepts a distinct instance", () => expect(() => assertIsolated(good)).not.toThrow());
  test.each([
    ["the data folder", { dataDir: paths.originalDataDir.toUpperCase() }, "data folder"],
    ["the port", { port: DEFAULT_DEV_PORT }, "port"],
    ["the checkout", { root: "c:/work/MAIN/" }, "main checkout"],
  ])("refuses the default %s", (_what, change, message) => expect(() => assertIsolated({ ...good, ...change })).toThrow(message));
  test("the main checkout is the first worktree of git", () => expect(mainWorktreeOf("worktree C:/Work/main\nHEAD abc\n\nworktree C:/Work/wt\nHEAD def\n")).toBe("C:/Work/main"));
});

describe("findForeignApp", () => {
  const root = "C:\\Work\\wt";
  const exe = (id: number, parentId: number, command: string | null = null): Running => ({ id, name: "agent-harness-app.exe", path: `${root}\\apps\\agent-harness-app\\src-tauri\\target\\debug\\agent-harness-app.exe`, command, parentId });
  const record = { pid: 100, dataDir: "C:\\Roaming\\com.agentharness.desktop-stress" };
  test("finds the default app of the checkout", () => expect(findForeignApp([exe(7, 1)], root, [record])?.id).toBe(7));
  test("ignores an app below a parallel record", () => expect(findForeignApp([{ id: 100, name: "bun.exe", path: null, command: null, parentId: 1 }, exe(7, 100)], root, [record])).toBeUndefined());
  test("ignores an app that names the data folder of a record", () => expect(findForeignApp([exe(7, 1, `app --data C:\\Roaming\\com.agentharness.desktop-stress`)], root, [record])).toBeUndefined());
});
