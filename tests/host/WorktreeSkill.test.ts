import { expect, test } from "bun:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { bundledOptions } from "@agent-harness/api/Modules";
import { AiCallerSchema } from "@agent-harness/core";
import { createHost } from "@agent-harness/host";
import { WORKTREE_READ, WORKTREE_WRITE, WorktreeReadOp } from "@agent-harness/sessions";
import { quietChat } from "./QuietChat";

test("Agha loads the bundled desktop worktree tools when it loads the skill in a project", async () => {
  const config = await Bun.file(new URL("../../apps/agent-harness-api/resources/plugins.desktop.yaml", import.meta.url)).text();
  const { plugins } = Bun.YAML.parse(config) as { plugins: { id: string; module: string }[] };
  const worktrees = plugins.find(({ id }) => id === "tools-worktrees")!;
  const { modules } = bundledOptions();
  expect(modules[worktrees.module]).toBeDefined();
  const dir = await mkdtemp(join(tmpdir(), "agha-worktree-skill-"));
  try {
    const host = await createHost({
      modules,
      plugins: [
        { id: "storage", module: "@agent-harness/plugin-storage/Storage", options: { url: "libsql::memory:" } },
        { id: "fake", module: "@agent-harness/plugin-providers/Fake", options: { replies: [
          JSON.stringify({ tools: [], skills: [], reason: "Let the agent load the skill." }),
          { tools: [{ name: "skills", input: { op: "load", skill_name: "agha-worktrees" } }] },
          { tools: [{ name: WORKTREE_READ, input: { op: WorktreeReadOp.List } }] },
          "Done",
        ] } },
        { id: "own", module: "@agent-harness/plugin-harnesses/AgentHarness" },
        { id: "router", module: "@agent-harness/plugin-harnesses/Router" },
        { id: "skills-internal", module: "@agent-harness/plugin-skills/Internal" },
        { id: "agents-directory", module: "@agent-harness/plugin-agents/Directory", options: { shipped: true } },
        worktrees,
      ],
      projects: join(dir, "projects"),
      workspaceFolders: join(dir, "workspace-folders.json"),
      agent: { model: "fake:scripted" },
      embedding: "none",
      loops: { embedding: false, files: false, recovery: false, turns: false },
    });
    try {
      await quietChat(host);
      expect(host.kernel.root.tools.get(WORKTREE_READ)?.access).toBe("read");
      expect(host.kernel.root.tools.get(WORKTREE_WRITE)?.access).toBe("write");

      const caller = AiCallerSchema.parse({ id: "ann" });
      const { project } = await host.createProject({ caller, name: "Worktree tool check" });
      const { session } = await host.createSession({ caller, project: project.id });
      const { turn } = await host.generate({ caller, sessionId: session.id, message: "List worktrees." });
      const calls = await host.withEnv(({ uow }) => uow.toolCalls.ofTurn(turn.id));
      const skill = String(calls.find(({ call }) => call.name === "skills")?.call.result?.output);
      expect(skill.match(/Tools of this skill \(available\): ([^\r\n]+)/)?.[1]?.split(", ")).toEqual(expect.arrayContaining([WORKTREE_READ, WORKTREE_WRITE]));
      expect(String(calls.find(({ call }) => call.name === WORKTREE_READ)?.call.result?.output)).toContain("workspaces: []");
    } finally {
      await host.dispose();
    }
  } finally {
    await rm(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
  }
}, 20_000);
