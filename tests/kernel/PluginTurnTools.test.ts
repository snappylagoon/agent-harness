import { afterAll, describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";

import { AiErrorCode } from "@agent-harness/core/ErrorCodes";
import { PluginCapability, bootHarness } from "@agent-harness/kernel";

// registerTurnTools: the id is `plugin:<row>:<id>`, the `turn_tools` grant is needed (default closed), an unmount removes the entries.

const project = mkdtempSync(join(tmpdir(), "kernel-turntools-"));
afterAll(() => rmSync(project, { recursive: true, force: true }));
const baseUrl = pathToFileURL(`${import.meta.dir}/`).href;
const refusals = ((globalThis as Record<string, unknown>)["turnToolsRefusals"] ??= {}) as Record<string, string[]>;
const boot = (row: string, allow?: Record<string, string[]>) =>
  bootHarness({ plugins: [{ id: row, module: "./fixtures/TurnToolsPlugin.ts" }], baseUrl, reload: { cacheDir: project }, ...(allow === undefined ? {} : { allow }) });

const TurnTools = PluginCapability.TurnTools;
const all = (row: string) => [`plugin:${row}:plain`, `plugin:${row}:other:x`, `plugin:${row}:y`];
const denied = [AiErrorCode.CapabilityDenied, AiErrorCode.CapabilityDenied, AiErrorCode.CapabilityDenied];

describe("registerTurnTools", () => {
  test("with the grant the ids are forced to plugin:<row>:<id> and the owner is the row", async () => {
    const kernel = await boot("p", { p: [TurnTools] });
    const list = kernel.root.turnTools.list();
    expect(list.map((row) => row.id)).toEqual(all("p"));
    expect(list.map((row) => row.owner)).toEqual(["p", "p", "p"]);
    await kernel.dispose();
  }, 60_000);

  const grants: { name: string; row: string; allow: Record<string, string[]> | undefined; registered: string[]; codes: string[] | undefined }[] = [
    { name: "no grant", row: "n1", allow: undefined, registered: [], codes: denied },
    { name: "contribute_tools only", row: "n2", allow: { n2: [PluginCapability.ContributeTools] }, registered: [], codes: denied },
    { name: "turn_tools", row: "n3", allow: { n3: [TurnTools] }, registered: all("n3"), codes: undefined },
  ];
  for (const { name, row, allow, registered, codes } of grants) {
    test(`grant set: ${name}`, async () => {
      const kernel = await boot(row, allow);
      expect(kernel.root.turnTools.ids()).toEqual(registered);
      expect(refusals[row]).toEqual(codes);
      await kernel.dispose();
    }, 60_000);
  }

  test("an unmount removes the entries", async () => {
    const kernel = await boot("p", { p: [TurnTools] });
    await kernel.unmount("p");
    expect(kernel.root.turnTools.ids()).toEqual([]);
    await kernel.dispose();
  }, 60_000);
});
