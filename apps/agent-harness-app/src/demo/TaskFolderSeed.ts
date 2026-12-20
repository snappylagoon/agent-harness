import type { AgentClient } from "@agent-harness/client-sdk";


export interface TaskFolderSeed {
  readonly projectId: string;
  readonly rootSession: string;
  readonly folderSession: string;
  readonly readOnlySession: string;
  readonly missingSession: string;
}

export const LONG_FOLDER_NAME = "feature-a-very-long-task-folder-name-for-the-width-proof";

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
