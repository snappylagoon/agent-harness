import { describe, expect, test } from "bun:test";

import type { AiDelegate } from "@agent-harness/agent/Delegates";
import { AiErrorCode } from "@agent-harness/core";
import { SessionRefused } from "@agent-harness/sessions/Errors";
import { newSessionProject } from "@agent-harness/sessions/records/index";
import { generate } from "@agent-harness/sessions/services/SessionGeneration";
import { listJobs } from "@agent-harness/sessions/services/SessionJobs";
import type { ITaskFolderMaker } from "@agent-harness/sessions/services/TaskFolderMaker";
import { ScriptedGenerator, ann, answer, childrenOfLead, delegateAgent, subAgentWorld, toolCall, until } from "./SubAgentSupport";

// A delegate with `taskFolder: optional` may be called with `task_folder`: the host's seam makes the folder before the child exists,
// and the child works in it. A folder that cannot be made starts nothing.

const PROJECT = "project-1";

const builder = (background: boolean): AiDelegate => ({
  name: "builder",
  description: "Builds.",
  taskFolder: "optional",
  ...(background ? { background: true } : {}),
  agent: delegateAgent("builder", new ScriptedGenerator(answer("built"))),
});

type Made = { readonly projectId: string; readonly name: string; readonly parent: string };

/** A world whose lead chat is in `PROJECT`, in the folder `lead-folder`, and whose seam records what it was asked. */
async function world(background: boolean, input: Record<string, unknown>, maker: (made: Made[]) => ITaskFolderMaker | null) {
  const lead = new ScriptedGenerator(toolCall("builder", { id: "t1", input: { task: "build", ...input } }), answer("asked"));
  const w = await subAgentWorld([], () => [builder(background)], { lead });
  await w.uow.sessionProjects.bind(newSessionProject({ sessionId: w.session.id, projectId: PROJECT, workspace: "lead-folder" }));
  const made: Made[] = [];
  const env = { ...w.env, taskFolders: maker(made) };
  const out = await generate(env, { caller: ann, sessionId: w.session.id, message: "go" });
  await w.uow.commit();
  const results = (await w.uow.toolCalls.ofTurn(out.turn.id)).map((row) => JSON.stringify(row.call.result));
  return { w, env, made, results };
}

const recorder =
  (fail: Error | null) =>
  (made: Made[]): ITaskFolderMaker => ({
    create: async (_caller, projectId, name, parent) => {
      if (fail !== null) throw fail;
      made.push({ projectId, name, parent });
      return { name };
    },
  });

describe("a delegate's task_folder", () => {
  test.each([true, false])("makes the folder first and binds the child to it (background %p)", async (background) => {
    const { w, env, made } = await world(background, { task_folder: "feat-x" }, recorder(null));
    expect(made).toEqual([{ projectId: PROJECT, name: "feat-x", parent: w.session.id }]);
    const child = (await childrenOfLead(w))[0]!;
    expect(await w.uow.sessionProjects.get(child.id)).toMatchObject({ projectId: PROJECT, workspace: "feat-x" });
    if (background) {
      await until(async () => (await listJobs(env, { caller: ann, sessionId: w.session.id }))[0]?.state === "succeeded", 30_000);
    }
  });

  test("left out, the child works in the lead's folder and no folder is made", async () => {
    const { w, made } = await world(false, {}, recorder(null));
    expect(made).toEqual([]);
    const child = (await childrenOfLead(w))[0]!;
    expect(await w.uow.sessionProjects.get(child.id)).toMatchObject({ projectId: PROJECT, workspace: "lead-folder" });
  });

  test.each([
    ["a folder that cannot be made", recorder(new SessionRefused(AiErrorCode.WorkspaceNameInvalid, "bad name")), AiErrorCode.WorkspaceNameInvalid],
    ["a seam that fails without a code", recorder(new Error("disk full")), AiErrorCode.Failed],
    ["no seam", () => null, AiErrorCode.Failed],
  ] as const)("%s fails the call with its code and starts nothing, in the foreground and as a job", async (_name, maker, code) => {
    for (const background of [false, true]) {
      const { w, env, results } = await world(background, { task_folder: "feat-x" }, maker);
      expect(results.filter((text) => text.includes(code))).toHaveLength(1);
      expect(results.some((text) => text.includes("Started job"))).toBe(false);
      expect(await childrenOfLead(w)).toHaveLength(0);
      expect(await listJobs(env, { caller: ann, sessionId: w.session.id })).toHaveLength(0);
    }
  });

  test("a lead chat outside a project is refused", async () => {
    const lead = new ScriptedGenerator(toolCall("builder", { id: "t1", input: { task: "build", task_folder: "feat-x" } }), answer("asked"));
    const w = await subAgentWorld([], () => [builder(false)], { lead });
    const out = await generate({ ...w.env, taskFolders: recorder(null)([]) }, { caller: ann, sessionId: w.session.id, message: "go" });
    await w.uow.commit();
    const results = (await w.uow.toolCalls.ofTurn(out.turn.id)).map((row) => JSON.stringify(row.call.result));
    expect(results[0]).toContain(AiErrorCode.InvalidInput);
    expect(await childrenOfLead(w)).toHaveLength(0);
  });

  test("task_folder creation runs after the lead turn commits its read transaction (no held lease)", async () => {
    const lead = new ScriptedGenerator(toolCall("builder", { id: "t1", input: { task: "build", task_folder: "feat-lease" } }), answer("asked"));
    const w = await subAgentWorld([], () => [builder(true)], { lead });
    await w.uow.sessionProjects.bind(newSessionProject({ sessionId: w.session.id, projectId: PROJECT, workspace: "lead-folder" }));
    await w.uow.commit();
    // Simulate SQLite single-connection lease tracking: any read on `sessionProjects` holds the lease until `commit()`/`rollback()`.
    let leaseHeld = false;
    const origGet = w.uow.sessionProjects.get.bind(w.uow.sessionProjects);
    const origCommit = w.uow.commit.bind(w.uow);
    w.uow.sessionProjects.get = async (...args) => {
      leaseHeld = true;
      return await origGet(...args);
    };
    w.uow.commit = async () => {
      await origCommit();
      leaseHeld = false;
    };
    let heldDuringCreate: boolean | null = null;
    const env = {
      ...w.env,
      taskFolders: {
        create: async (_caller: unknown, _projectId: string, name: string) => {
          heldDuringCreate = leaseHeld;
          if (heldDuringCreate) {
            throw new Error('unit "host.withEnv" asked for the connection lease while "turn.execute" holds it in the same flow');
          }
          return { name };
        },
      },
    };
    const out = await generate(env, { caller: ann, sessionId: w.session.id, message: "go" });
    await w.uow.commit();
    expect(heldDuringCreate).toBe(false);
    const child = (await childrenOfLead(w))[0]!;
    expect(await w.uow.sessionProjects.get(child.id)).toMatchObject({ projectId: PROJECT, workspace: "feat-lease" });
    await until(async () => (await listJobs(env, { caller: ann, sessionId: w.session.id }))[0]?.state === "succeeded", 30_000);
    expect(out.turn.state).toBe("final_answer");
  });
});
