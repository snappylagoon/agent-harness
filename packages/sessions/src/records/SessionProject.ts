import type { Init } from "./Init";

/** The association of a session with a project (`session_projects`): the session works in this project, in `workspace` when set. */
export type SessionProject = {
  sessionId: string;
  projectId: string;
  workspace: string | null;
};

export function newSessionProject(init: Init<SessionProject, "sessionId" | "projectId">): SessionProject {
  return { workspace: null, ...init };
}
