import { LINEAGE_KINDS, LINEAGE_ORIGINS, LineageKind, LineageOrigin, ProjectKind, ProjectRole, TaskFolderPhase } from "@agent-harness/protocol";

import { UsageError } from "../Args";
import { flag } from "../Command";
import type { Command } from "../Command";
import { orNone, renderPairs, renderTable } from "../Format";
import { confirm } from "./Mcp";

const KINDS: readonly string[] = ProjectKind.options;
type ProjectRoleName = (typeof ProjectRole.options)[number];
const ROLES: readonly string[] = ProjectRole.options;

const URL_FORM = /^([a-z][a-z0-9+.-]*:\/\/|[^@/\\\s]+@[^:/\\\s]+:)/i;

type PersonRow = { projectId: string; person: string; role: string };
const peopleTable = (people: readonly PersonRow[]): string => orNone(renderTable(["person", "role"], people.map((r) => [r.person, r.role])), people.length, "people");

type RepoRow = { id: string; name: string; path: string; source: string; kind: string; detected: { branch: string | null; probe?: string; warning?: string } | null };
type ProjectRow = { id: string; name: string; slug: string; kind: string; rootPath: string; ownerId: string | null; createdAt: string; updatedAt: string };

const reposTable = (repos: readonly RepoRow[]): string => {
  const table = orNone(renderTable(["id", "name", "kind", "source", "branch", "path"], repos.map((r) => [r.id, r.name, r.kind, r.source, `${r.detected?.branch ?? "-"}${r.detected?.probe === "marker" ? "*" : ""}`, r.path])), repos.length, "repos");
  const notes = repos.flatMap((r) => (r.detected?.probe === "marker" ? [`* ${r.name}: read from the .git files (${r.detected.warning ?? "git could not be run"}); redetect when git works`] : []));
  return [table, ...notes].join("\n");
};

type WorkspaceRepoRow = { name: string; kind: string; path: string; branch: string | null; mode?: string; dirty?: boolean; setup?: { state: string } };
type WorkspaceRow = { name: string; phase?: string; repos: readonly WorkspaceRepoRow[] };

const workspacesTable = (workspaces: readonly WorkspaceRow[]): string =>
  orNone(
    renderTable(
      ["workspace", "phase", "repo", "kind", "branch", "mode", "setup", "path", "dirty"],
      workspaces.flatMap((w) => w.repos.map((r) => [w.name, w.phase ?? "-", r.name, r.kind, r.branch ?? "-", r.mode ?? "-", r.setup?.state ?? "-", r.path, r.dirty === undefined ? "-" : r.dirty ? "yes" : "no"])),
    ),
    workspaces.length,
    "task folders",
  );

type ExternalRow = { repo: string; path: string; branch: string | null; head: string; detached: boolean; locked: boolean; prunable: boolean; main?: boolean; bare?: boolean };

const externalTable = (rows: readonly ExternalRow[]): string =>
  renderTable(
    ["repo", "branch", "head", "notes", "path"],
    rows.map((r) => [r.repo, r.branch ?? (r.bare === true ? "-" : "(detached)"), r.head.slice(0, 8) || "-", [r.main === true ? "main" : "", r.bare === true ? "bare" : "", r.locked ? "locked" : "", r.prunable ? "prunable" : ""].filter(Boolean).join(",") || "-", r.path]),
  );

type LineageRow = { parent: { kind: string; id: string }; child: { kind: string; id: string }; origin: string; createdBy: string; createdAt: string };

const lineageTable = (rows: readonly LineageRow[]): string =>
  orNone(
    renderTable(["child", "parent", "origin", "created by", "created at"], rows.map((r) => [r.child.id, `${r.parent.kind}:${r.parent.id}`, r.origin, r.createdBy, r.createdAt])),
    rows.length,
    "lineage rows",
  );

