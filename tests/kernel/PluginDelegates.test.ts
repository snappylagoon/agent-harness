import { afterAll, describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";

import { AiErrorCode } from "@agent-harness/core/ErrorCodes";
import { PluginCapability, bootHarness } from "@agent-harness/kernel";


const project = mkdtempSync(join(tmpdir(), "kernel-delegates-"));
afterAll(() => rmSync(project, { recursive: true, force: true }));
const baseUrl = pathToFileURL(`${import.meta.dir}/`).href;
const refusals = ((globalThis as Record<string, unknown>)["delegatesRefusals"] ??= {}) as Record<string, string[]>;
const boot = (row: string, allow?: Record<string, string[]>) =>
  bootHarness({ plugins: [{ id: row, module: "./fixtures/DelegatesPlugin.ts" }], baseUrl, reload: { cacheDir: project }, ...(allow === undefined ? {} : { allow }) });

const DelegateOptions = PluginCapability.AssignmentOptions;
const all = (row: string) => [`plugin:${row}:plain`, `plugin:${row}:other:x`, `plugin:${row}:y`];
const denied = [AiErrorCode.CapabilityDenied, AiErrorCode.CapabilityDenied, AiErrorCode.CapabilityDenied];

describe("registerDelegateOptions", () => {
  test("with the grant the ids are forced to plugin:<row>:<id> and the owner is the row", async () => {
    const kernel = await boot("p", { p: [DelegateOptions] });
    const list = kernel.root.assignableAgents.list();
    expect(kernel.root.delegates.list()).toEqual(list);
    expect(kernel.snapshot().registries.assignableAgents).toEqual(kernel.snapshot().registries.delegates);
    expect(list.map((row) => row.id)).toEqual(all("p"));
    expect(list.map((row) => row.owner)).toEqual(["p", "p", "p"]);
    await kernel.dispose();
  }, 60_000);

  const grants: { name: string; row: string; allow: Record<string, string[]> | undefined; registered: string[]; codes: string[] | undefined }[] = [
    { name: "no grant", row: "n1", allow: undefined, registered: [], codes: denied },
    { name: "contribute_tools only", row: "n2", allow: { n2: [PluginCapability.ContributeTools] }, registered: [], codes: denied },
    { name: "turn_tools only", row: "n4", allow: { n4: [PluginCapability.TurnTools] }, registered: [], codes: denied },
    { name: "legacy delegate_options", row: "legacy", allow: { legacy: [PluginCapability.DelegateOptions] }, registered: all("legacy"), codes: undefined },
    { name: "assignment_options", row: "n3", allow: { n3: [DelegateOptions] }, registered: all("n3"), codes: undefined },
  ];
  for (const { name, row, allow, registered, codes } of grants) {
    test(`grant set: ${name}`, async () => {
      const kernel = await boot(row, allow);
      expect(kernel.root.delegates.ids()).toEqual(registered);
      expect(refusals[row]).toEqual(codes);
      await kernel.dispose();
    }, 60_000);
  }

  test("an unmount removes the entries", async () => {
    const kernel = await boot("p", { p: [DelegateOptions] });
    await kernel.unmount("p");
    expect(kernel.root.delegates.ids()).toEqual([]);
    await kernel.dispose();
  }, 60_000);
});
