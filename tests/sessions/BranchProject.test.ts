import { describe, expect, test } from "bun:test";

import { AiCallerSchema } from "@agent-harness/core/Caller";
import { AiRole } from "@agent-harness/core/Messages";
import { newProject, newSessionProject } from "@agent-harness/sessions/records/index";
import { branchFromMessage } from "@agent-harness/sessions/services/SessionBranching";
import { generate } from "@agent-harness/sessions/services/SessionGeneration";
import { createSessionEnv } from "@agent-harness/sessions/services/Support";
import { ScriptedGenerator, answer } from "../agent/EngineSupport";
import { fresh, seedSession } from "../db/support";
import { sourceOf } from "./ServicesCSupport";

const ann = AiCallerSchema.parse({ id: "ann" });

async function branched(binding: { owner: string; workspace: string | null } | null) {
  const made = fresh();
  const seeded = await seedSession(made.uow, { ownerId: "ann", tenant: "acme" });
  const project = newProject({ tenant: "acme", name: "P", slug: "p", rootPath: "/p", ownerId: binding?.owner ?? "ann" });
  await made.uow.projects.create(project);
  if (binding !== null) {
    await made.uow.sessionProjects.bind(newSessionProject({ sessionId: seeded.session.id, projectId: project.id, workspace: binding.workspace }));
  }
  await made.uow.commit();
  const env = createSessionEnv({ uow: made.uow, clock: made.clock, agents: sourceOf(new ScriptedGenerator(answer("one")), { clock: made.clock }), heartbeatSeconds: 0 });
  await generate(env, { caller: ann, sessionId: seeded.session.id, message: "a" });
  const [turn] = await made.uow.turns.onTimeline(seeded.timeline.id);
  const reply = (await made.uow.messages.ofTurns([turn!.id])).find((row) => row.message.role === AiRole.ASSISTANT)!;
  const branch = await branchFromMessage(env, { caller: ann, sessionId: seeded.session.id, messageId: reply.message.id! });
  return { project, binding: await made.uow.sessionProjects.get(branch.session.id) };
}

describe("a branch from a message stays in the source's project", () => {
  test.each([
    ["in a project", { owner: "ann", workspace: null }],
    ["in a task folder of a project", { owner: "ann", workspace: "feat-x" }],
  ])("source %s", async (_name, source) => {
    const made = await branched(source);
    expect(made.binding).toMatchObject({ projectId: made.project.id, workspace: source.workspace });
  });

  test("a source outside any project gives a branch outside any project", async () => {
    expect((await branched(null)).binding).toBeNull();
  });
});
