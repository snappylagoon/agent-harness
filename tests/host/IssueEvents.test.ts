import { expect, test } from "bun:test";
import { EventType } from "@agent-harness/event-bus";
import type { BusEvent } from "@agent-harness/event-bus";
import { ProjectRole } from "@agent-harness/core";
import { newProject, newProjectPerson } from "@agent-harness/sessions";
import { OwnerOnly } from "@agent-harness/sessions/Access";
import { mayReceive } from "@agent-harness/host/methods/Events";
import type { OpsHost } from "@agent-harness/host/methods/Context";

const project = newProject({ id: "project", ownerId: "ann", tenant: "default", name: "Synthetic", slug: "synthetic", rootPath: "/synthetic" });
const fact = (projectId: string): BusEvent => ({
  seq: 1,
  id: "synthetic",
  type: EventType.IssueUpdated,
  source: "host",
  subject: "issue",
  time: new Date(0).toISOString(),
  data: { issue_id: "issue", project_id: projectId, tenant: "default", number: 1, kind: "updated" },
});
const host = (people: ReturnType<typeof newProjectPerson>[]): OpsHost =>
  ({
    tenant: "default",
    withEnv: async (run: (env: unknown) => unknown) =>
      run({ access: new OwnerOnly("default"), uow: { projects: { get: async (_t: string, id: string) => (id === project.id ? project : null) }, projectPeople: { list: async () => people } } }),
  }) as unknown as OpsHost;

test.each([
  ["the owner", "ann", [], true],
  ["a project viewer", "bob", [newProjectPerson({ projectId: project.id, person: "bob", role: ProjectRole.Viewer })], true],
  ["a non-member", "eve", [newProjectPerson({ projectId: project.id, person: "bob", role: ProjectRole.Viewer })], false],
  ["a person whose membership was deleted", "bob", [], false],
] as const)("an issue event reaches %s (%s)", async (_name, id, people, visible) => {
  expect(await mayReceive(host([...people]), { id } as never, fact(project.id))).toBe(visible);
});

test("an issue event of a project that is gone reaches nobody", async () => {
  expect(await mayReceive(host([]), { id: "ann" } as never, fact("gone"))).toBe(false);
});
