import { ProjectRole } from "@agent-harness/core";
import type { Init } from "./Init";

/** A person with a role on a project (`project_people`); access itself goes through the `IAccessPolicy` port. */
export type ProjectPerson = {
  projectId: string;
  person: string;
  role: ProjectRole;
};

export function newProjectPerson(init: Init<ProjectPerson, "projectId" | "person">): ProjectPerson {
  return { role: ProjectRole.Viewer, ...init };
}
