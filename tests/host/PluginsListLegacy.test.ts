import { afterAll, describe, expect, test } from "bun:test";

import { PluginKind, PluginTrust } from "@agent-harness/kernel";

import { cleanup, startServer } from "../api/Support";

afterAll(cleanup);

describe("plugins.list metadata for a copied legacy Clock row", () => {
  test("keeps the old raw module and user trust while reading the relocated manifest", async () => {
    const running = await startServer();
    await running.host.kernel.unmount("clock");
    await running.host.kernel.mount({ id: "legacy-clock", module: "./packages/plugin-clock/src/System.ts" } as never);
    expect(running.host.kernel.snapshot().plugins.find((plugin) => plugin.id === "legacy-clock")).toMatchObject({
      id: "legacy-clock",
      module: "./packages/plugin-clock/src/System.ts",
      status: "active",
      via: "reloader",
      trust: PluginTrust.User,
    });
    expect(running.host.listPlugins().items.find((item) => item.id === "legacy-clock")).toMatchObject({
      id: "legacy-clock",
      module: "./packages/plugin-clock/src/System.ts",
      title: "Clock",
      description: "Tells agents the time. It has a system clock and a manual clock for tests.",
      category: "other",
      author: "Agent Harness",
      experimental: false,
      trust: PluginTrust.User,
      kind: PluginKind.Community,
    });
  }, 60_000);
});
