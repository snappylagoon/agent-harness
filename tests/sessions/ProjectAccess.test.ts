import { afterEach, describe, expect, test } from "bun:test";

import { ProjectRole } from "@agent-harness/core";
import { AiCallerSchema } from "@agent-harness/core/Caller";
import { EventType } from "@agent-harness/event-bus";
import { ProjectTeam, SessionAction, type IAccessPolicy } from "@agent-harness/sessions/Access";
import { newProject, newProjectPerson, newSessionProject, newSessionType } from "@agent-harness/sessions/records/index";
import { deleteSession } from "@agent-harness/sessions/services/Sessions";
import { createSessionEnv, sessionAccess, type SessionEnv } from "@agent-harness/sessions/services/Support";
import { inLog, openTestStore, type TestStore } from "../event-bus/StoreSupport";
import { seedSession } from "../db/support";

const who = (id: string) => AiCallerSchema.parse({ id });
const OWNER = who("sam"); // owns the session
const PROJECT_OWNER = who("pat");
const EDITOR = who("ed");
const VIEWER = who("vi");
const OUTSIDER = who("out");

const stores: TestStore[] = [];
afterEach(async () => {
  for (const store of stores.splice(0)) await store.close();
});

/** A store with a project (owned by `pat`, with an editor and a viewer), a session bound to it and one that is not, and the env. */
async function world(policy: (roles: ReadonlyMap<string, ProjectRole>) => IAccessPolicy = (roles) => new ProjectTeam(null, () => roles)) {
  const store = await openTestStore();
  stores.push(store);
  const uow = await store.storage.unitOfWork();
  const project = newProject({ tenant: "default", name: "P", slug: "p", rootPath: "/p", ownerId: PROJECT_OWNER.id });
  await uow.projects.create(project);
  await uow.projectPeople.add(newProjectPerson({ projectId: project.id, person: EDITOR.id, role: ProjectRole.Editor }));
  await uow.projectPeople.add(newProjectPerson({ projectId: project.id, person: VIEWER.id, role: ProjectRole.Viewer }));
  const bound = (await seedSession(uow, { ownerId: OWNER.id })).session;
  await uow.sessionProjects.bind(newSessionProject({ sessionId: bound.id, projectId: project.id }));
  const unbound = (await seedSession(uow, { ownerId: OWNER.id })).session;
  await uow.commit();
  const roles = new Map([[project.id, ProjectRole.Viewer]]);
  const env: SessionEnv = createSessionEnv({ uow, access: policy(roles) });
  return { store, uow, env, project, bound, unbound };
}

describe("project roles on a session", () => {
  const view = SessionAction.View;
  const run = SessionAction.Run;
  const admin = SessionAction.Admin;
  const table: readonly (readonly [string, typeof OWNER, "bound" | "unbound", SessionAction, boolean])[] = [
    ["session owner views", OWNER, "bound", view, true],
    ["session owner admins", OWNER, "bound", admin, true],
    ["project owner views", PROJECT_OWNER, "bound", view, true],
    ["project owner runs", PROJECT_OWNER, "bound", run, true],
    ["project owner admins", PROJECT_OWNER, "bound", admin, true],
    ["editor views", EDITOR, "bound", view, true],
    ["editor runs", EDITOR, "bound", run, true],
    ["editor does not admin", EDITOR, "bound", admin, false],
    ["viewer views", VIEWER, "bound", view, true],
    ["viewer does not run", VIEWER, "bound", run, false],
    ["viewer does not admin", VIEWER, "bound", admin, false],
    ["outsider does not view", OUTSIDER, "bound", view, false],
    ["editor does not view an unbound session", EDITOR, "unbound", view, false],
    ["project owner does not view an unbound session", PROJECT_OWNER, "unbound", view, false],
    ["session owner views an unbound session", OWNER, "unbound", view, true],
  ];
  test.each(table)("access decision table: role x action x bound/unbound: %s", async (_name, caller, binding, action, expected) => {
    const w = await world();
    expect(await sessionAccess(w.env, caller, binding === "bound" ? w.bound : w.unbound, action)).toBe(expected);
  });

  test("the default policy ignores project roles", async () => {
    const w = await world(() => createSessionEnv({ uow: undefined as never }).access);
    expect(await sessionAccess(w.env, EDITOR, w.bound, view)).toBe(false);
  });

  test("the listing never returns what canView refuses", async () => {
    const w = await world((roles) => new ProjectTeam(null, () => roles));
    for (const caller of [OWNER, PROJECT_OWNER, EDITOR, VIEWER, OUTSIDER]) {
      const roles = new Map<string, ProjectRole>();
      if (caller !== OUTSIDER && caller !== OWNER) roles.set(w.project.id, caller === PROJECT_OWNER ? ProjectRole.Owner : ProjectRole.Viewer);
      const policy = new ProjectTeam(null, () => roles);
      const env = { ...w.env, access: policy };
      const listed = new Set((await w.uow.sessions.list({ visible: policy.visibility(caller), limit: 100 })).map((s) => s.id));
      for (const session of [w.bound, w.unbound]) {
        expect(listed.has(session.id)).toBe(await sessionAccess(env, caller, session, view));
      }
    }
  });

  test("a sub-agent session follows its root", async () => {
    const w = await world();
    await w.uow.sessionTypes.add(newSessionType({ code: "subagent", name: "Sub-agent" }));
    const child = (await seedSession(w.uow, { sessionType: "subagent", ownerId: "agent-owner", parentSessionId: w.bound.id })).session;
    await w.uow.commit();
    expect(await sessionAccess(w.env, EDITOR, child, view)).toBe(true);
    expect(await sessionAccess(w.env, OUTSIDER, child, view)).toBe(false);
  });

  test("the tombstone of a bound session carries project_id, an unbound one does not", async () => {
    const w = await world();
    await deleteSession(w.env, { caller: OWNER, sessionId: w.bound.id });
    await deleteSession(w.env, { caller: OWNER, sessionId: w.unbound.id });
    await w.uow.commit();
    const tombstones = (await inLog(w.store.storage, (log) => log.read(0, 100))).filter((event) => event.type === EventType.SessionDeleted);
    const byId = new Map(tombstones.map((event) => [event.data["session_id"], event.data]));
    expect(byId.get(w.bound.id)).toMatchObject({ owner_id: OWNER.id, project_id: w.project.id });
    expect(byId.get(w.unbound.id)).not.toHaveProperty("project_id");
  });
});
