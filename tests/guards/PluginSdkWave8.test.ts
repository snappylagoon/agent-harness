import { expect, test } from "bun:test";
import { join, resolve } from "node:path";
import * as host from "@agent-harness/plugin-sdk/Wave8Host";
import { sdkBuildInputProblems } from "../../scripts/PluginSdkIsolation";
import { resolveSdkRoot } from "../../scripts/PluginSdkPaths";

process.chdir(resolve(import.meta.dir, "../.."));
const WAVE8_HOST_SOURCE = join(resolveSdkRoot("plugin"), "src", "Wave8Host.ts");

test("host tool constructors fail closed before bootstrap and retain supplied identity", () => {
  expect(() => new host.AiToolUnion([])).toThrow("not configured");
  expect(() => new host.AiToolFiles("text", [])).toThrow("not configured");
  expect(() => host.configureWave8Host({} as never)).toThrow(TypeError);
  expect(() => new host.AiToolUnion([])).toThrow("not configured");
  const bindings = {
    HostedTool: class Hosted {}, AiToolUnion: class Union {}, AiToolFiles: class Files {},
  } as unknown as host.Wave8HostBindings;
  host.configureWave8Host(bindings);
  expect(host.HostedTool).toBe(bindings.HostedTool);
  expect(host.AiToolUnion).toBe(bindings.AiToolUnion);
  expect(host.AiToolFiles).toBe(bindings.AiToolFiles);
});

const hostKeys = ["HostedTool", "AiToolUnion", "AiToolFiles"] as const;
function constructors(): host.Wave8HostBindings {
  return {
    HostedTool: class { constructor() { throw new Error("must not construct during configuration"); } },
    AiToolUnion: (class {}).bind(null), AiToolFiles: class {},
  } as unknown as host.Wave8HostBindings;
}
function expectBindings(bindings: host.Wave8HostBindings): void {
  for (const key of hostKeys) expect(host[key]).toBe(bindings[key]);
}

test.each(hostKeys)("invalid %s leaves all previous constructors unchanged", key => {
  const previous = constructors();
  host.configureWave8Host(previous);
  const method = { method() {} }.method;
  for (const invalid of [undefined, null, {}, () => {}, async () => {}, function* () {}, method]) {
    const next = { ...constructors(), [key]: invalid };
    expect(() => host.configureWave8Host(next as never)).toThrow(TypeError);
    expectBindings(previous);
  }
});

test.each(hostKeys)("throwing %s getter leaves all previous constructors unchanged", key => {
  const previous = constructors();
  host.configureWave8Host(previous);
  const failure = new Error("getter failed");
  const next = Object.defineProperty(constructors(), key, { get() { throw failure; } });
  expect(() => host.configureWave8Host(next)).toThrow(failure);
  expectBindings(previous);
});

test("configuration captures getters once and preserves identity across bootstrap and replacement", () => {
  const next = constructors();
  const reads = { HostedTool: 0, AiToolUnion: 0, AiToolFiles: 0 };
  const input = Object.fromEntries(hostKeys.map(key => [key, undefined]));
  for (const key of hostKeys) Object.defineProperty(input, key, {
    get() { reads[key]++; return reads[key] === 1 ? next[key] : undefined; },
  });
  host.configureWave8Host(input as unknown as host.Wave8HostBindings);
  expect(reads).toEqual({ HostedTool: 1, AiToolUnion: 1, AiToolFiles: 1 });
  expectBindings(next);
  host.configureWave8Host(next);
  expectBindings(next);
  const replacement = constructors();
  host.configureWave8Host(replacement);
  expectBindings(replacement);
});

test.each(["browser-tools", "computer-tools", "dictation", "computer-use-dictation"].flatMap(name => [
  `packages/plugin-${name}/src/index.ts`,
  `plugins/${name}/src/index.ts`,
]))("SDK isolation rejects the %s implementation", path => {
  expect(sdkBuildInputProblems([path]).join("\n")).toContain("plugin implementation");
});

test("host bridge bundles with no runtime imports", async () => {
  const inputs: string[] = [];
  const result = await Bun.build({
    entrypoints: [WAVE8_HOST_SOURCE], target: "bun", format: "esm",
    plugins: [{ name: "wave8-host-inputs", setup(build) {
      build.onLoad({ filter: /./ }, args => { inputs.push(args.path); return undefined; });
    } }],
  });
  expect(result.success, result.logs.map(log => log.message).join("\n")).toBe(true);
  expect(inputs).toEqual([WAVE8_HOST_SOURCE]);
  expect(sdkBuildInputProblems(inputs)).toEqual([]);
});

test("standalone declarations compile all four Wave 8 consumers", () => {
  const result = Bun.spawnSync([process.execPath, resolve("scripts/PluginSdkWave8Check.ts"),
    process.env["PLUGIN_SDK_DEPENDENCIES"] ?? resolve("node_modules"),
    process.env["PLUGIN_SDK_ENGINE"] ?? process.cwd()], {
    cwd: process.cwd(), timeout: 120_000, stdout: "pipe", stderr: "pipe",
  });
  const output = result.stdout.toString() + result.stderr.toString();
  console.log(output);
  expect(result.exitCode, output).toBe(0);
}, 125_000);

test.each([
  "packages/host/src/browser/Relay.ts", "packages/host/src/computer/Port.ts",
  "packages/host/src/dictation/Port.ts", "node_modules/playwright-core/index.js",
  "node_modules/puppeteer/lib/index.js", "node_modules/@nut-tree/nut-js/index.js",
])("SDK isolation rejects device/browser runtime %s", path => {
  expect(sdkBuildInputProblems([path])).toHaveLength(1);
});