const parentOf = (text: string): { kind: (typeof LINEAGE_KINDS)[number]; id: string } => {
  const at = text.indexOf(":");
  const kind = LINEAGE_KINDS.find((k) => k === text.slice(0, at));
  if (at < 1 || kind === undefined || at === text.length - 1) throw new UsageError(`--parent is <kind>:<id>, kind one of ${LINEAGE_KINDS.join(", ")}`);
  return { kind, id: text.slice(at + 1) };
};

const projectPairs = (p: ProjectRow): string =>
  renderPairs([
    ["id", p.id],
    ["name", p.name],
    ["slug", p.slug],
    ["kind", p.kind],
    ["root", p.rootPath],
    ["owner", p.ownerId],
    ["created", p.createdAt],
    ["updated", p.updatedAt],
  ]);

import { formatProjectContext } from "./Sessions";

const detail = (p: ProjectRow & { repos: readonly RepoRow[]; projectContext?: { readonly contextFiles: readonly string[]; readonly skills: readonly string[] } }): string => {
  const base = `${projectPairs(p)}\n\nrepos\n${reposTable(p.repos)}`;
  const summary = formatProjectContext(p.projectContext);
  return summary === null ? base : `${base}\n\n${summary}`;
};

const projectsCreate: Command = {
  path: ["projects", "create"],
  summary: "Make a project (a named folder under the projects base), with the given folders as its repos",
  usage: "<name>",
  min: 1,
  max: 1,
  client: true,
  flags: [flag("repo", "list", "An absolute path of an existing folder to link as a repo (repeatable)", { value: "<path>" })],
  examples: ["agha projects create shop --repo /work/shop-api --repo /work/shop-web"],
  async run(ctx) {
    const repos = ctx.flags.list("repo");
    const project = await ctx.client.projects.create({ name: ctx.args[0]!, ...(repos.length === 0 ? {} : { repos }) });
    ctx.print(project, () => detail(project));
  },
};

const projectsAdd: Command = {
  path: ["projects", "add"],
  summary: "Make a project named for a folder, with that folder as its one repo",
  usage: "<path>",
  min: 1,
  max: 1,
  client: true,
  flags: [],
  examples: ["agha projects add /work/shop-api"],
  async run(ctx) {
    const project = await ctx.client.projects.add({ path: ctx.args[0]! });
    ctx.print(project, () => detail(project));
  },
};

const projectsLs: Command = {
  path: ["projects", "ls"],
  summary: "The projects you may view, oldest first",
  usage: "",
  min: 0,
  max: 0,
  client: true,
  flags: [],
  examples: ["agha projects ls"],
  async run(ctx) {
    const page = await ctx.client.projects.list({});
    ctx.print(page, () => orNone(renderTable(["id", "name", "slug", "kind", "root"], page.items.map((p) => [p.id, p.name, p.slug, p.kind, p.rootPath])), page.items.length, "projects"));
  },
};

const projectsShow: Command = {
  path: ["projects", "show"],
  summary: "One project (id or slug) with its repos",
  usage: "<project>",
  min: 1,
  max: 1,
  client: true,
  flags: [],
  examples: ["agha projects show shop"],
  async run(ctx) {
    const project = await ctx.client.projects.get({ projectId: ctx.args[0]! });
    ctx.print(project, () => detail(project));
  },
};

