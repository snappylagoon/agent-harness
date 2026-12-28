import { expect, test } from "bun:test";
import { join, resolve } from "node:path";
import { configurePluginDataAccess, dataOf } from "@agent-harness/plugin-sdk/PluginDataAccess";
import { registerTurnTools } from "../../packages/kernel/src/TurnTools";
import type { PluginDataAccess } from "@agent-harness/plugin-sdk/Wave7";
import type { Context } from "@deepseek-ai/cordis";
import { sdkBuildInputProblems } from "../../scripts/PluginSdkIsolation";
import { resolveSdkRoot } from "../../scripts/PluginSdkPaths";

// Package cwd avoids the unrelated repository database preload.
process.chdir(resolve(import.meta.dir, "../.."));
const PLUGIN_DATA_ACCESS_ENTRY = join(resolveSdkRoot("plugin"), "src", "PluginDataAccess.ts");
test("data access fails closed until bootstrap and preserves the host result and refusal", () => {
  const ctx = {} as Context;
  expect(() => dataOf(ctx)).toThrow("not configured");
  expect(() => configurePluginDataAccess(undefined as never)).toThrow(TypeError);
  expect(() => dataOf(ctx)).toThrow("not configured");
  const data = {} as PluginDataAccess;
  let received: Context | undefined;
  const accessor = (context: Context) => { received = context; return data; };
  configurePluginDataAccess(accessor);
  configurePluginDataAccess(accessor);
  expect(dataOf(ctx)).toBe(data);
  expect(received).toBe(ctx);
  const refusal = new Error("host capability refused");
  configurePluginDataAccess(() => { throw refusal; });
  expect(() => dataOf(ctx)).toThrow(refusal);
});

test.each([undefined, null, {}, 1, "accessor"])("invalid data accessor %p preserves the previous binding", invalid => {
  const ctx = {} as Context;
  const data = {} as PluginDataAccess;
  let calls = 0;
  const accessor = (context: Context) => { expect(context).toBe(ctx); calls++; return data; };
  configurePluginDataAccess(accessor);
  expect(() => configurePluginDataAccess(invalid as never)).toThrow(TypeError);
  expect(calls).toBe(0);
  expect(dataOf(ctx)).toBe(data);
  expect(calls).toBe(1);
});

test("turn tool registration retains host ownership and the context", () => {
  const calls: unknown[][] = [];
  const dispose = () => {};
  const ctx = { fiber: { entry: { id: "sample" } }, turnTools: {
    register: (...args: unknown[]) => { calls.push(args); return dispose; },
  } } as unknown as Parameters<typeof registerTurnTools>[0];
  const factory: Parameters<typeof registerTurnTools>[1]["factory"] = () => undefined;
  expect(registerTurnTools(ctx, { id: "plugin:notes", factory })).toBe(dispose);
  expect(calls).toEqual([["plugin:sample:notes", { factory }, ctx]]);
});

test.each(["packages/plugin-data/src/DataService.ts", "packages/plugin-capability-sample/src/Sample.ts", "packages/plugin-code-review/src/CodeReview.ts"])("SDK isolation rejects %s", path => {
  expect(sdkBuildInputProblems([path]).join("\n")).toContain("plugin implementation");
});

test("the data seam bundles without a plugin or host runtime", async () => {
  const inputs: string[] = [];
  const result = await Bun.build({
    entrypoints: [PLUGIN_DATA_ACCESS_ENTRY], target: "bun", format: "esm",
    plugins: [{ name: "wave7-data-inputs", setup(build) {
      build.onLoad({ filter: /./ }, args => { inputs.push(args.path); return undefined; });
    } }],
  });
  expect(result.success, result.logs.map(log => log.message).join("\n")).toBe(true);
  expect(inputs.length).toBe(1);
  expect(sdkBuildInputProblems(inputs)).toEqual([]);
  const released = await import("data:text/javascript;base64," + Buffer.from(await result.outputs[0]!.text()).toString("base64"));
  expect(() => released.dataOf({})).toThrow("not configured");
  const host = {};
  released.configurePluginDataAccess(() => host);
  expect(released.dataOf({})).toBe(host);
});

test("released declarations compile unchanged Wave 7 consumers", () => {
  const dependencies = process.env["PLUGIN_SDK_DEPENDENCIES"];
  const result = Bun.spawnSync([process.execPath, resolve("scripts/PluginSdkWave7Check.ts"), ...(dependencies ? [dependencies] : [])], {
    cwd: process.cwd(), timeout: 120_000, stdout: "pipe", stderr: "pipe",
  });
  const output = result.stdout.toString() + result.stderr.toString();
  console.log(output);
  expect(result.exitCode, output).toBe(0);
}, 125_000);
