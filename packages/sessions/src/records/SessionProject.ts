import type { Init } from "./Init";

export type SessionProject = {
  sessionId: string;
  projectId: string;
  workspace: string | null;
};

export function newSessionProject(init: Init<SessionProject, "sessionId" | "projectId">): SessionProject {
  return { workspace: null, ...init };
}
