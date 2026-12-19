import { afterEach, describe, expect, test } from "bun:test";
import { PluginEventKind, PluginPhase, PluginStatus, PluginVia, bootHarness, definePlugin, pluginStep } from "@agent-harness/kernel";
import type { IKernel, PluginRecord } from "@agent-harness/kernel";

const kernels: IKernel[] = [];

afterEach(async () => {
  await Promise.all(kernels.splice(0).map((kernel) => kernel.dispose()));
});

describe("plugin deferred disposal (Draining)", () => {
  test("pure state transitions for DrainStarted and DrainCancelled", () => {
    const row = { id: "sample", module: "cordis:sample", enabled: true, options: {} };
    const mounted: PluginRecord = { phase: PluginPhase.Mounted, row, via: PluginVia.Loader };
    const draining = pluginStep(mounted, { kind: PluginEventKind.DrainStarted, row: { ...row, enabled: false } });
    expect(draining.phase).toBe(PluginPhase.Draining);
    expect(draining.row.enabled).toBe(false);

    const resumed = pluginStep(draining, { kind: PluginEventKind.DrainCancelled, row: { ...row, enabled: true } });
    expect(resumed.phase).toBe(PluginPhase.Mounted);
    expect(resumed.row.enabled).toBe(true);

    const unmounting = pluginStep(draining, { kind: PluginEventKind.Unmount });
    expect(unmounting.phase).toBe(PluginPhase.Unmounting);
  });

  test("disabling with an active run enters Draining, notifies listeners, and disposes when the last run releases", async () => {
    let disposed = false;
    const drainEvents: boolean[] = [];

    const plugin = definePlugin({
      name: "sample",
      apply(ctx) {
        const lifecycle = ctx.root.get("pluginLifecycle");
        const off = lifecycle?.onDrain("sample", (draining) => drainEvents.push(draining));
        ctx.effect(() => () => {
          off?.();
          disposed = true;
        });
      },
    });

    const kernel = await bootHarness({
      plugins: [{ id: "sample", module: "cordis:sample" }],
      builtins: { sample: plugin },
    });
    kernels.push(kernel);

    const release1 = kernel.retainRun("sample");
    const release2 = kernel.retainRun("sample");
    expect(kernel.activeRuns("sample")).toBe(2);

    await kernel.replace("sample", { enabled: false });
    expect(kernel.snapshot().plugins.find((p) => p.id === "sample")?.status).toBe(PluginStatus.Draining);
    expect(drainEvents).toEqual([true]);
    expect(disposed).toBe(false);

    release1();
    expect(kernel.activeRuns("sample")).toBe(1);
    expect(disposed).toBe(false);

    release2();
    // Wait for the lane to finish deferred stop/start
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(kernel.activeRuns("sample")).toBe(0);
    expect(disposed).toBe(true);
    expect(kernel.snapshot().plugins.find((p) => p.id === "sample")?.status).toBe(PluginStatus.Disabled);
  });

  test("re-enabling while Draining cancels disposal and returns to Active without disposing", async () => {
    let disposed = false;
    const drainEvents: boolean[] = [];

    const plugin = definePlugin({
      name: "sample",
      apply(ctx) {
        const lifecycle = ctx.root.get("pluginLifecycle");
        const off = lifecycle?.onDrain("sample", (draining) => drainEvents.push(draining));
        ctx.effect(() => () => {
          off?.();
          disposed = true;
        });
      },
    });

    const kernel = await bootHarness({
      plugins: [{ id: "sample", module: "cordis:sample" }],
      builtins: { sample: plugin },
    });
    kernels.push(kernel);

    const release = kernel.retainRun("sample");
    await kernel.replace("sample", { enabled: false });
    expect(kernel.snapshot().plugins.find((p) => p.id === "sample")?.status).toBe(PluginStatus.Draining);

    await kernel.replace("sample", { enabled: true });
    expect(kernel.snapshot().plugins.find((p) => p.id === "sample")?.status).toBe(PluginStatus.Active);
    expect(drainEvents).toEqual([true, false]);
    expect(disposed).toBe(false);

    release();
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(disposed).toBe(false);
    expect(kernel.snapshot().plugins.find((p) => p.id === "sample")?.status).toBe(PluginStatus.Active);
  });

  test("kill() disposes immediately even while Draining with active runs", async () => {
    let disposed = false;
    const plugin = definePlugin({
      name: "sample",
      apply(ctx) {
        ctx.effect(() => () => {
          disposed = true;
        });
      },
    });

    const kernel = await bootHarness({
      plugins: [{ id: "sample", module: "cordis:sample" }],
      builtins: { sample: plugin },
    });
    kernels.push(kernel);

    const release = kernel.retainRun("sample");
    await kernel.replace("sample", { enabled: false });
    expect(disposed).toBe(false);

    await kernel.kill("sample");
    expect(disposed).toBe(true);
    expect(kernel.snapshot().plugins.find((p) => p.id === "sample")?.status).toBe(PluginStatus.Disabled);
    release();
  });
});
