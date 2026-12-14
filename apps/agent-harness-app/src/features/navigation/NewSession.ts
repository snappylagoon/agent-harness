import { assertNever } from "@agent-harness/client-sdk";

import { LayoutScopeKind } from "../layout/Constants";
import { PROJECTS_PATH, newSessionPath } from "./Routes";
import type { WorkspaceScope } from "./Routes";

// What the rail's "New session" button does depends on the segment. In Chats it opens the landing of a chat with no project; in Projects, with a
// project selected, the landing of that project, where `sessions.create` with `project` binds the orchestrator by default (docs/PROJECTS.md), so
// the session is an orchestrator session; in Projects with no project selected there is nothing to create in yet, so it goes to the project list.
//
//   segment   project   kind           goes to
//   chats     -         chat           /chats/new
//   projects  yes       orchestrator   /projects/<id>/new
//   projects  no        pick_project   /projects

export const NewSessionKind = { Chat: "chat", Orchestrator: "orchestrator", PickProject: "pick_project" } as const;
export type NewSessionKind = (typeof NewSessionKind)[keyof typeof NewSessionKind];

export type NewSessionPlan = { readonly kind: NewSessionKind; readonly path: string };

/** `target` is the address being shown (the list of projects has no scope of its own, only the `/projects` address). */
export function newSessionPlan(scope: WorkspaceScope, target: string | null): NewSessionPlan {
  if (scope.kind === LayoutScopeKind.Project) return { kind: NewSessionKind.Orchestrator, path: newSessionPath(scope) };
  const inProjects = target !== null && (target === PROJECTS_PATH || target.startsWith(`${PROJECTS_PATH}/`) || target.startsWith(`${PROJECTS_PATH}?`));
  return inProjects ? { kind: NewSessionKind.PickProject, path: PROJECTS_PATH } : { kind: NewSessionKind.Chat, path: newSessionPath(scope) };
}

/** The message id of the button's name and tooltip for a kind. */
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