const projectsUpdate: Command = {
  path: ["projects", "update"],
  summary: "Rename a project or pin its kind (reads the project first, so a write over a newer copy is project_conflict)",
  usage: "<project>",
  min: 1,
  max: 1,
  client: true,
  flags: [
    flag("name", "string", "The new name (the slug and folder stay)", { value: "<name>" }),
    flag("kind", "string", `Pin the kind (${KINDS.join(", ")}); "auto" removes the pin`, { value: "<kind>" }),
  ],
  examples: ["agha projects update shop --name Shop", "agha projects update shop --kind auto"],
  async run(ctx) {
    const name = ctx.flags.string("name");
    const kind = ctx.flags.string("kind");
    if (name === undefined && kind === undefined) {
      throw new UsageError("give --name or --kind");
    }
    if (kind !== undefined && kind !== "auto" && !KINDS.includes(kind)) {
      throw new UsageError(`--kind ${kind}: one of ${KINDS.join(", ")}, auto`);
    }
    const current = await ctx.client.projects.get({ projectId: ctx.args[0]! });
    const project = await ctx.client.projects.update({
      projectId: current.id,
      ...(name === undefined ? {} : { name }),
      ...(kind === undefined ? {} : { kind: kind === "auto" ? null : (kind as never) }),
      expectedUpdatedAt: current.updatedAt,
    });
    ctx.print(project, () => detail(project));
  },
};

const projectsRm: Command = {
  path: ["projects", "rm"],
  summary: "Remove a project and the folder the engine made for it (linked repos stay where they are)",
  usage: "<project>",
  min: 1,
  max: 1,
  client: true,
  flags: [flag("yes", "boolean", "Do not ask", { short: "y" })],
  examples: ["agha projects rm shop --yes"],
  async run(ctx) {
    await confirm(ctx, `remove project ${ctx.args[0]}?`, "not removed");
    await ctx.client.projects.remove({ projectId: ctx.args[0]! });
    ctx.print({}, () => `removed ${ctx.args[0]}`);
  },
};

const reposLs: Command = {
  path: ["projects", "repos", "ls"],
  summary: "The repos of a project, in order",
  usage: "<project>",
  min: 1,
  max: 1,
  client: true,
  flags: [],
  examples: ["agha projects repos ls shop"],
  async run(ctx) {
    const page = await ctx.client.projects.repos.list({ projectId: ctx.args[0]! });
    ctx.print(page, () => reposTable(page.items));
  },
};

type SharedFolderRow = { path: string; projects: readonly { id: string; name: string }[] };
const sharedTable = (folders: readonly SharedFolderRow[]): string => orNone(renderTable(["path", "projects"], folders.map((f) => [f.path, f.projects.map((p) => p.name).join(", ")])), folders.length, "shared folders");

const foldersShared: Command = {
  path: ["projects", "folders", "shared"],
  summary: "Folders that two or more projects share",
  usage: "[--exclude <project>]",
  min: 0,
  max: 0,
  client: true,
  flags: [flag("exclude", "string", "Leave out the folders this project already holds", { value: "<project>" })],
  examples: ["agha projects folders shared", "agha projects folders shared --exclude shop"],
  async run(ctx) {
    const exclude = ctx.flags.string("exclude");
    const page = await ctx.client.projects.folders.shared({ ...(exclude === undefined ? {} : { excludeProjectId: exclude }) });
    ctx.print(page, () => sharedTable(page.items));
  },
};

const reposAdd: Command = {
  path: ["projects", "repos", "add"],
  summary: "Add a repo to a project: link a folder, or clone a url (https://, ssh://, user@host:path, or --clone) into the project's repos folder",
  usage: "<project> [path-or-url]",
  min: 1,
  max: 2,
  client: true,
  flags: [
    flag("name", "string", "The repo's name in the project (default the folder's name, or the url's last segment without .git)", { value: "<name>" }),
    flag("clone", "string", "A url to clone (instead of a path; --url is the server address)", { value: "<url>" }),
  ],
  examples: ["agha projects repos add shop /work/shop-web --name web", "agha projects repos add shop https://github.com/acme/shop-web.git"],
  async run(ctx) {
    const name = ctx.flags.string("name");
    const given = ctx.flags.string("clone");
    const arg = ctx.args[1];
    if ((given === undefined) === (arg === undefined)) {
      throw new UsageError("give a path or url, or --clone (exactly one)");
    }
    const url = given ?? (arg !== undefined && URL_FORM.test(arg) ? arg : undefined);
    const where = url === undefined ? { path: arg! } : { url };
    const repo = await ctx.client.projects.repos.add({ projectId: ctx.args[0]!, ...where, ...(name === undefined ? {} : { name }) });
    ctx.print(repo, () => reposTable([repo]));
  },
};

