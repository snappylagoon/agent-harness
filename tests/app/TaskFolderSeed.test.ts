import { expect, test } from "bun:test";
import { createDemoBackend } from "@agent-harness/app/demo/Backend";
import { EXTERNAL_WORKTREE_NAME, seedTaskFolders } from "@agent-harness/app/demo/TaskFolderSeed";

test("the seeded demo lists exactly one external worktree, outside the task folders", async () => {
  const demo = createDemoBackend({ delayMs: 0 });
  const { projectId } = await seedTaskFolders(demo.client);
  const list = await demo.client.projects.workspaces.list({ projectId });
  expect(list.external).toHaveLength(1);
  expect(list.external[0]).toMatchObject({ branch: EXTERNAL_WORKTREE_NAME, detached: false, locked: false, prunable: false });
  expect(list.items.map((one) => one.name)).not.toContain(EXTERNAL_WORKTREE_NAME);
  expect(list.warnings).toEqual([]);
});
