import { afterEach, describe, expect, test } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { PREVIEW_PREFIX, PREVIEW_STALE, registerPreviewTool, runningPreviews, startPreview, stopPreview } from "@agent-harness/plugin-ui";
import type { IPreviewDeps, IProcess, IProcessSpec } from "@agent-harness/plugin-ui";
import { UI_PLUGIN_TOOLS } from "@agent-harness/protocol/wire";

// Source preview (mode B) with a fake spawner: no process, no port, no network.

const made: string[] = [];
const workspace = mkdtempSync(join(tmpdir(), "up-ws-"));
made.push(workspace);
mkdirSync(join(workspace, "config"), { recursive: true });
writeFileSync(join(workspace, "config", "plugins.desktop.yaml"), "plugins: []\n");
const folder = join(workspace, "notes");
mkdirSync(folder);
writeFileSync(join(folder, "ui.plugin.json"), "{}");

afterEach(() => {
  for (const one of runningPreviews()) {
    stopPreview(one, { kill: () => {}, removeDir: (path) => rmSync(path, { recursive: true, force: true }) });
  }
});

interface IFake {
  deps: IPreviewDeps;
  specs: IProcessSpec[];
  killed: string[];
  ports: number[];
  dirs: string[];
}

/** `listens`: the engine prints its listening line; `viteUp`: the dev server answers; `dies`: the process named dies at spawn. */
function fake(options: { listens?: boolean; viteUp?: boolean; dies?: string } = {}): IFake {
  const { listens = true, viteUp = true } = options;
  const out: IFake = { deps: undefined as never, specs: [], killed: [], ports: [], dirs: [] };
  let clock = 0;
  out.deps = {
    spawn: (spec) => {
      out.specs.push(spec);
      if (listens && spec.name.endsWith("-engine")) {
        writeFileSync(spec.logPath, `${JSON.stringify({ event: "listening", port: 5151, url: "http://127.0.0.1:5151" })}\n`);
      }
      const exited = options.dies !== undefined && spec.name.endsWith(options.dies) ? Promise.resolve(1) : new Promise<number>(() => {});
      return { name: spec.name, pid: 100 + out.specs.length, exited } satisfies IProcess;
    },
    freePort: async () => {
      out.ports.push(41000 + out.ports.length);
      return out.ports.at(-1) as number;
    },
    mkTempDir: (prefix) => {
      const dir = mkdtempSync(join(tmpdir(), prefix));
      out.dirs.push(dir);
      return dir;
    },
    now: () => clock,
    kill: (one) => void out.killed.push(one.name),
    wait: async (ms) => void (clock += ms),
    ready: async () => viteUp,
    readLog: (path) => (existsSync(path) ? readFileSync(path, "utf8") : ""),
    removeDir: (path) => rmSync(path, { recursive: true, force: true }),
  };
  return out;
}