const reposRm: Command = {
  path: ["projects", "repos", "rm"],
  summary: "Take a repo out of a project (a linked folder is never touched; a clone the engine made is deleted, a dirty one only with --force)",
  usage: "<project> <repo>",
  min: 2,
  max: 2,
  client: true,
  flags: [flag("force", "boolean", "Delete a clone with uncommitted files too")],
  examples: ["agha projects repos rm shop web", "agha projects repos rm shop web --force"],
  async run(ctx) {
    await ctx.client.projects.repos.remove({ projectId: ctx.args[0]!, repoId: ctx.args[1]!, ...(ctx.flags.bool("force") ? { force: true } : {}) });
    ctx.print({}, () => `removed ${ctx.args[1]} from ${ctx.args[0]}`);
  },
};

const reposRedetect: Command = {
  path: ["projects", "repos", "redetect"],
  summary: "Probe a repo again (a folder that became a git working tree is git now)",
  usage: "<project> <repo>",
  min: 2,
  max: 2,
  client: true,
  flags: [],
  examples: ["agha projects repos redetect shop web"],
  async run(ctx) {
    const repo = await ctx.client.projects.repos.redetect({ projectId: ctx.args[0]!, repoId: ctx.args[1]! });
    ctx.print(repo, () => reposTable([repo]));
  },
};

const peopleLs: Command = {
  path: ["projects", "people", "ls"],
  summary: "The people with a role on a project (the owner is implicit and not listed)",
  usage: "<project>",
  min: 1,
  max: 1,
  client: true,
  flags: [],
  examples: ["agha projects people ls shop"],
  async run(ctx) {
    const page = await ctx.client.projects.people.list({ projectId: ctx.args[0]! });
    ctx.print(page, () => peopleTable(page.items));
  },
};

const peopleAdd: Command = {
  path: ["projects", "people", "add"],
  summary: `Give a person a role on a project, or change theirs (${ROLES.join(", ")}; default ${ProjectRole.enum.viewer})`,
  usage: "<project> <person>",
  min: 2,
  max: 2,
  client: true,
  flags: [flag("role", "string", `The role (${ROLES.join(", ")}); default ${ProjectRole.enum.viewer}`, { value: "<role>" })],
  examples: [`agha projects people add shop ana --role ${ProjectRole.enum.editor}`],
  async run(ctx) {
    const role = ctx.flags.string("role");
    if (role !== undefined && !ROLES.includes(role)) {
      throw new UsageError(`--role ${role}: one of ${ROLES.join(", ")}`);
    }
    const person = await ctx.client.projects.people.add({ projectId: ctx.args[0]!, person: ctx.args[1]!, ...(role === undefined ? {} : { role: role as ProjectRoleName }) });
    ctx.print(person, () => peopleTable([person]));
  },
};

const peopleRm: Command = {
  path: ["projects", "people", "rm"],
  summary: "Take a person off a project (the owner cannot be removed)",
  usage: "<project> <person>",
  min: 2,
  max: 2,
  client: true,
  flags: [],
  examples: ["agha projects people rm shop ana"],
  async run(ctx) {
    await ctx.client.projects.people.remove({ projectId: ctx.args[0]!, person: ctx.args[1]! });
    ctx.print({}, () => `removed ${ctx.args[1]} from ${ctx.args[0]}`);
  },
};

