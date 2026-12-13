import { afterEach, describe, expect, test } from "bun:test";

import { bootHarness } from "@agent-harness/kernel";
import type { IKernel } from "@agent-harness/kernel";

// The `commands` registry on the kernel: registered like skills, removed with the plugin, and its provenance is the plugin row (docs/PLUGINS.md).

let kernel: IKernel | undefined;

afterEach(async () => {
  await kernel?.dispose();
  kernel = undefined;
});

describe("the commands registry", () => {
  test("a plugin registers commands with ctx.commands.register; the snapshot and the provenance name its row and module", async () => {
    kernel = await bootHarness({ plugins: [{ id: "my-turns", module: "@agent-harness/plugin-commands/Turns" }] as never });
    expect(kernel.root.commands.ids()).toContain("stop");
    expect(kernel.snapshot().registries.commands.find((row) => row.id === "stop")).toEqual({ id: "stop", owner: "my-turns" });
    expect(kernel.root.provenance.of("commands", "stop")).toMatchObject({ registry: "commands", id: "stop", plugin: "my-turns", module: "@agent-harness/plugin-commands/Turns" });
  });

  test("unmounting the plugin removes its commands, and the provenance then says no plugin provides them", async () => {
    kernel = await bootHarness({ plugins: [{ id: "my-turns", module: "@agent-harness/plugin-commands/Turns" }] as never });
    const changes: string[] = [];
    kernel.root.on("registry/changed", (change) => void (change.registry === "commands" && changes.push(`${change.kind}:${change.id}`)));
    await kernel.unmount("my-turns");
    expect(kernel.root.commands.ids()).toEqual([]);
    expect(changes).toContain("removed:stop");
    expect(kernel.root.provenance.of("commands", "stop")).toEqual({ registry: "commands", id: "stop", plugin: null });
  });

  test("a command registered twice under one id is refused, naming the registry and the id", async () => {
    kernel = await bootHarness({
      plugins: [
        { id: "one", module: "@agent-harness/plugin-commands/Turns" },
        { id: "two", module: "@agent-harness/plugin-commands/Turns" },
      ] as never,
    });
    const failed = kernel.snapshot().plugins.find((plugin) => plugin.id === "two");
    expect(failed?.status).toBe("failed");
    expect(failed?.error).toContain('duplicate id "');
  });
});
