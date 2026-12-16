import type { AgentClient } from "@agent-harness/client-sdk";

// The demo world for the task folder geometry proof (`scripts/TaskFolderGeometry.ts`): `/?demo&seed=task-folders` makes one project with task folders in
// the states the UI draws (ready, dirty, busy, missing) and four sessions: one in the project root, one bound to a task folder, a second bound to the
// same folder (it reads only: another session writes), and one bound to a folder that is then removed (the chip says missing). It uses the demo client only.

/** The ids the script needs, put on `window.__taskFolderSeed`. */
export interface TaskFolderSeed {
  readonly projectId: string;
  readonly rootSession: string;
  readonly folderSession: string;
  readonly readOnlySession: string;
  readonly missingSession: string;
}

export const LONG_FOLDER_NAME = "feature-a-very-long-task-folder-name-for-the-width-proof";

/** A demo task folder with this name is one git worktree outside the project (see `demoExternal`): the list returns it as external, not as a task folder. */
export const EXTERNAL_WORKTREE_NAME = "external-hotfix";

export async function seedTaskFolders(client: AgentClient): Promise<TaskFolderSeed> {
  const project = await client.projects.create({ name: "Seeded", repos: ["C:/demo/web-repo", "C:/demo/api-repo"] });
  const projectId = project.id;
  for (const name of [LONG_FOLDER_NAME, "dirty-wip", "busy-review", "missing-old", "lost", EXTERNAL_WORKTREE_NAME]) {
    await client.projects.workspaces.create({ projectId, name });
  }
  const start = async (workspace?: string) => (await client.sessions.create({ project: projectId, ...(workspace === undefined ? {} : { workspace }) })).session.id;
  const rootSession = await start();
  const folderSession = await start(LONG_FOLDER_NAME);
  const readOnlySession = await start(LONG_FOLDER_NAME);
  const missingSession = await start("lost");
  await client.projects.workspaces.remove({ projectId, name: "lost" });
  return { projectId, rootSession, folderSession, readOnlySession, missingSession };
}
