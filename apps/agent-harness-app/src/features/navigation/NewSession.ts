import { assertNever } from "@agent-harness/client-sdk";

import { LayoutScopeKind } from "../layout/Constants";
import { PROJECTS_PATH, newSessionPath } from "./Routes";
import type { WorkspaceScope } from "./Routes";


export const NewSessionKind = { Chat: "chat", Orchestrator: "orchestrator", PickProject: "pick_project" } as const;
export type NewSessionKind = (typeof NewSessionKind)[keyof typeof NewSessionKind];

export type NewSessionPlan = { readonly kind: NewSessionKind; readonly path: string };

export function newSessionPlan(scope: WorkspaceScope, target: string | null): NewSessionPlan {
  if (scope.kind === LayoutScopeKind.Project) return { kind: NewSessionKind.Orchestrator, path: newSessionPath(scope) };
  const inProjects = target !== null && (target === PROJECTS_PATH || target.startsWith(`${PROJECTS_PATH}/`) || target.startsWith(`${PROJECTS_PATH}?`));
  return inProjects ? { kind: NewSessionKind.PickProject, path: PROJECTS_PATH } : { kind: NewSessionKind.Chat, path: newSessionPath(scope) };
}

export function newSessionLabelId(kind: NewSessionKind): "app.shell.newSession" | "app.shell.newOrchestratorSession" | "app.shell.newOrchestratorPickProject" {
  switch (kind) {
    case NewSessionKind.Chat:
      return "app.shell.newSession";
    case NewSessionKind.Orchestrator:
      return "app.shell.newOrchestratorSession";
    case NewSessionKind.PickProject:
      return "app.shell.newOrchestratorPickProject";
    default:
      return assertNever(kind, "new session kind");
  }
}