const workspacesCreate: Command = {
  path: ["projects", "workspaces", "create"],
  summary: "Make a task folder: a git worktree per git repo (on a branch of the task's name) and a link to each folder repo",
  usage: "<project> <name>",
  min: 2,
  max: 2,
  client: true,
  flags: [
    flag("repo", "list", "A repo of the project to include (repeatable; default all)", { value: "<repo>" }),
    flag("branch", "string", "The branch of every worktree (default the name)", { value: "<branch>" }),
    flag("base", "string", "What a new branch starts from (default the head of the repo)", { value: "<ref>" }),
    flag("no-folders", "boolean", "Do not link the folder repos"),
    flag("parent", "string", "What made this folder, <kind>:<id> (task_folder or session); writes a lineage row", { value: "<kind:id>" }),
    flag("origin", "string", `How the folder came to be, for the lineage row (${LINEAGE_ORIGINS.join(", ")}; default ${LineageOrigin.Cli} with --parent)`, { value: "<origin>" }),
    flag("share", "list", "A gitignored folder of each repo to link into every new worktree (repeatable)", { value: "<dir>" }),
    flag("setup", "string", "A setup command for each new worktree; the backend never runs it, each repo reports its state (none, approved, needs_approval, refused); approve it with `projects workspaces setup approve`", { value: "<command>" }),
  ],
  examples: ["agha projects workspaces create shop fix-login --repo api --branch fix/login"],
  async run(ctx) {
    const repos = ctx.flags.list("repo");
    const branch = ctx.flags.string("branch");
    const base = ctx.flags.string("base");
    const setup = ctx.flags.string("setup");
    const parentText = ctx.flags.string("parent");
    const originText = ctx.flags.string("origin");
    const origin = originText === undefined ? LineageOrigin.Cli : LINEAGE_ORIGINS.find((o) => o === originText);
    if (origin === undefined) throw new UsageError(`--origin is one of ${LINEAGE_ORIGINS.join(", ")}`);
    const shared = ctx.flags.list("share");
    const made = await ctx.client.projects.workspaces.create({
      projectId: ctx.args[0]!,
      name: ctx.args[1]!,
      ...(repos.length === 0 ? {} : { repos }),
      ...(branch === undefined ? {} : { branch }),
      ...(base === undefined ? {} : { base }),
      ...(ctx.flags.bool("no-folders") ? { includeFolders: false } : {}),
      ...(parentText === undefined ? {} : { parent: parentOf(parentText), origin }),
      ...(setup === undefined ? {} : { setup }),
      ...(shared.length === 0 ? {} : { sharedDirectories: shared }),
    });
    ctx.print(made, () => workspacesTable([made]));
  },
};

const workspacesSetupApprove: Command = {
  path: ["projects", "workspaces", "setup", "approve"],
  summary: "Approve a setup command for one repo of a project: its hash is stored, and a create with the same text reports it approved",
  usage: "<project> <repo> <command...>",
  min: 3,
  max: Infinity,
  client: true,
  flags: [],
  examples: ["agha projects workspaces setup approve shop api bun install"],
  async run(ctx) {
    const approved = await ctx.client.projects.workspaces.setupApprove({ projectId: ctx.args[0]!, repo: ctx.args[1]!, command: ctx.args.slice(2).join(" ") });
    ctx.print(approved, () => renderTable(["repo", "hash"], [[approved.repo, approved.hash]]));
  },
};

const workspacesRecreate: Command = {
  path: ["projects", "workspaces", "recreate"],
  summary: "Bring back a task folder whose folder is gone: its worktrees are added again on their recorded branches",
  usage: "<project> <name>",
  min: 2,
  max: 2,
  client: true,
  flags: [],
  examples: ["agha projects workspaces recreate shop fix-login"],
  async run(ctx) {
    const made = await ctx.client.projects.workspaces.recreate({ projectId: ctx.args[0]!, name: ctx.args[1]! });
    ctx.print(made, () => workspacesTable([made]));
  },
};

