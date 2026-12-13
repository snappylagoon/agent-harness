import type { Project, ProjectRepo } from "@agent-harness/sessions";

/** The wire's project view holds its repos; the host returns them beside the project. */
export function projectView(view: { readonly project: Project; readonly repos: readonly ProjectRepo[] }): Project & { readonly repos: readonly ProjectRepo[] } {
  return { ...view.project, repos: view.repos };
}
