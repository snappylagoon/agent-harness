import { afterAll, describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { Context, Service, createRuntime } from "@snappylagoon/core";
import * as cordis from "@deepseek-ai/cordis";
import * as authoring from "@agent-harness/kernel/Authoring";
import { PluginCapability, PluginTrust, bootHarness, liveClock, modulesOf } from "@agent-harness/kernel";

const baseUrl = pathToFileURL(`${import.meta.dir}/`).href;
const internal = "@agent-harness/kernel/";
const project = mkdtempSync(join(tmpdir(), "shared-core-kernel-"));
afterAll(() => rmSync(project, { recursive: true, force: true }));

const clock = {
  name: "shared-core-clock",
  apply(ctx: Context, config: { year: number }): void {
    ctx.provide("clock", {
      now: () => new Date(`${config.year}-01-01T00:00:00.000Z`),
      sleep: async () => {},
    });
  },
};

describe("bootHarness adopts the packaged Core runtime", () => {
  test("keeps one Cordis identity and live service reads across replacement", async () => {
    expect(authoring.Context).toBe(Context);
    expect(cordis.Context).toBe(Context);
    expect(authoring.Service).toBe(Service);
    expect(cordis.Service).toBe(Service);
    const runtime = createRuntime();
    let hostCleanup = 0;
    await runtime.mount("host-observer", {
      apply(ctx: Context) { ctx.effect(() => () => { hostCleanup++; }); },
    });
    const kernel = await bootHarness({ runtime, plugins: [], baseUrl, builtins: { clock } });
    try {
      expect(kernel.root).toBe(runtime.context);
      expect(runtime.status(internal + "registry/tools")?.phase).toBe("active");
      const reader = liveClock(kernel.root);
      await kernel.mount({ id: "clock", module: "cordis:clock", options: { year: 2030 } });
      const first = kernel.root.get("clock");
      expect(reader.now().getUTCFullYear()).toBe(2030);
      await kernel.replace("clock", { options: { year: 2040 } });
      expect(kernel.root.get("clock")).not.toBe(first);
      expect(reader.now().getUTCFullYear()).toBe(2040);
      await kernel.unmount("clock");
      expect(kernel.root.get("clock")).toBeUndefined();
      const one = kernel.dispose();
      expect(kernel.dispose()).toBe(one);
      await one;
      expect(runtime.status(internal + "registry/tools")).toBeUndefined();
      expect(runtime.status("host-observer")?.phase).toBe("active");
      expect(hostCleanup).toBe(0);
      // A kernel's disposal does not close the borrowed runtime's admission.
      await runtime.mount("after-kernel", { apply() {} });
    } finally {
      await kernel.dispose();
      await runtime.dispose();
    }
    expect(hostCleanup).toBe(1);
  });

  test("refuses an already owned service without disturbing the lender", async () => {
    const runtime = createRuntime();
    await runtime.mount("host-tools", { apply(ctx: Context) { ctx.provide("tools", { owner: "host" }); } });
    const tools = runtime.context.get("tools");
    try {
      await expect(bootHarness({ runtime, plugins: [], baseUrl })).rejects.toThrow("service already owned: tools");
      expect(runtime.context.get("tools")).toBe(tools);
      expect(runtime.status("host-tools")?.phase).toBe("active");
      expect(runtime.status(internal + "loader")).toBeUndefined();
    } finally {
      await runtime.dispose();
    }
  });

  test("partial boot unwinds its IDs and permits a retry on the borrowed root", async () => {
    const runtime = createRuntime();
    // Occupy an ID encountered after the loader and registries have mounted.
    await runtime.mount(internal + "provenance", { apply() {} });
    try {
      await expect(bootHarness({ runtime, plugins: [], baseUrl })).rejects.toThrow("already mounted");
      expect(runtime.status(internal + "provenance")?.phase).toBe("active");
      expect(runtime.status(internal + "loader")).toBeUndefined();
      expect(runtime.context.get("tools")).toBeUndefined();
      await runtime.unmount(internal + "provenance");
      const modules = { sample: { clock } };
      const kernel = await bootHarness({ runtime, plugins: [], baseUrl, modules });
      expect(modulesOf(kernel.root)).toBe(modules);
      await expect(bootHarness({ runtime, plugins: [], baseUrl })).rejects.toThrow("already has a Harness kernel");
      await kernel.dispose();
      expect(modulesOf(runtime.context)).toEqual({});
      const retry = await bootHarness({ runtime, plugins: [], baseUrl });
      await retry.dispose();
    } finally {
      await runtime.dispose();
    }
  });

  for (const [trust, active] of [[PluginTrust.Bundled, true], [PluginTrust.User, false]] as const) {
    test(`borrowed runtime preserves safe-mode admission for ${trust}`, async () => {
      const runtime = createRuntime();
      const kernel = await bootHarness({
        runtime, baseUrl, safeMode: true,
        plugins: [{ id: "clock", module: "cordis:clock", options: { year: 2030 } }],
        builtins: { clock }, grants: { get: () => null, trust: () => trust },
      });
      try {
        expect(kernel.snapshot().plugins[0]?.status).toBe(active ? "active" : "failed");
        expect(kernel.root.get("clock") !== undefined).toBe(active);
      } finally {
        await kernel.dispose();
        await runtime.dispose();
      }
    });
  }
});

describe("shared Core leaves Harness policies and recovery in place", () => {
  for (const allow of [false, true]) {
    test(`borrowed runtime ${allow ? "admits" : "refuses"} an ungranted contribution with operator allow=${allow}`, async () => {
      const runtime = createRuntime();
      const denied: string[] = [];
      const kernel = await bootHarness({
        runtime, baseUrl,
        plugins: [{ id: "cap", module: "./fixtures/CapTool.ts" }],
        reload: { cacheDir: join(project, `grant-${allow}`) },
        ...(allow ? { allow: { cap: [PluginCapability.ContributeTools] } } : {}),
        onCapabilityDenied: (id) => denied.push(id),
      });
      try {
        expect(kernel.snapshot().registries.tools).toEqual(allow ? [{ id: "cap-tool", owner: "cap" }] : []);
        expect(denied).toEqual(allow ? [] : ["cap"]);
      } finally {
        await kernel.dispose();
        expect(runtime.context.get("tools")).toBeUndefined();
        await runtime.dispose();
      }
    }, 60_000);
  }

  test("a failed hot reload restores the last good service and leaves the lender alive", async () => {
    const path = join(project, "reload-clock.ts");
    const good = `export default { name: "reload-clock", apply(ctx) {
      ctx.provide("clock", { now: () => new Date("2030-01-01"), sleep: async () => {} });
    } };`;
    writeFileSync(path, good);
    const runtime = createRuntime();
    const kernel = await bootHarness({ runtime, baseUrl, plugins: [{ id: "clock", module: path }] });
    try {
      const reader = liveClock(kernel.root);
      expect(reader.now().getUTCFullYear()).toBe(2030);
      writeFileSync(path, 'export default { name: "reload-clock", apply() { throw new Error("candidate failed"); } };');
      const result = await kernel.reload("clock");
      expect(result.status).toBe("rolled-back");
      expect(kernel.snapshot().plugins[0]?.status).toBe("active");
      expect(reader.now().getUTCFullYear()).toBe(2030);
      await kernel.dispose();
      expect(runtime.context.get("clock")).toBeUndefined();
      await runtime.mount("after-reload", { apply() {} });
    } finally {
      await kernel.dispose();
      await runtime.dispose();
    }
  }, 60_000);
});

describe("owned root compatibility", () => {
  for (const runtime of [undefined, "legacy"] as const) {
    test(`${runtime ?? "shared"} boot keeps public mount, replace and cleanup`, async () => {
      const kernel = await bootHarness({ runtime, plugins: [], baseUrl, builtins: { clock } });
      try {
        await kernel.mount({ id: "clock", module: "cordis:clock", options: { year: 2030 } });
        const reader = liveClock(kernel.root);
        await kernel.replace("clock", { options: { year: 2040 } });
        expect(reader.now().getUTCFullYear()).toBe(2040);
      } finally {
        await kernel.dispose();
      }
      expect(kernel.root.get("clock")).toBeUndefined();
      expect(kernel.snapshot().plugins).toEqual([]);
    });
  }
});

describe("borrowed Core generation ownership", () => {
  test("boot cannot tear down the lender's already queued mount", async () => {
    const runtime = createRuntime();
    let cleanup = 0;
    try {
      // Both calls enqueue before Core starts either mutation. A status check
      // at boot entry cannot see the lender's pending ownership claim.
      const lender = runtime.mount(internal + "loader", {
        apply(ctx: Context) { ctx.effect(() => () => { cleanup++; }); },
      });
      const boot = bootHarness({ runtime, plugins: [], baseUrl });
      await expect(boot).rejects.toThrow("already mounted");
      await lender;
      expect(runtime.status(internal + "loader")).toEqual({ generation: 1, phase: "active" });
      expect(cleanup).toBe(0);
    } finally { await runtime.dispose(); }
    expect(cleanup).toBe(1);
  });

  test("kernel disposal cannot tear down the lender's replacement generation", async () => {
    const runtime = createRuntime();
    const kernel = await bootHarness({ runtime, plugins: [], baseUrl });
    let cleanup = 0;
    try {
      const lender = runtime.replace(internal + "registry/tools", {
        apply(ctx: Context) { ctx.effect(() => () => { cleanup++; }); },
      });
      // Dispose while replacement is queued, before its generation is visible.
      await Promise.all([lender, kernel.dispose()]);
      expect(runtime.status(internal + "registry/tools")).toEqual({ generation: 2, phase: "active" });
      expect(cleanup).toBe(0);
    } finally {
      await kernel.dispose();
      await runtime.dispose();
    }
    expect(cleanup).toBe(1);
  });
});

describe("terminal owned root disposal", () => {
  for (const runtime of [undefined, "legacy"] as const) {
    test(`${runtime ?? "shared"} rejects retained-root and delayed registration after cleanup`, async () => {
      const kernel = await bootHarness({ runtime, plugins: [], baseUrl });
      const root = kernel.root;
      let resume!: () => void;
      const resumed = new Promise<void>((resolve) => { resume = resolve; });
      const late = resumed.then(() => root.plugin({
        apply(ctx: Context) { ctx.provide("lateKernelService", {}); },
      }));
      try {
        await kernel.dispose();
        expect(() => root.plugin({ apply() {} })).toThrow();
        resume();
        await expect(late).rejects.toThrow();
        expect(root.get("lateKernelService")).toBeUndefined();
      } finally {
        resume();
        await late.catch(() => undefined);
        await kernel.dispose();
      }
    });
  }
});
