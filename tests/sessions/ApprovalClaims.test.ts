import { afterEach, describe, expect, test } from "bun:test";

import { AiErrorCode, ProjectRole } from "@agent-harness/core";
import { AiCallerSchema } from "@agent-harness/core/Caller";
import { ManualClock } from "@agent-harness/core/Clock";
import { EventType } from "@agent-harness/event-bus";
import { ProjectTeam } from "@agent-harness/sessions/Access";
import { newProject, newProjectPerson, newSessionApprovalAsk, newSessionProject } from "@agent-harness/sessions/records/index";
import { answerApproval } from "@agent-harness/sessions/services/SessionApprovals";
import { claimApproval, eligibleApprovers, listApprovalInbox, releaseApproval } from "@agent-harness/sessions/services/SessionApprovalClaims";
import { createSessionEnv } from "@agent-harness/sessions/services/Support";
import { openTestStore, type TestStore } from "../event-bus/StoreSupport";
import { seedSession, START } from "../db/support";

const who = (id: string) => AiCallerSchema.parse({ id });
const OWNER = who("sam");
const PROJECT_OWNER = who("pat");
const EDITOR = who("ed");
const VIEWER = who("vi");
const STRANGER = who("out");

const stores: TestStore[] = [];
afterEach(async () => {
  for (const store of stores.splice(0)) await store.close();
});

/** A project (owner pat, an editor, a viewer) with a session owned by sam bound to it, one pending ask on it, and an injected clock. */
async function world() {
  const store = await openTestStore();
  stores.push(store);
  const uow = await store.storage.unitOfWork();
  const project = newProject({ tenant: "default", name: "P", slug: "p", rootPath: "/p", ownerId: PROJECT_OWNER.id });
  await uow.projects.create(project);
  await uow.projectPeople.add(newProjectPerson({ projectId: project.id, person: EDITOR.id, role: ProjectRole.Editor }));
  await uow.projectPeople.add(newProjectPerson({ projectId: project.id, person: VIEWER.id, role: ProjectRole.Viewer }));
  const root = (await seedSession(uow, { ownerId: OWNER.id })).session;
  await uow.sessionProjects.bind(newSessionProject({ sessionId: root.id, projectId: project.id }));
  const ask = newSessionApprovalAsk({ askId: "k", rootSessionId: root.id, raisedSessionId: root.id, raisedTurnId: "t", path: [root.id], tool: "bash", createdAt: START });
  await uow.approvalAsks.add(ask);
  await uow.commit();
  const clock = new ManualClock(START);
  const env = createSessionEnv({ uow, clock, access: new ProjectTeam(null, () => new Map()) });
  return { env, clock, root, ask };
}

describe("approval claims", () => {
  // each step: who does what, then what the inbox shows (claimedBy) or the error code
  const steps: readonly (readonly [string, "claim" | "release", typeof OWNER, number, string | null])[] = [
    ["a claim on a free ask", "claim", OWNER, 0, null],
    ["the same person refreshes", "claim", OWNER, 100, null],
    ["another person is refused before expiry", "claim", EDITOR, 200, AiErrorCode.ApprovalClaimed],
    ["another person cannot release it", "release", EDITOR, 200, AiErrorCode.ApprovalClaimed],
    ["an expired claim can be taken", "claim", EDITOR, 1000, null],
    ["the claimant releases", "release", EDITOR, 1000, null],
  ];
  test("the claim state table", async () => {
    const w = await world();
    let elapsed = 0;
    for (const [name, op, caller, atSeconds, refused] of steps) {
      w.clock.advance(atSeconds - elapsed);
      elapsed = atSeconds;
      const run = op === "claim" ? claimApproval(w.env, { caller, approvalId: w.ask.id }) : releaseApproval(w.env, { caller, approvalId: w.ask.id });
      if (refused === null) {
        await run;
      } else {
        await expect(run, name).rejects.toMatchObject({ code: refused });
      }
    }
    const [item] = (await listApprovalInbox(w.env, { caller: OWNER })).items;
    expect(item?.claimedBy).toBeNull();
  });

  test("a live claim shows in the inbox with its expiry", async () => {
    const w = await world();
    const claimed = await claimApproval(w.env, { caller: OWNER, approvalId: w.ask.id, ttlSeconds: 60 });
    const [item] = (await listApprovalInbox(w.env, { caller: EDITOR })).items;
    expect(item).toMatchObject({ id: w.ask.id, claimedBy: OWNER.id, claimExpiresAt: claimed.claimExpiresAt });
  });

  test.each([
    ["session owner", OWNER, 1],
    ["project owner", PROJECT_OWNER, 1],
    ["editor", EDITOR, 1],
    ["viewer", VIEWER, 0],
    ["stranger", STRANGER, 0],
  ])("the inbox lists only asks the caller may run: %s", async (_name, caller, count) => {
    const w = await world();
    expect((await listApprovalInbox(w.env, { caller })).items.length).toBe(count);
  });

  test("eligible approvers are the people who may run the root", async () => {
    const w = await world();
    expect([...(await eligibleApprovers(w.env, w.ask))].sort()).toEqual([EDITOR.id, OWNER.id, PROJECT_OWNER.id].sort());
  });

  test("a settle deletes the claim and carries the answerer", async () => {
    const w = await world();
    await claimApproval(w.env, { caller: OWNER, approvalId: w.ask.id });
    // advisory: someone else's answer still settles it
    await answerApproval(w.env, { caller: EDITOR, sessionId: w.root.id, askId: "k", approved: true });
    expect(await w.env.uow.approvalClaims.get(w.ask.id)).toBeNull();
    const log = (w.env.uow as unknown as { eventLog: { read(a: number, l: number): Promise<{ type: string; data: Record<string, unknown> }[]> } }).eventLog;
    const settled = (await log.read(0, 1000)).filter((event) => event.type === EventType.ApprovalSettled);
    expect(settled[0]?.data).toMatchObject({ actor_id: EDITOR.id, actor_kind: "person" });
  });
});