const workspacesLs: Command = {
  path: ["projects", "workspaces", "ls"],
  summary: "The task folders of a project, with their repos and whether they are dirty, then the other worktrees git lists",
  usage: "<project>",
  min: 1,
  max: 1,
  client: true,
  flags: [],
  examples: ["agha projects workspaces ls shop"],
  async run(ctx) {
    const page = await ctx.client.projects.workspaces.list({ projectId: ctx.args[0]! });
    ctx.print(page, () => {
      const external = (page.external ?? []) as readonly ExternalRow[];
      const other = external.length === 0 ? [] : ["", "Other worktrees (made outside the app, read-only)", externalTable(external)];
      const warned = (page.warnings ?? []).map((line) => `warning: ${line}`);
      return [workspacesTable(page.items), ...other, ...warned].join("\n");
    });
  },
};

const workspacesLineage: Command = {
  path: ["projects", "workspaces", "lineage"],
  summary: "The lineage rows of a project: which parent made which task folder, how, and who asked",
  usage: "<project>",
  min: 1,
  max: 1,
  client: true,
  flags: [],
  examples: ["agha projects workspaces lineage shop"],
  async run(ctx) {
    const page = await ctx.client.projects.workspaces.lineage({ projectId: ctx.args[0]! });
    ctx.print(page, () => lineageTable(page.items));
  },
};

type StatusRow = { readonly name: string; readonly phase: string; readonly freshness: string; readonly repos: readonly { readonly name: string; readonly branch: string | null; readonly headId: string | null; readonly dirtyCount: number; readonly ahead: number | null; readonly behind: number | null }[] };

const workspacesStatusTable = (folders: readonly StatusRow[]): string =>
  orNone(
    renderTable(
      ["workspace", "phase", "repo", "branch", "head", "dirty", "ahead/behind", "freshness"],
      folders.flatMap((f) => f.repos.map((r) => [f.name, f.phase, r.name, r.branch ?? "-", r.headId === null ? "-" : r.headId.slice(0, 8), r.dirtyCount, r.ahead === null || r.behind === null ? "-" : `${r.ahead}/${r.behind}`, f.freshness])),
    ),
    folders.length,
    "task folders",
  );

const workspacesStatus: Command = {
  path: ["projects", "workspaces", "status"],
  summary: "The git state of the task folders of a project: branch, head, dirty count, and commits ahead of and behind the base",
  usage: "<project> [name]",
  min: 1,
  max: 2,
  client: true,
  flags: [flag("refresh", "boolean", "Read git now instead of answering from the host snapshot")],
  examples: ["agha projects workspaces status shop", "agha projects workspaces status shop fix-login --refresh"],
  async run(ctx) {
    const name = ctx.args[1];
    const page = await ctx.client.projects.workspaces.status({ projectId: ctx.args[0]!, ...(name === undefined ? {} : { name }), ...(ctx.flags.bool("refresh") ? { refresh: true } : {}) });
    ctx.print(page, () => workspacesStatusTable(page.items));
  },
};

const workspacesRm: Command = {
  path: ["projects", "workspaces", "rm"],
  summary: "Remove a task folder and its worktrees (a dirty or unmerged one only with --force; one a session works in never)",
  usage: "<project> <name>",
  min: 2,
  max: 2,
  client: true,
  flags: [flag("force", "boolean", "Remove a dirty or unmerged folder too")],
  examples: ["agha projects workspaces rm shop fix-login --force"],
  async run(ctx) {
    const removed = await ctx.client.projects.workspaces.remove({ projectId: ctx.args[0]!, name: ctx.args[1]!, ...(ctx.flags.bool("force") ? { force: true } : {}) });
    ctx.print(removed, () => [`removed ${ctx.args[1]} from ${ctx.args[0]}`, ...removed.repos.map((one) => `branch ${one.branch.name ?? "(detached)"}: ${"deleted" in one.branch ? "deleted" : `kept (${one.branch.reason})`}`)].join("\n"));
  },
};

