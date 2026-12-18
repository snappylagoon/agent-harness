import { expect, test } from "bun:test";

import { sourceFiles } from "./SourceScan";

// The plugin audit trail has ONE writer: the host (`packages/host/src/PluginAudit.ts` and its callers in the host).
// A plugin must never write or read its own trail, and the kernel gate only calls the `onCapabilityDenied` hook it is given.

const PUBLISH = /\bEventType\.PluginAudit\b/g;
const IMPORT = /\bPluginAudit\b/g;
const HOME = "packages/host/src/PluginAudit.ts";

test("only the host publishes plugin.audit (the event-bus package only defines it)", () => {
  const strays = sourceFiles()
    .filter((file) => !file.path.startsWith("packages/host/src/") && !file.path.startsWith("packages/event-bus/src/") && [...file.code.matchAll(PUBLISH)].length > 0)
    .map((file) => file.path);
  expect(strays).toEqual([]);
}, 120_000);

test.each([
  ["a plugin package", (path: string) => path.startsWith("packages/plugin-")],
  ["the kernel capability ctx", (path: string) => path.endsWith("packages/kernel/src/CapabilityCtx.ts")],
])("%s does not name the audit", (_name, scope) => {
  const strays = sourceFiles()
    .filter((file) => scope(file.path) && ([...file.code.matchAll(IMPORT)].length > 0 || [...file.code.matchAll(PUBLISH)].length > 0))
    .map((file) => file.path);
  expect(strays).toEqual([]);
});

test("the audit module has no update and no delete", () => {
  const home = sourceFiles().find((file) => file.path === HOME);
  expect(home).toBeDefined();
  const exported = [...(home?.code ?? "").matchAll(/^\s+(update|delete|remove|clear|reset|edit)\w*\s*[(=<]/gim)].map((match) => match[0].trim());
  expect(exported).toEqual([]);
});
