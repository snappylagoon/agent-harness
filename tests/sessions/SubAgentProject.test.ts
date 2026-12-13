import { describe, expect, test } from "bun:test";

import { SessionTurnState, newProject, newSessionProject } from "@agent-harness/sessions/records/index";
import { ScriptedGenerator, answer, childrenOf, delegateAgent, escalationWorld, leadCalling } from "./ApprovalEscalationSupport";

describe("a delegate session of a project chat", () => {
  test.each([
    { parent: "bound to a project task folder", workspace: "fix-1" as string | null, bound: true },
    { parent: "bound to a project with no task folder", workspace: null, bound: true },
    { parent: "bound to no project", workspace: null, bound: false },
  ])("a parent $parent: the child inherits the same binding", async ({ workspace, bound }) => {
    const world = await escalationWorld({
      lead: leadCalling("helper"),
      delegates: () => [{ name: "helper", description: "helps.", agent: delegateAgent("helper", new ScriptedGenerator(answer("ok"))) }],
    });
    const project = newProject({ tenant: "default", name: "Shop", slug: "shop", rootPath: "/base/shop", ownerId: "ann" });
    if (bound) {
      await world.env.uow.projects.create(project);
      await world.env.uow.sessionProjects.bind(newSessionProject({ sessionId: world.rootId, projectId: project.id, workspace }));
      await world.env.uow.commit();
    }
    expect((await world.run()).turn.state).toBe(SessionTurnState.FinalAnswer);

    const child = (await childrenOf(world, world.rootId))[0]!;
    const row = await world.other.uow.sessionProjects.get(child.id);
    await world.other.uow.commit();
    expect(row === null ? null : { projectId: row.projectId, workspace: row.workspace }).toEqual(bound ? { projectId: project.id, workspace } : null);
  });
});
