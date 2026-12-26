import { fail } from "@agent-harness/client-sdk/testing";
import type { Script } from "@agent-harness/client-sdk/testing";
import type { MethodResult } from "@agent-harness/client-sdk";
import { AiErrorCode } from "@agent-harness/core/ErrorCodes";
import { EventType } from "@agent-harness/event-bus";
import { LineageKind, StatusFreshness } from "@agent-harness/protocol";
import { TaskFolderPhase } from "@agent-harness/protocol/TaskFolderPhase";

import type { DemoContext } from "./Context";
import { ProjectContextKind } from "@agent-harness/protocol/ProjectContextKind";

type Detail = MethodResult<"projects.get">;
type Repo = Detail["repos"][number];
type Detected = NonNullable<Repo["detected"]>;
type Remote = Detected["remotes"][number];
type Kind = Detail["kind"];
type Probe = { kind: Repo["kind"]; detected: Detected | null };
type Stored = Omit<Detail, "repos" | "kind" | "projectContext"> & { pinned: Kind | null; repos: Repo[] };

const ABSOLUTE = /^([A-Za-z]:[\\/]|\/|\\\\)/;
const DRIVE_ROOT = /^([A-Za-z]:[\\/]?|\/)$/;
const SECRET = /(^|[\\/])\.(ssh|aws|gnupg|kube|docker|git)([\\/]|$)/i;

export const DEMO_PROJECTS_BASE = String.raw`C:\Demo\projects`;

const DEMO_HEAD_ID = "0123456789abcdef0123456789abcdef01234567";

const GIT_NAMES: ReadonlySet<string> = new Set(["agent-harness", "atlas"]);

const FORGES: Readonly<Record<string, NonNullable<Remote["forge"]>>> = {
  "github.com": "github",
  "gitlab.com": "gitlab",
  "bitbucket.org": "bitbucket",
};

const lastPart = (path: string): string => path.split(/[\\/]/).filter((part) => part !== "").pop() ?? path;

export function parseRemote(name: string, url: string): Remote {
  const match = /^(?:[a-z+]+:\/\/(?:[^@/]+@)?|[^@/]+@)([^/:]+)[/:]([^/]+)\/(.+?)(?:\.git)?\/?$/i.exec(url);
  if (match === null) {
    return { name, url, host: null, owner: null, repo: null, forge: null };
  }
  const host = match[1]!.toLowerCase();
  return { name, url, host, owner: match[2]!, repo: match[3]!, forge: FORGES[host] ?? null };
}

export function probeDemoPath(path: string): Probe {
  const name = lastPart(path).toLowerCase();
  if (!(GIT_NAMES.has(name) || name.endsWith("-git") || name.endsWith("repo"))) {
    return { kind: "folder", detected: null };
  }
  return {
    kind: "git",
    detected: {
      gitRoot: path,
      branch: "main",
      defaultBranch: "main",
      remotes: [
        parseRemote("origin", `https://github.com/demo/${name}.git`),
        parseRemote("upstream", `https://git.internal.example/demo/${name}.git`),
      ],
    },
  };
}

type Person = MethodResult<"projects.people.add">;

const sha256Hex = async (text: string): Promise<string> => Array.from(new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text))), (byte) => byte.toString(16).padStart(2, "0")).join("");

const VIEWER: Person["role"] = "viewer";

const urlName = (url: string): string => lastPart(url.replace(/:(?=[^/])/, "/").replace(/\.git\/?$/i, ""));
const URL_OK = /^([a-z][a-z0-9+.-]*:\/\/\S+|[^@/\\\s]+@[^:/\\\s]+:\S+)$/i;

const slugOf = (name: string): string => name.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "") || "project";
const keyOf = (path: string): string => path.replace(/[\\/]+$/, "").replace(/\\/g, "/").toLowerCase();

export type DemoProjects = { script: Script };

const demoDirty = (name: string): boolean => name.startsWith("dirty-");
const demoUnmerged = (name: string): boolean => name.startsWith("unmerged-");
const demoExternal = (name: string): boolean => name.startsWith("external-");
const demoBusy = (name: string): boolean => name.startsWith("busy-");
const demoPhase = (name: string): TaskFolderPhase => (name.startsWith("missing-") ? TaskFolderPhase.Missing : TaskFolderPhase.Ready);

