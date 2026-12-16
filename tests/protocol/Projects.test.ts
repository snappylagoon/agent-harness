import { expect, test } from "bun:test";

import { METHOD_LIST, Scope } from "@agent-harness/protocol";

import { ForgeId, ProjectKind, ProjectRole, ProjectRepoKind, ProjectRepoProbe, ProjectRepoSource } from "@agent-harness/core/Projects";
import { FORGE_IDS, PROJECT_KINDS, PROJECT_ROLES, PROJECT_REPO_KINDS, PROJECT_REPO_PROBES, PROJECT_REPO_SOURCES } from "@agent-harness/protocol/wire/Projects";

// The contract imports no other package, so it spells the project vocabularies once; the core's tables are their home.

test.each([
  ["project kinds", PROJECT_KINDS, ProjectKind],
  ["repo sources", PROJECT_REPO_SOURCES, ProjectRepoSource],
  ["repo kinds", PROJECT_REPO_KINDS, ProjectRepoKind],
  ["repo probes", PROJECT_REPO_PROBES, ProjectRepoProbe],
  ["project roles", PROJECT_ROLES, ProjectRole],
  ["forge ids", FORGE_IDS, ForgeId],
])("the wire's %s are the core's", (_name, wire, core) => {
  expect([...wire].sort()).toEqual(Object.values(core).sort());
});

test.each([
  ["projects.summaries", "GET", "/api/v1/harness/project-summaries", Scope.ProjectsRead],
  ["projects.folders.shared", "GET", "/api/v1/harness/projects/folders/shared", Scope.ProjectsRead],
  ["projects.people.list", "GET", "/api/v1/harness/projects/{project_id}/people", Scope.ProjectsRead],
  ["projects.people.add", "POST", "/api/v1/harness/projects/{project_id}/people", Scope.ProjectsWrite],
  ["projects.people.remove", "DELETE", "/api/v1/harness/projects/{project_id}/people/{person}", Scope.ProjectsWrite],
  ["projects.workspaces.create", "POST", "/api/v1/harness/projects/{project_id}/workspaces", Scope.ProjectsWrite],
  ["projects.workspaces.list", "GET", "/api/v1/harness/projects/{project_id}/workspaces", Scope.ProjectsRead],
  ["projects.workspaces.recreate", "POST", "/api/v1/harness/projects/{project_id}/workspaces/{name}/recreate", Scope.ProjectsWrite],
  ["projects.workspaces.setup_approve", "POST", "/api/v1/harness/projects/{project_id}/workspaces/setup/approve", Scope.ProjectsWrite],
  ["projects.workspaces.lineage", "GET", "/api/v1/harness/projects/{project_id}/workspaces/lineage", Scope.ProjectsRead],
  ["projects.workspaces.status", "GET", "/api/v1/harness/projects/{project_id}/workspaces/status", Scope.ProjectsRead],
  ["projects.workspaces.remove", "DELETE", "/api/v1/harness/projects/{project_id}/workspaces/{name}", Scope.ProjectsWrite],
])("%s is %s %s under %s", (method, verb, route, scope) => {
  const found = METHOD_LIST.find((one) => one.method === method);
  expect(found).toMatchObject({ scope, rest: { verb, route } });
});
