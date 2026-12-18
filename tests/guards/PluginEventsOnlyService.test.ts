import { expect, test } from "bun:test";

import { sourceFiles } from "./SourceScan";

// A plugin reaches the event bus through the host events service only (docs/PLUGIN_CAPABILITIES.md, Events). Three rules keep it so.

const PLUGIN_SOURCE = /^packages\/plugin-[^/]+\/src\//;
const TYPES = "packages/event-bus/src/Types.ts";
// The barrel re-exports the helper and Events.ts only READS the source (to tell a plugin event from a host one): neither mints it.
const SOURCE_HOMES = [TYPES, "packages/host/src/PluginEvents.ts", "packages/event-bus/src/index.ts", "packages/host/src/methods/Events.ts"];
// The kernel may not import event-bus, so its publish gate keeps its own spelling of the prefix.
const PREFIX_HOMES = [TYPES, "packages/kernel/src/PluginEvents.ts"];

test("no plugin source imports a bus type: the host events service is the only path", () => {
  const BUS_IMPORT = /import\s+(?:type\s+)?\{[^}]*\b(?:Bus|StoredBus|MemoryBus)\b[^}]*\}\s+from\s+"@agent-harness\/(?:event-bus|storage)(?:\/[^"]*)?"/;
  const strays = sourceFiles().filter((file) => PLUGIN_SOURCE.test(file.path) && BUS_IMPORT.test(file.code)).map((file) => file.path);
  expect(strays, "a plugin must call ctx.pluginEvents, never a bus: the service checks the capability and stamps the event").toEqual([]);
});

test("only the host events service mints a plugin-source event", () => {
  const MINT = /\bpluginEventSource\b|\bsource\s*:\s*[`"']plugin:/;
  const strays = sourceFiles().filter((file) => !SOURCE_HOMES.includes(file.path) && MINT.test(file.code)).map((file) => file.path);
  expect(strays, "the source `plugin:<id>` is stamped by packages/host/src/PluginEvents.ts alone, so a plugin cannot spoof another").toEqual([]);
});

test("the plugin. event prefix is built by the helpers of event-bus Types.ts", () => {
  const PREFIX = /[`"']plugin\.(?:\$\{|<)/;
  const strays = sourceFiles().filter((file) => !PREFIX_HOMES.includes(file.path) && PREFIX.test(file.code)).map((file) => file.path);
  expect(strays, "build the type with pluginEventPrefix or pluginDataEventType (event-bus Types.ts), not a literal").toEqual([]);
});