const cliWorkspaceName = (projectId: string, childId: string): string =>
  childId.startsWith(`${projectId}/`) ? childId.slice(projectId.length + 1) : childId;

type LiveWorkspaceRow = {
  readonly name: string;
  readonly phase: string;
  readonly dirty: boolean;
  readonly unmerged: boolean;
  readonly sessions: readonly string[];
  readonly repos: readonly { readonly name: string; readonly branch: string | null; readonly worktree?: boolean }[];
};

const cliDisposition = (live: LiveWorkspaceRow | undefined): string => {
  if (live === undefined || live.phase === TaskFolderPhase.Missing) return "removed";
  if (live.unmerged) return "unmerged";
  if (live.dirty) return "dirty";
  if (live.sessions.length > 0 || live.phase !== TaskFolderPhase.Ready) return "in_use";
  return "merged_clean";
};

const workspacesLog: Command = {
  path: ["projects", "workspaces", "log"],
  summary: "Per-session worktree log: every task folder created by each session with its branch and live status (merged_clean, unmerged, dirty, in_use, removed)",
  usage: "<project>",
  min: 1,
  max: 1,
  client: true,
  flags: [flag("session", "string", "Filter to worktrees created by this session id", { value: "<id>" })],
  examples: ["agha projects workspaces log shop", "agha projects workspaces log shop --session sess_123"],
  async run(ctx) {
    const project = await ctx.client.projects.get({ projectId: ctx.args[0]! });
    const sessionFilter = ctx.flags.string("session");
    const [lineagePage, listPage, sessionsPage] = await Promise.all([
      ctx.client.projects.workspaces.lineage({ projectId: project.id }),
      ctx.client.projects.workspaces.list({ projectId: project.id }),
      ctx.client.sessions.list({ projectId: project.id, limit: 200 }),
    ]);
    const liveByName = new Map<string, LiveWorkspaceRow>(listPage.items.map((w) => [w.name, w]));
    const titles = new Map(sessionsPage.items.map((s) => [s.id, s.title]));
    const seen = new Map<string, { workspace: string; parentKind: string; parentId: string; sessionTitle: string | null; branch: string | null; disposition: string; createdAt: string }>();
    for (const row of lineagePage.items) {
      if (row.child.kind !== LineageKind.TaskFolder) continue;
      if (sessionFilter !== undefined && (row.parent.kind !== LineageKind.Session || row.parent.id !== sessionFilter)) continue;
      const workspace = cliWorkspaceName(project.id, row.child.id);
      const key = `${row.parent.kind}:${row.parent.id}:${workspace}`;
      const live = liveByName.get(workspace);
      const branch = live?.repos.find((r) => r.branch !== null)?.branch ?? row.checkouts?.find((c) => c.branch !== null)?.branch ?? null;
      const prev = seen.get(key);
      if (prev === undefined) {
        seen.set(key, {
          workspace,
          parentKind: row.parent.kind,
          parentId: row.parent.id,
          sessionTitle: row.parent.kind === LineageKind.Session ? (titles.get(row.parent.id) ?? null) : null,
          branch,
          disposition: cliDisposition(live),
          createdAt: row.createdAt,
        });
      } else {
        if (row.createdAt < prev.createdAt) prev.createdAt = row.createdAt;
        if (prev.branch === null && branch !== null) prev.branch = branch;
      }
    }
    const entries = [...seen.values()].sort((a, b) => b.createdAt.localeCompare(a.createdAt) || a.workspace.localeCompare(b.workspace));
    const payload = { projectId: project.id, sessionFilter: sessionFilter ?? null, items: entries };
    ctx.print(payload, () =>
      orNone(
        renderTable(
          ["session", "title", "workspace", "branch", "status", "created at"],
          entries.map((e) => [
            e.parentKind === LineageKind.Session ? e.parentId : `${e.parentKind}:${e.parentId}`,
            e.sessionTitle ?? "-",
            e.workspace,
            e.branch ?? "-",
            e.disposition,
            e.createdAt,
          ]),
        ),
        entries.length,
        "logged worktrees",
      ),
    );
  },
};

