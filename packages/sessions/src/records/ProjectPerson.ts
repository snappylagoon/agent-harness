import { ProjectRole } from "@agent-harness/core";
import type { Init } from "./Init";

export type ProjectPerson = {
  projectId: string;
  person: string;
  role: ProjectRole;
};

export function newProjectPerson(init: Init<ProjectPerson, "projectId" | "person">): ProjectPerson {
  return { role: ProjectRole.Viewer, ...init };
}
