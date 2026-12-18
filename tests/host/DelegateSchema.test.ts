import { afterAll, describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";

import { parseAgentYaml } from "@agent-harness/core";
import { delegateSchemaOf } from "@agent-harness/agent/Delegates";
import { catalogDelegates, createHost } from "@agent-harness/host";
import { catalogDelegateName } from "@agent-harness/host/BoundAgent";
import { PluginCapability, bootHarness } from "@agent-harness/kernel";

import { pluginDelegateOptions } from "../../packages/host/src/PluginDelegates";

// The delegate tool the model is offered: the bundled issue-gate plugin adds `issue` and `task_folder` only in a project chat, and only with the delegate_options grant.

const dir = mkdtempSync(join(tmpdir(), "host-delegate-schema-"));
afterAll(() => rmSync(dir, { recursive: true, force: true }));

const GATE = "@agent-harness/plugin-issue-gate/IssueGate";
const baseUrl = pathToFileURL(`${import.meta.dir}/`).href;
const IN_PROJECT = { sessionId: "s1", projectId: "p1", leadId: "orchestrator" };
const NO_PROJECT = { ...IN_PROJECT, projectId: null };
const BOTH = [PluginCapability.HooksGate, PluginCapability.DelegateOptions];

/** The argument names of the `reviewer` delegate tool for a chat scope and a grant. */
async function argumentsOf(scope: typeof IN_PROJECT | typeof NO_PROJECT, grant: string[]): Promise<string[]> {
  const host = await createHost({
    plugins: [
      { id: "storage", module: "@agent-harness/plugin-storage/Storage", options: { url: `libsql:${dir.replaceAll("\\", "/")}/host.db` } },
      { id: "fake", module: "@agent-harness/plugin-providers/Fake", options: { replies: ["ok"] } },
      { id: "own", module: "@agent-harness/plugin-harnesses/AgentHarness" },
      { id: "router", module: "@agent-harness/plugin-harnesses/Router" },
    ] as never,
    projects: join(dir, "projects"),
    workspaceFolders: join(dir, "state", "workspace-folders.json"),
    agent: { model: "fake:scripted" },
    embedding: "none",
    loops: { embedding: false, files: false, recovery: false, turns: false } as never,
  });
  const kernel = await bootHarness({ plugins: [{ id: "gate", module: GATE }], baseUrl, reload: { cacheDir: dir }, allow: { gate: grant } });
  try {
    const parsed = parseAgentYaml("version: 1\nagent: reviewer\ndescription: Reviews\ninstructions: REVIEW\n");
    if (!parsed.ok) {
      throw new Error(JSON.stringify(parsed.errors));
    }
    host.kernel.root.agents.register("reviewer", { definition: parsed.definition, revision: parsed.revision, origin: "user", canEdit: true, path: "reviewer.agent.yaml", requires: { skills: [], mcp: [], tools: [] } }, host.kernel.root);
    const optionsOf = await pluginDelegateOptions(kernel, ["reviewer"], scope);
    const lead = { id: "orchestrator", delegates: ["reviewer"] };
    const made = catalogDelegates(host.kernel.root, {} as never, new Set(), lead, undefined, optionsOf);
    const tool = made.find((one) => one.name === catalogDelegateName("reviewer"));
    return Object.keys(delegateSchemaOf(tool!).properties);
  } finally {
    await kernel.dispose();
    await host.dispose();
  }
}

describe("the delegate tool schema", () => {
  test.each([
    ["a project chat", IN_PROJECT, true],
    ["a chat with no project", NO_PROJECT, false],
  ] as const)("granted: %s", async (_name, scope, has) => {
    const names = await argumentsOf(scope, BOTH);
    expect(names.includes("issue")).toBe(has);
    expect(names.includes("task_folder")).toBe(has);
  }, 60_000);

  test("without the delegate_options grant a project chat gets neither argument", async () => {
    const names = await argumentsOf(IN_PROJECT, [PluginCapability.HooksGate]);
    expect(names).not.toContain("issue");
    expect(names).not.toContain("task_folder");
  }, 60_000);
});