describe("startPreview", () => {
  test("starts two named processes with the allocated port, an isolated data dir and a fresh token", async () => {
    const f = fake();
    const preview = await startPreview({ workspace, folder, timeoutMs: 5000 }, f.deps);
    const [vite, engine] = f.specs as [IProcessSpec, IProcessSpec];
    expect([vite.name, engine.name]).toEqual([`${PREVIEW_PREFIX}${preview.id}-vite`, `${PREVIEW_PREFIX}${preview.id}-engine`]);
    expect(vite.env["AGENT_HARNESS_DEV_PORT"]).toBe(String(f.ports[0]));
    const data = engine.env["AGENT_HARNESS_DATA_DIR"] as string;
    expect(data.startsWith(tmpdir())).toBe(true);
    expect(data).toContain(PREVIEW_PREFIX);
    expect(engine.env["AGENT_HARNESS_LAUNCH_TOKEN"]).toMatch(/^agha_launch_[0-9a-f]{48}$/);
    expect(engine.env["AGENT_HARNESS_UI_PLUGINS_DIR"]).toBeDefined();
    expect(existsSync(join(engine.env["AGENT_HARNESS_UI_PLUGINS_DIR"] as string, "notes", "ui.plugin.json"))).toBe(true);
  });

  test("returns the url with api and token, the log paths and the browser-mode note", async () => {
    const f = fake();
    const { result } = await startPreview({ workspace, folder, timeoutMs: 5000 }, f.deps);
    const token = (f.specs[1] as IProcessSpec).env["AGENT_HARNESS_LAUNCH_TOKEN"] as string;
    expect(result.url).toBe(`http://localhost:${f.ports[0]}/?api=${encodeURIComponent("http://127.0.0.1:5151")}&token=${token}`);
    expect(result.log_paths).toHaveLength(2);
    expect(result.next_step).toContain("no UI modules");
    expect(result.next_step).toContain("status preview");
  });

  test("two previews never share a port", async () => {
    const f = fake();
    await startPreview({ workspace, folder, timeoutMs: 5000 }, f.deps);
    await startPreview({ workspace, folder, timeoutMs: 5000 }, f.deps);
    expect(new Set(f.ports).size).toBe(2);
  });

  test("a stop kills exactly what the run started and removes the temp folder", async () => {
    const f = fake();
    const preview = await startPreview({ workspace, folder, timeoutMs: 5000 }, f.deps);
    stopPreview(preview, f.deps);
    expect(f.killed).toEqual([`${PREVIEW_PREFIX}${preview.id}-vite`, `${PREVIEW_PREFIX}${preview.id}-engine`]);
    expect(existsSync(preview.tempDir)).toBe(false);
    expect(runningPreviews()).toHaveLength(0);
  });

  const failures: [string, Parameters<typeof fake>[0], string[]][] = [
    ["the engine stops at once", { dies: "-engine", listens: false }, ["-vite", "-engine"]],
    ["the engine never listens", { listens: false }, ["-vite", "-engine"]],
    ["the dev server never answers", { viteUp: false }, ["-vite", "-engine"]],
  ];
  test.each(failures)("%s: it fails, writes STALE, kills what it started and removes the folder", async (_name, options, suffixes) => {
    const f = fake(options);
    const error = await startPreview({ workspace, folder, timeoutMs: 2000 }, f.deps).then(
      () => null,
      (cause: Error) => cause,
    );
    expect(error?.message).toContain(PREVIEW_STALE);
    expect(f.killed.map((name) => name.replace(/^.*-(vite|engine)$/, "-$1")).sort()).toEqual([...suffixes].sort());
    expect(f.dirs.every((dir) => !existsSync(dir))).toBe(true);
    expect(runningPreviews()).toHaveLength(0);
  });

  test("a folder without a manifest starts nothing", async () => {
    const f = fake();
    await expect(startPreview({ workspace, folder: workspace, timeoutMs: 1000 }, f.deps)).rejects.toThrow("ui.plugin.json");
    expect(f.specs).toHaveLength(0);
  });

  test("the STALE line reaches the log before the folder goes", async () => {
    const f = fake({ viteUp: false });
    let seen = "";
    const deps: IPreviewDeps = { ...f.deps, removeDir: (path) => ((seen = readFileSync(join(path, "logs", "vite.log"), "utf8")), rmSync(path, { recursive: true, force: true })) };
    await startPreview({ workspace, folder, timeoutMs: 1000 }, deps).catch(() => {});
    expect(seen).toContain(`${PREVIEW_STALE}vite dev server`);
  });
});

describe("registerPreviewTool", () => {
  test("registers ui_plugin_preview with write access and stops what it started", async () => {
    const f = fake();
    const registered: Record<string, Record<string, unknown>> = {};
    registerPreviewTool({ tools: { register: (name, spec) => void (registered[name] = spec) } }, { workspace, deps: f.deps });
    const tool = registered[UI_PLUGIN_TOOLS.preview] as { access: string; handler: (input: Record<string, unknown>) => Promise<string> };
    expect(tool.access).toBe("write");
    expect(JSON.parse(await tool.handler({ target: "app", folder })).processes).toHaveLength(2);
    expect(await tool.handler({ target: "app", action: "stop" })).toContain("Stopped 1 preview");
    expect(f.killed).toHaveLength(2);
  });
});