const workspacesPrune: Command = {
  path: ["projects", "workspaces", "prune"],
  summary: "Clean up all merged, clean, inactive task folders in one call (preserving unmerged, dirty, and active ones)",
  usage: "<project>",
  min: 1,
  max: 1,
  client: true,
  flags: [
    flag("session", "string", "Prune only task folders created by this session id", { value: "<id>" }),
    flag("dry-run", "boolean", "List which task folders would be removed without deleting them"),
  ],
  examples: ["agha projects workspaces prune shop", "agha projects workspaces prune shop --session sess_123 --dry-run"],
  async run(ctx) {
    const project = await ctx.client.projects.get({ projectId: ctx.args[0]! });
    const sessionFilter = ctx.flags.string("session");
    const dryRun = ctx.flags.bool("dry-run");
    const [listPage, lineagePage] = await Promise.all([
      ctx.client.projects.workspaces.list({ projectId: project.id }),
      sessionFilter === undefined ? Promise.resolve(null) : ctx.client.projects.workspaces.lineage({ projectId: project.id }),
    ]);
    const allowed =
      lineagePage === null
        ? null
        : new Set(
            lineagePage.items
              .filter((r) => r.child.kind === LineageKind.TaskFolder && r.parent.kind === LineageKind.Session && r.parent.id === sessionFilter)
              .map((r) => cliWorkspaceName(project.id, r.child.id)),
          );
    const eligible: string[] = [];
    const skipped: { name: string; reason: string; branch: string | null }[] = [];
    for (const ws of listPage.items) {
      if (allowed !== null && !allowed.has(ws.name)) continue;
      if (ws.phase === TaskFolderPhase.Missing) continue;
      const branch = ws.repos.find((r) => r.branch !== null)?.branch ?? null;
      if (ws.sessions.length > 0 || ws.phase !== TaskFolderPhase.Ready) {
        skipped.push({ name: ws.name, reason: "in_use", branch });
      } else if (ws.unmerged) {
        skipped.push({ name: ws.name, reason: "unmerged", branch });
      } else if (ws.dirty) {
        skipped.push({ name: ws.name, reason: "dirty", branch });
      } else {
        eligible.push(ws.name);
      }
    }
    if (dryRun) {
      const out = { dryRun: true, sessionFilter: sessionFilter ?? null, wouldRemove: eligible, removed: [] as string[], skipped };
      ctx.print(out, () => {
        const lines = [
          eligible.length === 0 ? "would remove: none" : `would remove (${eligible.length}): ${eligible.join(", ")}`,
          ...skipped.map((s) => `kept ${s.name}: ${s.reason}`),
        ];
        return lines.join("\n");
      });
      return;
    }
    const removed: string[] = [];
    for (const name of eligible) {
      await ctx.client.projects.workspaces.remove({ projectId: project.id, name });
      removed.push(name);
    }
    const out = { dryRun: false, sessionFilter: sessionFilter ?? null, removed, skipped };
    ctx.print(out, () => {
      const lines = [
        removed.length === 0 ? "removed: none" : `removed (${removed.length}): ${removed.join(", ")}`,
        ...skipped.map((s) => `kept ${s.name}: ${s.reason}`),
      ];
      return lines.join("\n");
    });
  },
};

export const PROJECT_COMMANDS: readonly Command[] = [projectsCreate, projectsAdd, projectsLs, projectsShow, projectsUpdate, projectsRm, reposLs, foldersShared, reposAdd, reposRm, reposRedetect, peopleLs, peopleAdd, peopleRm, workspacesCreate, workspacesSetupApprove, workspacesRecreate, workspacesLs, workspacesLineage, workspacesLog, workspacesStatus, workspacesRm, workspacesPrune];
