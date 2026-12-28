import { expect, test } from "bun:test";

import { isPluginFolder, pluginFolders, workspaceOfFile } from "./Imports";
import { sourceFiles } from "./SourceScan";


const isPluginSource = (path: string): boolean => {
  const owner = workspaceOfFile(path);
  return owner !== undefined && isPluginFolder(owner);
};
const TYPES = "packages/event-bus/src/Types.ts";
const SOURCE_HOMES = [TYPES, "packages/host/src/PluginEvents.ts", "packages/event-bus/src/index.ts", "packages/host/src/methods/Events.ts"];
const PREFIX_HOMES = [TYPES, "packages/kernel/src/PluginEvents.ts"];

test("no plugin source imports a bus type: the host events service is the only path", () => {
  const BUS_IMPORT = /import\s+(?:type\s+)?\{[^}]*\b(?:Bus|StoredBus|MemoryBus)\b[^}]*\}\s+from\s+"@[\w-]+\/(?:event-bus|storage)(?:\/[^"]*)?"/;
  const strays = sourceFiles().filter((file) => isPluginSource(file.path) && BUS_IMPORT.test(file.code)).map((file) => file.path);
  expect(strays, "a plugin must call ctx.pluginEvents, never a bus: the service checks the capability and stamps the event").toEqual([]);
});

test("the plugin source filter covers every plugin package in either layout", () => {
  const scanned = new Set(sourceFiles().filter((file) => isPluginSource(file.path)).map((file) => workspaceOfFile(file.path)!));
  for (const pkg of pluginFolders()) {
    expect(scanned.has(pkg), `${pkg} has no source scanned by the events guard`).toBe(true);
  }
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