export function createProjects(context: DemoContext): DemoProjects {
  const folderFact = (type: typeof EventType.TaskFolderCreated | typeof EventType.TaskFolderRemoved, projectId: string, folder: { name: string; repos: { name: string; branch: string | null }[] }): void => {
    const data = type === EventType.TaskFolderRemoved ? { project_id: projectId, name: folder.name } : { project_id: projectId, name: folder.name, repos: folder.repos.map((repo) => repo.name), branches: Object.fromEntries(folder.repos.map((repo) => [repo.name, repo.branch])), phase: TaskFolderPhase.Ready };
    context.publish?.(type, null, data);
  };
  const projects: Stored[] = [];
  const people = new Map<string, Person[]>();
  const approvedSetups = new Set<string>();
  const workspaces = new Map<string, { name: string; path: string; repos: MethodResult<"projects.workspaces.create">["repos"] }[]>();
  const external = new Map<string, MethodResult<"projects.workspaces.list">["external"]>();
  const lineage = new Map<string, MethodResult<"projects.workspaces.lineage">["items"]>();
  const bindings = new Map<string, { projectId: string; workspace: string | null }>();
  context.inheritSessionBinding = (sessionId, parentId) => {
    const binding = bindings.get(parentId);
    if (binding !== undefined) bindings.set(sessionId, { ...binding });
  };
  const vanished = new Map<string, { name: string; path: string; repos: MethodResult<"projects.workspaces.create">["repos"] }[]>();
  const kindOf = (project: Stored): Kind => project.pinned ?? (project.repos.some((repo) => repo.kind === "git") ? "coding" : "folder");
  const projectContextOf = (project: Stored): NonNullable<Detail["projectContext"]> => {
    if (project.repos.length === 0) {
      return { contextFiles: [], skills: [] };
    }
    const multiple = project.repos.length > 1;
    return {
      contextFiles: project.repos.map((repo) => (multiple ? `${repo.name}/AGENTS.md` : "AGENTS.md")),
      skills: ["agha-code-review", "agha-research"],
    };
  };
  const detail = (project: Stored): Detail => {
    const { pinned: _pinned, repos, ...rest } = project;
    return { ...rest, kind: kindOf(project), repos: repos.map((repo) => ({ ...repo })), projectContext: projectContextOf(project) };
  };
  const find = (idOrSlug: string): Stored => {
    const found = projects.find((project) => project.id === idOrSlug || project.slug === idOrSlug);
    if (found === undefined) {
      throw fail("project_not_found", `No project ${idOrSlug}`);
    }
    return found;
  };
  const findRepo = (project: Stored, idOrName: string): Repo => {
    const found = project.repos.find((repo) => repo.id === idOrName || repo.name === idOrName);
    if (found === undefined) {
      throw fail("project_repo_not_found", `No repo ${idOrName} in the project ${project.slug}`);
    }
    return found;
  };
  const checkPath = (path: string): void => {
    if (!ABSOLUTE.test(path)) {
      throw fail("project_path_invalid", `'${path}' is not an absolute path`);
    }
    if (DRIVE_ROOT.test(path)) {
      throw fail("project_path_invalid", `'${path}' is a whole drive: give a folder in it`);
    }
    if (SECRET.test(path)) {
      throw fail("project_path_invalid", `'${path}' holds keys or credentials by its name and is never linked`);
    }
  };
  const touch = (project: Stored): void => {
    project.updatedAt = context.now();
  };
  const addRepo = (project: Stored, location: string, name?: string, cloneUrl?: string): Repo => {
    if (cloneUrl === undefined) {
      checkPath(location);
    }
    const base = cloneUrl === undefined ? lastPart(location) : urlName(cloneUrl);
    const path = cloneUrl === undefined ? location : `${project.rootPath}\\repos\\${name ?? base}`;
    if (project.repos.some((repo) => keyOf(repo.path) === keyOf(path))) {
      throw fail("project_repo_duplicate", `The project holds '${path}' already`);
    }
    const taken = (candidate: string): boolean => project.repos.some((repo) => repo.name === candidate);
    let chosen = name ?? base;
    if (name !== undefined && taken(name)) {
      throw fail("project_repo_duplicate", `The project has a repo named '${name}' already`);
    }
    if (name === undefined) {
      for (let n = 2; taken(chosen); n += 1) {
        chosen = `${base}-${n}`;
      }
    }
    const probe: Probe =
      cloneUrl === undefined
        ? probeDemoPath(path)
        : { kind: "git", detected: { gitRoot: path, branch: "main", defaultBranch: "main", remotes: [parseRemote("origin", cloneUrl)] } };
    const repo: Repo = {
      projectId: project.id,
      id: context.nextId("repo"),
      name: chosen,
      path,
      source: cloneUrl === undefined ? "linked" : "cloned",
      kind: probe.kind,
      position: project.repos.length,
      detected: probe.detected,
      createdAt: context.now(),
    };
    project.repos.push(repo);
    return repo;
  };
  const make = (name: string, paths: string[]): Stored => {
    for (const path of paths) {
      checkPath(path);
    }
    const base = slugOf(name);
    let slug = base;
    for (let n = 2; projects.some((project) => project.slug === slug); n += 1) {
      slug = `${base}-${n}`;
    }
    const at = context.now();
    const project: Stored = {
      id: context.nextId("project"),
      tenant: "demo",
      ownerId: "demo-user",
      name,
      slug,
      pinned: null,
      rootPath: `${DEMO_PROJECTS_BASE}\\${slug}`,
      createdAt: at,
      updatedAt: at,
      repos: [],
    };
    for (const path of paths) {
      addRepo(project, path);
    }
    projects.push(project);
    return project;
  };
  context.bindSession =(sessionId, project, workspace) => {
    if (project === undefined) {
      if (workspace !== undefined) {
        throw fail("invalid_input", "workspace needs project");
      }
      return;
    }
    const projectId = find(project).id;
    if (workspace !== undefined && !(workspaces.get(projectId) ?? []).some((one) => one.name === workspace)) {
      throw fail("worktree_not_found", `no workspace '${workspace}'`);
    }
    bindings.set(sessionId, { projectId, workspace: workspace ?? null });
  };
  context.copyBinding = (fromSessionId, toSessionId) => {
    const binding = bindings.get(fromSessionId);
    if (binding !== undefined) {
      bindings.set(toSessionId, { ...binding });
    }
  };
  context.sessionsOfProject = (projectId) => new Set([...bindings].filter(([, binding]) => binding.projectId === projectId).map(([sessionId]) => sessionId));
  context.isProjectBound = (sessionId) => bindings.has(sessionId);
  context.projectIdOfSession = (sessionId) => bindings.get(sessionId)?.projectId ?? null;
  context.taskFolderOf = (sessionId) => {
    const binding = bindings.get(sessionId);
    if (binding === undefined || binding.workspace === null) {
      return undefined;
    }
    const folder = (workspaces.get(binding.projectId) ?? []).find((one) => one.name === binding.workspace);
    return { name: binding.workspace, repos: folder === undefined ? null : folder.repos.map(({ name, path, branch }) => ({ name, path, branch })) };
  };
  const projectGitRepoRows = (projectId: string, workspace: string | null) => {
    const project = find(projectId);
    if (workspace !== null) {
      const folder = (workspaces.get(project.id) ?? []).find((one) => one.name === workspace);
      if (folder === undefined) {
        throw fail(AiErrorCode.WorktreeNotFound, `no task folder '${workspace}' in this project`);
      }
      return folder.repos.filter((repo) => repo.kind === "git").map((repo) => ({ name: repo.name, path: repo.path, workspace, get branch() { return repo.branch; }, set branch(value: string | null) { repo.branch = value; } }));
    }
    return project.repos.filter((repo) => repo.kind === "git" && repo.detected !== null).map((repo) => ({ name: repo.name, path: repo.path, workspace: null, get branch() { return repo.detected?.branch ?? null; }, set branch(value: string | null) { if (repo.detected !== null) repo.detected.branch = value; } }));
  };
  const gitRepoRows = (sessionId: string) => {
    const binding = bindings.get(sessionId);
    const project = projects.find((one) => one.id === binding?.projectId);
    if (binding === undefined || project === undefined) {
      return [];
    }
    if (binding.workspace !== null && !(workspaces.get(project.id) ?? []).some((one) => one.name === binding.workspace)) {
      return [];
    }
    return projectGitRepoRows(project.id, binding.workspace);
  };
  context.gitReposOf = (sessionId) => gitRepoRows(sessionId).map((row) => ({ name: row.name, path: row.path, branch: row.branch, workspace: row.workspace }));
  context.setGitBranch = (sessionId, path, branch) => {
    const row = gitRepoRows(sessionId).find((one) => one.path === path);
    if (row !== undefined) {
      row.branch = branch;
    }
  };
  context.projectGitReposOf = (projectId, workspace) => projectGitRepoRows(projectId, workspace ?? null).map((row) => ({ name: row.name, path: row.path, branch: row.branch, workspace: row.workspace }));
  context.setProjectGitBranch = (projectId, workspace, path, branch) => {
    const row = projectGitRepoRows(projectId, workspace ?? null).find((one) => one.path === path);
    if (row !== undefined) {
      row.branch = branch;
    }
  };
  context.assertTaskFolder = (sessionId) => {
    const binding = bindings.get(sessionId);
    if (binding === undefined || binding.workspace === null || (workspaces.get(binding.projectId) ?? []).some((one) => one.name === binding.workspace)) {
      return;
    }
    const project = projects.find((one) => one.id === binding.projectId);
    throw fail(AiErrorCode.TaskFolderMissing, `The workspace '${binding.workspace}' is missing: recreate or unbind`, { project: project?.slug ?? binding.projectId, name: binding.workspace });
  };
  const writerOf = (projectId: string, workspace: string | null): string | null => {
    if (workspace === null) {
      return null;
    }
    const open = [...bindings]
      .filter(([, one]) => one.projectId === projectId && one.workspace === workspace)
      .map(([id]) => context.sessions.get(id))
      .filter((one) => one !== undefined && one.state !== "closed")
      .sort((a, b) => (a!.createdAt < b!.createdAt ? -1 : a!.createdAt > b!.createdAt ? 1 : a!.id.localeCompare(b!.id, undefined, { numeric: true })));
    return open[0]?.id ?? null;
  };
  const script: Script = {
    "sessions.project.get": (params) => {
      const binding = bindings.get((params as { sessionId: string }).sessionId);
      const project = projects.find((one) => one.id === binding?.projectId);
      if (project === undefined) {
        return { project: null, workspace: null, writer: null };
      }
      const { repos: _repos, projectContext: _projectContext, ...view } = detail(project);
      return { project: view, workspace: binding?.workspace ?? null, writer: writerOf(project.id, binding?.workspace ?? null) };
    },
    "sessions.project.unbind": (params) => {
      const sessionId = (params as { sessionId: string }).sessionId;
      const binding = bindings.get(sessionId);
      if (binding !== undefined) {
        bindings.set(sessionId, { ...binding, workspace: null });
      }
      return (script["sessions.project.get"] as (input: unknown) => unknown)({ sessionId }) as MethodResult<"sessions.project.unbind">;
    },
    "projects.create":(params) => {
      const { name, repos } = params as { name: string; repos?: string[] };
      return detail(make(name, repos ?? []));
    },
    "projects.add": (params) => {
      const { path } = params as { path: string };
      return detail(make(lastPart(path), [path]));
    },
    "projects.get": (params) => detail(find((params as { projectId: string }).projectId)),
    "projects.context.get": (params) => {
      const { projectId, kind, name } = params as { projectId: string; kind: ProjectContextKind; name: string };
      const summary = projectContextOf(find(projectId));
      const isSkill = kind === ProjectContextKind.Skill;
      if (!(isSkill ? summary.skills : summary.contextFiles).includes(name)) {
        throw fail("file_not_found", `No ${kind} ${name}`);
      }
      return { name, path: isSkill ? `${name}/SKILL.md` : name, content: `# ${name}\n\nDemo text.\n`, truncated: false };
    },
    "projects.list": () => ({
      items: projects.map((project) => {
        const { repos: _repos, projectContext: _projectContext, ...rest } = detail(project);
        return rest;
      }),
      nextCursor: null,
    }),
    "projects.update": (params) => {
      const { projectId, name, kind, expectedUpdatedAt } = params as { projectId: string; name?: string; kind?: Kind | null; expectedUpdatedAt?: string };
      const project = find(projectId);
      if (expectedUpdatedAt !== undefined && expectedUpdatedAt !== project.updatedAt) {
        throw fail("project_conflict", `The project changed since ${expectedUpdatedAt}: read it again`);
      }
      if (name !== undefined) {
        project.name = name;
      }
      if (kind !== undefined) {
        project.pinned = kind;
      }
      touch(project);
      return detail(project);
    },
    "projects.remove": (params) => {
      const project = find((params as { projectId: string }).projectId);
      projects.splice(projects.indexOf(project), 1);
      people.delete(project.id);
      return {};
    },
    "projects.folders.shared": (params) => {
      const { excludeProjectId } = params as { excludeProjectId?: string };
      const excluded = excludeProjectId === undefined ? undefined : find(excludeProjectId).id;
      const groups = new Map<string, { path: string; projects: Map<string, string> }>();
      for (const project of projects) {
        for (const repo of project.repos) {
          const group = groups.get(keyOf(repo.path)) ?? { path: repo.path, projects: new Map() };
          group.projects.set(project.id, project.name);
          groups.set(keyOf(repo.path), group);
        }
      }
      const items = [...groups.values()]
        .filter((group) => group.projects.size >= 2 && (excluded === undefined || !group.projects.has(excluded)))
        .map((group) => ({ path: group.path, projects: [...group.projects].map(([id, name]) => ({ id, name })) }));
      return { items, nextCursor: null };
    },
    "projects.repos.list": (params) => ({ items: find((params as { projectId: string }).projectId).repos.map((repo) => ({ ...repo })), nextCursor: null }),
    "projects.repos.inspect": (params) => {
      const { projectId, path } = params as { projectId: string; path: string };
      const project = find(projectId);
      const probe = probeDemoPath(path);
      const gitRoot = probe.detected?.gitRoot ?? null;
      return { path, kind: probe.kind, name: lastPart(path), gitRoot, branch: probe.detected?.branch ?? null, alreadyLinked: project.repos.some((repo) => keyOf(repo.path) === keyOf(path) || (gitRoot !== null && keyOf(repo.path) === keyOf(gitRoot))) };
    },
    "projects.repos.add": (params) => {
      const { projectId, path, url, name } = params as { projectId: string; path?: string; url?: string; name?: string };
      const project = find(projectId);
      if ((path === undefined) === (url === undefined)) {
        throw fail("project_path_invalid", "Give a path or a url, exactly one");
      }
      if (url !== undefined && !URL_OK.test(url)) {
        throw fail("project_url_invalid", `'${url}' is not a clone url`);
      }
      const repo = addRepo(project, path ?? url!, name, url);
      touch(project);
      return { ...repo };
    },
    "projects.repos.remove": (params) => {
      const { projectId, repoId } = params as { projectId: string; repoId: string };
      const project = find(projectId);
      project.repos.splice(project.repos.indexOf(findRepo(project, repoId)), 1);
      project.repos.forEach((repo, position) => {
        repo.position = position;
      });
      touch(project);
      return {};
    },
    "projects.people.list": (params) => ({ items: (people.get(find((params as { projectId: string }).projectId).id) ?? []).map((one) => ({ ...one })), nextCursor: null }),
    "projects.people.add": (params) => {
      const { projectId, person, role } = params as { projectId: string; person: string; role?: Person["role"] };
      const project = find(projectId);
      if (person === project.ownerId) {
        throw fail("project_owner_required", `${person} owns the project: the owner keeps the owner role`);
      }
      const row: Person = { projectId: project.id, person, role: role ?? VIEWER };
      people.set(project.id, [...(people.get(project.id) ?? []).filter((one) => one.person !== person), row]);
      touch(project);
      return { ...row };
    },
    "projects.people.remove": (params) => {
      const { projectId, person } = params as { projectId: string; person: string };
      const project = find(projectId);
      if (person === project.ownerId) {
        throw fail("project_owner_required", `${person} owns the project and cannot be removed`);
      }
      people.set(project.id, (people.get(project.id) ?? []).filter((one) => one.person !== person));
      touch(project);
      return {};
    },
    "projects.repos.redetect": (params) => {
      const { projectId, repoId } = params as { projectId: string; repoId: string };
      const project = find(projectId);
      const repo = findRepo(project, repoId);
      Object.assign(repo, probeDemoPath(repo.path));
      touch(project);
      return { ...repo };
    },
    "projects.workspaces.create": async (params) => {
      const { projectId, name, repos, branch, base, parent, origin, setup } = params as { projectId: string; name: string; repos?: string[]; branch?: string; base?: string; parent?: { kind: "task_folder" | "session"; id: string }; origin?: "orchestrator" | "cli" | "manual"; setup?: string; sharedDirectories?: string[] };
      const project = find(projectId);
      if (name.trim() === "" || /[\\/]|\.\./.test(name)) {
        throw fail("workspace_name_invalid", `'${name}' is not a usable workspace name`);
      }
      const chosen = repos === undefined || repos.length === 0 ? project.repos : repos.map((ref) => findRepo(project, ref));
      const root = `${project.rootPath}/workspaces/${name}`;
      const command = setup === undefined ? null : setup.trim();
      const digest = command === null || command === "" ? null : await sha256Hex(command);
      const setupOf = (repoName: string) => {
        if (command === null) return { state: "none" as const, command: null, hash: null };
        if (digest === null) return { state: "refused" as const, command: null, hash: null };
        return { state: approvedSetups.has(`${project.id}/${repoName}/${digest}`) ? ("approved" as const) : ("needs_approval" as const), command, hash: digest };
      };
      const made = chosen.map((repo) => ({
        name: repo.name,
        kind: repo.kind,
        path: `${root}/${repo.name}`,
        branch: repo.kind === "git" ? (branch ?? name) : null,
        mode: repo.kind === "git" ? ("worktree" as const) : ("linked" as const),
        created: true,
        base: repo.kind === "git" ? (base ?? "main") : null,
        setup: repo.kind === "git" ? setupOf(repo.name) : { state: "none" as const, command: null, hash: null },
        warnings: [] as string[],
      }));
      if (demoExternal(name)) {
        const repo = made.find((one) => one.kind === "git");
        if (repo !== undefined) {
          const row = { repo: repo.name, path: `${project.rootPath}-external/${name}`, branch: name, head: "0123456789abcdef0123456789abcdef01234567", detached: false, locked: false, prunable: false, main: false, bare: false };
          external.set(project.id, [...(external.get(project.id) ?? []).filter((one) => one.path !== row.path), row]);
        }
        return { name, path: root, repos: made };
      }
      workspaces.set(project.id, [...(workspaces.get(project.id) ?? []).filter((one) => one.name !== name), { name, path: root, repos: made }]);
      const source = parent ?? { kind: LineageKind.Project, id: project.id };
      const checkouts = made.filter((repo) => repo.mode === "worktree").map((repo) => ({ repo: repo.name, path: repo.path, branch: repo.branch, branchCreated: repo.base !== null }));
      const row = { id: context.nextId("lineage"), projectId: project.id, parent: source, child: { kind: LineageKind.TaskFolder, id: `${project.id}/${name}` }, origin: origin ?? "manual", createdBy: "demo", createdAt: context.now(), checkouts };
      lineage.set(project.id, [...(lineage.get(project.id) ?? []), row]);
      folderFact(EventType.TaskFolderCreated, project.id, { name, repos: made });
      return { name, path: root, repos: made };
    },
    "projects.workspaces.setup_approve": async (params) => {
      const { projectId, repo, command } = params as { projectId: string; repo: string; command: string };
      const project = find(projectId);
      const found = findRepo(project, repo);
      const hash = await sha256Hex(command.trim());
      approvedSetups.add(`${project.id}/${found.name}/${hash}`);
      return { repo: found.name, hash };
    },
    "projects.workspaces.lineage": (params) => ({ items: [...(lineage.get(find((params as { projectId: string }).projectId).id) ?? [])], nextCursor: null }),
    "projects.workspaces.list": (params) => {
      const project = find((params as { projectId: string }).projectId);
      const items = (workspaces.get(project.id) ?? []).map((one) => ({
        name: one.name,
        path: one.path,
        repos: one.repos.map(({ name, kind, path, branch, mode }) => ({ name, kind, path, branch, worktree: mode === "worktree", dirty: demoDirty(one.name) && kind === "git", unmerged: demoUnmerged(one.name) && kind === "git" })),
        dirty: demoDirty(one.name),
        unmerged: demoUnmerged(one.name),
        sessions: [
          ...(demoBusy(one.name) ? ["demo-session"] : []),
          ...[...bindings].flatMap(([sessionId, binding]) => binding.projectId === project.id && binding.workspace === one.name && context.sessions.get(sessionId)?.state === "active" ? [sessionId] : []),
        ],
        phase: demoPhase(one.name),
      }));
      return { items, nextCursor: null, external: [...(external.get(project.id) ?? [])], warnings: [] };
    },
    "projects.workspaces.status": (params) => {
      const { projectId, name } = params as { projectId: string; name?: string };
      const project = find(projectId);
      const all = workspaces.get(project.id) ?? [];
      const chosen = name === undefined ? all : all.filter((one) => one.name === name);
      if (name !== undefined && chosen.length === 0) {
        throw fail("worktree_not_found", `No workspace '${name}' in the project ${project.slug}`);
      }
      const items = chosen.map((one) => ({
        name: one.name,
        phase: demoPhase(one.name),
        freshness: StatusFreshness.Live,
        repos: one.repos
          .filter((repo) => repo.kind === "git")
          .map((repo) => ({
            name: repo.name,
            branch: repo.branch,
            headId: DEMO_HEAD_ID,
            dirtyCount: demoDirty(one.name) ? 1 : 0,
            ahead: demoUnmerged(one.name) ? 2 : 0,
            behind: 0,
            base: "main",
          })),
      }));
      return { items, nextCursor: null };
    },
    "projects.workspaces.remove": (params) => {
      const { projectId, name, force } = params as { projectId: string; name: string; force?: boolean };
      const project = find(projectId);
      const all = workspaces.get(projectId) ?? [];
      if (!all.some((one) => one.name === name)) {
        throw fail("worktree_not_found", `No workspace '${name}' in the project ${project.slug}`);
      }
      if (demoBusy(name)) {
        throw fail(AiErrorCode.WorktreeInUse, `The workspace '${name}' is in use by a session`);
      }
      if (demoDirty(name) && force !== true) {
        throw fail(AiErrorCode.WorktreeDirty, `The workspace '${name}' has uncommitted changes`);
      }
      if (demoUnmerged(name) && force !== true) {
        throw fail(AiErrorCode.WorktreeUnmerged, `The workspace '${name}' has unmerged commits`);
      }
      workspaces.set(projectId, all.filter((one) => one.name !== name));
      vanished.set(projectId, [...(vanished.get(projectId) ?? []).filter((one) => one.name !== name), ...all.filter((one) => one.name === name)]);
      const gone = all.find((one) => one.name === name)!;
      folderFact(EventType.TaskFolderRemoved, project.id, gone);
      return { repos: gone.repos.filter((repo) => repo.kind === "git").map((repo) => ({ repo: repo.name, branch: { name: repo.branch, deleted: true } })) };
    },
    "projects.workspaces.recreate": (params) => {
      const { projectId, name } = params as { projectId: string; name: string };
      const project = find(projectId);
      const live = (workspaces.get(project.id) ?? []).find((one) => one.name === name);
      if (live !== undefined) {
        return { ...live, repos: live.repos.map((repo) => ({ ...repo, created: false })) };
      }
      const gone = (vanished.get(project.id) ?? []).find((one) => one.name === name);
      if (gone === undefined) {
        throw fail("worktree_not_found", `No workspace '${name}' in the project ${project.slug}`);
      }
      vanished.set(project.id, (vanished.get(project.id) ?? []).filter((one) => one.name !== name));
      workspaces.set(project.id, [...(workspaces.get(project.id) ?? []), gone]);
      folderFact(EventType.TaskFolderCreated, project.id, gone);
      return { ...gone, repos: gone.repos.map((repo) => ({ ...repo, created: true })) };
    },
  };
  return { script };
}
