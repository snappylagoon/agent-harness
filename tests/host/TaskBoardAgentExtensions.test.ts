import { afterEach, describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { AgentRole, ISSUE_READ, ISSUE_REVIEW, ISSUE_WRITE } from "@agent-harness/core";
import { createHost, missingOf, overlayOf, toolsOfOverlay } from "@agent-harness/host";
import type { IHost } from "@agent-harness/host";
import type { SessionAgent } from "@agent-harness/sessions";

const hosts: IHost[] = [];
const dirs: string[] = [];

afterEach(async () => {
  await Promise.all(hosts.splice(0).map((host) => host.dispose()));
  for (const dir of dirs.splice(0)) {
    try {
      rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
    } catch {
      // temp cleanup best-effort on Windows
    }
  }
});

async function openHost() {
  const dir = mkdtempSync(join(tmpdir(), "tb-agent-ext-"));
  dirs.push(dir);
  const host = await createHost({
    plugins: [
      { id: "storage", module: "@agent-harness/plugin-storage/Storage", options: { url: `libsql:${dir.replaceAll("\\", "/")}/h.db` } },
      { id: "fake", module: "@agent-harness/plugin-providers/Fake", options: { replies: [] } },
      { id: "own", module: "@agent-harness/plugin-harnesses/AgentHarness" },
      { id: "router", module: "@agent-harness/plugin-harnesses/Router" },
      { id: "task-board", module: "@agent-harness/plugin-task-board/TaskBoard" },
    ] as never,
    projects: join(dir, "projects"),
    workspaceFolders: join(dir, "state", "workspace-folders.json"),
    agent: { model: "fake:scripted" },
    embedding: "none",
    loops: { embedding: false, files: false, recovery: false, turns: false } as never,
  });
  hosts.push(host);
  return host;
}

function bindingFor(agentId: string, enabledTools: readonly string[] = []): SessionAgent {
  return {
    id: `bind-${agentId}`,
    sessionId: "ses-1",
    agentId,
    agentRevision: "rev-1",
    role: AgentRole.Primary,
    definitionSnapshot: {
      definition: {
        version: 1,
        agent: agentId,
        description: agentId,
        tools: { enabled: [...enabledTools] },
      },
      instructions: `Base instructions for ${agentId}.`,
    },
    boundAt: new Date(),
    boundBy: "ann",
    unboundAt: null,
  } as unknown as SessionAgent;
}

describe("Task Board agent-scoped instructions and optional tools", () => {
  test.each([
    ["orchestrator", [ISSUE_READ, ISSUE_WRITE], "issue_write (create) before delegation"],
    ["builder", [ISSUE_READ, ISSUE_WRITE], "move it to in_progress"],
    ["core-builder", [ISSUE_WRITE], "move it to in_progress"],
    ["reviewer", [ISSUE_READ, ISSUE_REVIEW], "call issue_review exactly once"],
  ])("%s receives task instructions and tools only while task-board is enabled", async (agentId, expectedTools, snippet) => {
    const host = await openHost();
    const binding = bindingFor(agentId);

    const on = overlayOf(host.kernel.root, binding);
    expect(on.instructions).toContain(snippet);
    expect(on.extraTools).toEqual(expectedTools);
    expect(toolsOfOverlay(host.kernel.root, on, ["bash"])).toEqual(expect.arrayContaining(["bash", ...expectedTools]));

    await host.kernel.replace("task-board", { enabled: false });

    const off = overlayOf(host.kernel.root, binding);
    expect(off.instructions).not.toContain(snippet);
    expect(off.extraTools).toEqual([]);
    expect(toolsOfOverlay(host.kernel.root, off, ["bash"])).toEqual(["bash"]);
  });

  test("legacy session snapshots naming issue_* tools stay valid when task-board is disabled", async () => {
    const host = await openHost();
    await host.kernel.replace("task-board", { enabled: false });
    const legacy = bindingFor("orchestrator", [ISSUE_READ, ISSUE_WRITE]);
    expect(missingOf(host.kernel.root, legacy.definitionSnapshot.definition).tools).toEqual([]);
    expect(() => overlayOf(host.kernel.root, legacy)).not.toThrow();
  });
});
