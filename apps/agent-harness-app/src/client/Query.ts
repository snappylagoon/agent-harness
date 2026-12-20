import { QueryClient, QueryClientProvider, QueryObserver } from "@tanstack/react-query";

/** Re-exported so the DOM tests can mount a hook under the same provider the app uses. */
export { QueryClientProvider, QueryObserver };

import { isAgentError } from "@agent-harness/client-sdk";

// The TanStack Query setup every screen shares, and the key factory. A key is built here and nowhere else, so two screens that read the
// same thing share one cache entry and a mutation invalidates by the same prefix.

/** Codes that retrying cannot fix: a missing thing, a refusal, a bad request. */
const NO_RETRY = /_not_found$|^invalid_|_forbidden$|^unauthenticated$|^unsupported$|^not_scripted$/;

/** How long a read stays fresh before a screen asks again. The bus still marks a list stale the moment it changes, so a long window only spares the reads nothing changed. */
export const STALE_MS = { default: 5_000, slow: 60_000, models: 300_000 } as const;

export function createQueryClient(): QueryClient {
  return new QueryClient({
    defaultOptions: {
      queries: {
        staleTime: STALE_MS.default,
        refetchOnWindowFocus: true,
        retry: (count, error) => count < 2 && !(isAgentError(error) && NO_RETRY.test(error.code)),
      },
    },
  });
}

export const keys = {
  browser: {
    all: ["browser"] as const,
    grants: (sessionId: string) => ["browser", "grants", sessionId] as const,
    captures: (sessionId: string) => ["browser", "captures", sessionId] as const,
    capture: (sessionId: string, captureId: string) => ["browser", "capture", sessionId, captureId] as const,
  },
  automation: {
    all: ["automation"] as const,
    list: (sessionId: string) => ["automation", "scripts", sessionId] as const,
    get: (scriptId: string, revision?: number) => ["automation", "script", scriptId, revision ?? "latest"] as const,
    runs: (sessionId: string) => ["automation", "runs", sessionId] as const,
    run: (runId: string) => ["automation", "run", runId] as const,
    artifacts: (runId: string) => ["automation", "artifacts", runId] as const,
    grants: (sessionId: string) => ["automation", "grants", sessionId] as const,
  },
  /** What the host says about itself (`meta.info`): the features a client reads (terminals). */
  meta: { info: ["meta", "info"] as const, whoami: ["meta", "whoami"] as const },
  /** The host's dictation (`speech.status`, asked per model address): the composer's button and the Voice settings read it; invalidate `speech.all` to read it again. */
  speech: { all: ["speech"] as const, status: (model: string) => ["speech", "status", model] as const },
  /** The computer status of a session (`computer.status`): the stop control and Settings > Computer read it; invalidate `computer.all` to read it again. */
  computer: { all: ["computer"] as const, status: (sessionId: string) => ["computer", "status", sessionId] as const, host: ["computer", "status", "host"] as const },
  /** The subscription harnesses of the host (`harnesses.status`): the Harnesses settings; a Refresh writes the answer here. */
  harnesses: { status: ["harnesses", "status"] as const, models: ["harnesses", "models"] as const },
  /** The transcription models the host serves (`ai.transcriptions.models`): the Voice settings' picker. */
  transcriptionModels: ["ai", "transcriptions", "models"] as const,
  models: ["models"] as const,
  /** The model a session's row names when it has no label (`useRowModel`): outside `sessions`, so a session event does not read it again for every row of the sidebar. */
  rowModel: (sessionId: string) => ["row-model", sessionId] as const,
  /** The estimated token counts of some texts (`tokens.count`): the live count under a text field. */
  tokens: { count: (texts: readonly string[]) => ["tokens", "count", texts] as const },
  /** The model catalogue's rows (`model_catalogue.read`): a successful edit reads them and `keys.models` again. */
  modelCatalogue: { all: ["model_catalogue"] as const },
  /** The agents of the catalogue (`agents.list`): the composer's picker. */
  agentCatalogue: ["agents", "list"] as const,
  /** The delegates shared by the hierarchy, transcript and tab picker (`sessions.delegates`): of one chat, or of a whole project. */
  agents: {
    all: ["delegates"] as const,
    of: (scope: { readonly sessionId?: string | null; readonly projectId?: string | null }) => ["delegates", scope.sessionId ?? null, scope.projectId ?? null] as const,
  },
  sessions: {
    all: ["sessions"] as const,
    list: (filter: { readonly search?: string; readonly project?: string } = {}) => ["sessions", "list", filter] as const,
    /** Every list of sessions whatever its filter (the prefix of `list`): what a created session makes stale, with no read of one session's own queries. */
    lists: ["sessions", "list"] as const,
    /** The few sessions "Last used" of the new-session landing shows (one small page, newest activity first). */
    recent: (project: string) => ["sessions", "recent", project] as const,
    /** Every archived (closed) session with the project each is bound to: the Archived page of the Sessions settings. */
    archived: ["sessions", "archived"] as const,
    /** Prefix of every `sessions.attention` query: invalidated on turn state changes and `sessions.mark_seen`. */
    attentionAll: ["sessions", "attention"] as const,
    /** The attention tier of each session of a project (`sessions.attention`), for the sidebar's row indicators and Smart sort; under `sessions`, so turn, approval and session events refresh it. */
    attention: (project: string) => ["sessions", "attention", project] as const,
    get: (sessionId: string) => ["sessions", "get", sessionId] as const,
    root: (sessionId: string | null) => ["sessions", "root", sessionId] as const,
    /** A session's own settings layer and what it runs with (`sessions.settings.get`). */
    settings: (sessionId: string) => ["sessions", "settings", sessionId] as const,
    timelines: (sessionId: string) => ["sessions", "timelines", sessionId] as const,
    /** The agent a session is bound to, and its past bindings (`sessions.agent.get`, `sessions.agent.history`). */
    agent: (sessionId: string) => ["sessions", "agent", sessionId] as const,
    /** The project and task folder a session is bound to, and the folder writer (`sessions.project.get`): the task folder chip of the composer. */
    project: (sessionId: string) => ["sessions", "project", sessionId] as const,
    agentHistory: (sessionId: string) => ["sessions", "agent", sessionId, "history"] as const,
    /** What each turn changed in the working folder (`sessions.turn_changes.list`); under `sessions`, so the refresh of a turn that ended reads it again. */
    turnChanges: (sessionId: string) => ["sessions", "turn_changes", sessionId] as const,
    /** What the branch of each repo of the task folder changed since its base (`sessions.branch_changes.list`); under `sessions`, so the refresh of a turn that ended reads it again. */
    branchChanges: (sessionId: string) => ["sessions", "branch_changes", sessionId] as const,
    /** The git branches of each repo the session works in (`sessions.branches.list`); under `sessions`, so the refresh of a turn that ended reads it again. */
    gitBranches: (sessionId: string) => ["sessions", "git_branches", sessionId] as const,
    transcript: (sessionId: string, timelineId: string | null) => ["sessions", "transcript", sessionId, timelineId] as const,
    /** The chat's whole thread of a timeline (`null`: the active one), every page of `sessions.transcript`: its own key, the sub-agent rows read the first page of the same session under `transcript`. */
    thread: (sessionId: string, timelineId: string | null) => ["sessions", "thread", sessionId, timelineId] as const,
    turns: (sessionId: string, timelineId: string) => ["sessions", "turns", sessionId, timelineId] as const,
    /** The messages waiting behind the running turn (`turns.queue.list`). */
    queue: (sessionId: string) => ["sessions", "queue", sessionId] as const,
    /** Under `sessions`, so what refreshes the chat (a turn ended, the model changed) refreshes the meter. */
    context: (sessionId: string, timelineId: string | null) => ["sessions", "context", sessionId, timelineId] as const,
    /** Broad fallback prefixes for a turn event without session identity. The bus scopes these with data.session_id when present. */
    boundary: [["sessions", "thread"], ["sessions", "timelines"], ["sessions", "turns"], ["sessions", "queue"], ["sessions", "get"], ["sessions", "context"], ["sessions", "list"]] as const,
    /** The same queries of ONE session: what the chat of that session reads again at a boundary. */
    boundaryOf: (sessionId: string) => [["sessions", "thread", sessionId], ["sessions", "timelines", sessionId], ["sessions", "turns", sessionId], ["sessions", "queue", sessionId], ["sessions", "get", sessionId], ["sessions", "context", sessionId]] as const,
    /** Every session's turn changes and branch changes (the prefixes of `turnChanges` and `branchChanges`): the host's `turn_changes.recorded`. */
    changesAll: [["sessions", "turn_changes"], ["sessions", "branch_changes"]] as const,
  },
  /** What the host serves for the app's slots (`ui.contributions.list`). */
  ui: {
    all: ["ui"] as const,
    contributions: ["ui", "contributions"] as const,
    list: (preview: boolean, safe: boolean) => ["ui", "contributions", { preview, safe }] as const,
    plugins: ["ui", "plugins"] as const,
  },
  /** The inbox (`notifications.list`): every `notification.*` event of the bus invalidates it. */
  notifications: {
    all: ["notifications"] as const,
    list: ["notifications", "list"] as const,
    settings: ["notifications", "settings"] as const,
    hookScripts: ["notifications", "hook-scripts"] as const,
  },
  approvals: {
    all: ["approvals"] as const,
    waiting: ["approvals", "waiting"] as const,
    /** `approvals.inbox`: the asks the caller may run, with their live claims; the four `approval.*` events invalidate `all`. */
    inbox: ["approvals", "inbox"] as const,
    list: (sessionId: string) => ["approvals", "list", sessionId] as const,
  },
  files: {
    all: ["files"] as const,
    list: (sessionId: string) => ["files", "list", sessionId] as const,
    get: (fileId: string) => ["files", "get", fileId] as const,
    units: (fileId: string, from: number) => ["files", "units", fileId, from] as const,
    /** The project file explorer (`files.tree`): the roots of a project, one folder level of it, and the prefix of both (a refresh invalidates it). */
    // a session bound to a task folder sees other roots than the project: its id is in the key (null: none), so the two never share an entry
    treeOf: (projectId: string) => ["files", "tree", projectId] as const,
    roots: (projectId: string, sessionId: string | null = null) => ["files", "tree", projectId, "roots", sessionId] as const,
    folder: (projectId: string, path: string, sessionId: string | null = null) => ["files", "tree", projectId, "folder", sessionId, path] as const,
    /** The composer's `@` search (`files.find`): the raw result of one query in one session, for one kind (null: both). Always fetched fresh (staleTime 0). */
    find: (sessionId: string, kind: "file" | "folder" | null, query: string) => ["files", "find", sessionId, kind, query] as const,
    /** The file viewer (`files.view`): the text of one file of a project, and the prefix of all of a project's (a refresh invalidates it). */
    viewOf: (projectId: string) => ["files", "view", projectId] as const,
    view: (projectId: string, path: string, sessionId: string | null = null) => ["files", "view", projectId, sessionId, path] as const,
  },
  memory: {
    all: ["memory"] as const,
    facts: (sessionId: string, superseded: boolean) => ["memory", "facts", sessionId, superseded] as const,
    history: (memoryId: string) => ["memory", "history", memoryId] as const,
    labels: ["memory", "labels"] as const,
  },
  tree: {
    all: ["tree"] as const,
    children: (sessionId: string) => ["tree", "children", sessionId] as const,
    summaries: (sessionId: string, timelineId: string | null) => ["tree", "summaries", sessionId, timelineId] as const,
  },
  usage: {
    accounts: ["usage", "accounts"] as const,
    accountOrder: ["usage", "account-order"] as const,
    all: ["usage"] as const,
    session: (sessionId: string) => ["usage", "session", sessionId] as const,
    turns: (sessionId: string) => ["usage", "turns", sessionId] as const,
    calls: (sessionId: string, turnId: string) => ["usage", "calls", sessionId, turnId] as const,
    report: (groupBy: string, labelKey: string) => ["usage", "report", groupBy, labelKey] as const,
    active: ["usage", "active"] as const,
  },
  config: {
    all: ["config"] as const,
    describe: ["config", "describe"] as const,
    doctor: ["config", "doctor"] as const,
    keys: ["config", "keys"] as const,
    explain: (key: string, sessionType: string) => ["config", "explain", key, sessionType] as const,
    types: ["config", "types"] as const,
    typeSettings: (code: string) => ["config", "type-settings", code] as const,
  },
  /** What the composer's pickers and the "+" menu list (`commands.list`, `skills.list`, `tools.list`, `plugins.list`); a session's own lists are under its id. */
  commands: {
    list: (sessionId: string | null) => ["commands", "list", sessionId] as const,
    skills: ["commands", "skills"] as const,
    tools: (sessionId: string | null) => ["commands", "tools", sessionId] as const,
    /** Every session's tools query (the prefix of `tools(sessionId)`): one invalidation covers them all, e.g. on `tool_groups.changed`. */
    toolsAll: ["commands", "tools"] as const,
    /** The prefix of the tool group queries (`tool_groups.list`); the Tools tab's queries extend it. */
    toolGroups: ["commands", "tool-groups"] as const,
    /** The browser access profile queries (`browser_profiles.list`, `.get`); `browser_profiles.changed` invalidates it. */
    browserProfiles: ["commands", "browser-profiles"] as const,
    /** The computer access profile queries (`computer_profiles.list`, `.get`); `computer_profiles.changed` invalidates it. */
    computerProfiles: ["commands", "computer-profiles"] as const,
    plugins: ["commands", "plugins"] as const,
    /** The community catalogue (`plugins.catalogue.list`: the Browse view of Extensions) and the community gate (`plugins.community_gate.get`); every install, update, removal and gate change invalidates both. */
    communityCatalogue: ["commands", "community-catalogue"] as const,
    communityGate: ["commands", "community-gate"] as const,
    /** The Prompts tab's library (`commands.list` with no session), one prompt's file (`commands.get`) and its export (`commands.export`); a save, an import or a delete invalidates `["commands"]`, so the composer's lists follow. */
    library: ["commands", "library"] as const,
    file: (id: string) => ["commands", "file", id] as const,
    exported: (id: string) => ["commands", "exported", id] as const,
    /** One skill in full, or one tool with its schemas (`skills.get`, `tools.get`): what the inspect dialog reads. */
    skill: (name: string) => ["commands", "skill", name] as const,
    tool: (name: string) => ["commands", "tool", name] as const,
  },
  /** The prompts of the engine's operations (`prompts.*`): the list, and one in full. */
  prompts: {
    all: ["prompts"] as const,
    list: ["prompts", "list"] as const,
    get: (id: string) => ["prompts", "get", id] as const,
  },
  /** The version history of the file-backed documents (`versions.*`): the keys of a kind, the versions of a key, and one version in full (`v` is a number or `latest`). */
  versions: {
    all: ["versions"] as const,
    keys: (kind: string) => ["versions", kind, "keys"] as const,
    list: (kind: string, key: string) => ["versions", kind, "list", key] as const,
    get: (kind: string, key: string, v: number | string) => ["versions", kind, "get", key, v] as const,
  },
  /** The operations' table (`operations.catalogue`) and a session's runs of them (`sessions.operations.list`, filtered and paged). */
  operations: {
    all: ["operations"] as const,
    catalogue: ["operations", "catalogue"] as const,
    runs: (sessionId: string, filter: object) => ["operations", "runs", sessionId, filter] as const,
  },
  /** The folders given to the file tools (`workspace.folders.*`). */
  workspaceFolders: ["workspace", "folders"] as const,
  /** The folder list of one chat (`session.folders.list`): the rows and the project-folders flag. `sessionFoldersAll` is the prefix of every chat's list (an event names the session only). */
  sessionFoldersAll: ["session", "folders"] as const,
  sessionFolders: (sessionId: string) => ["session", "folders", sessionId] as const,
  /** The projects (`projects.*`): the list of the Projects tab and one project with its repos. */
  projects: {
    all: ["projects"] as const,
    list: ["projects", "list"] as const,
    /** The counts and folders beside each project (`projects.summaries`): refreshed with the sessions too (`useBusInvalidation`). */
    summaries: ["projects", "summaries"] as const,
    get: (id: string) => ["projects", "get", id] as const,
    people: (id: string) => ["projects", "people", id] as const,
    /** The folders (repos) of one project (`projects.repos.list`): what the composer names in a project. */
    repos: (id: string) => ["projects", "repos", id] as const,
    /** The task folders of one project (`projects.workspaces.list`): the Workspaces tab of the right sidebar. */
    workspaces: (id: string) => ["projects", "workspaces", id] as const,
    /** The git state of the task folders of one project (`projects.workspaces.status`). */
    workspaceStatus: (id: string) => ["projects", "workspaces", "status", id] as const,
    /** The git branches of a project's root repos or one task folder (`projects.branches.list`). */
    gitBranches: (id: string, workspace: string | null) => ["projects", "git_branches", id, workspace] as const,
    /** The folders that two or more other projects share (`projects.folders.shared`): the Add folder picker of project `id`. */
    sharedFolders: (excludeProjectId: string) => ["projects", "folders", "shared", excludeProjectId] as const,
  },
  /** The webhooks (`webhooks.*`): the subscriptions and the deliveries of one. */
  webhooks: {
    all: ["webhooks"] as const,
    list: ["webhooks", "list"] as const,
    deliveries: (id: string) => ["webhooks", "deliveries", id] as const,
  },
  /** The issues (the app's tasks): a board of a chat or a project (`issues.list`), one issue and its log. */
  issues: {
    all: ["issues"] as const,
    list: (scope: object) => ["issues", "list", scope] as const,
    get: (id: string) => ["issues", "get", id] as const,
    events: (id: string) => ["issues", "events", id] as const,
  },
  /** The MCP servers of the settings screen (`mcp.servers.*`). */
  mcp: {
    servers: ["mcp", "servers"] as const,
  },
  /** The Skills tab of the settings: the marketplaces, the plugins, what is installed and the imported skill repositories (`marketplace.list`). */
  marketplace: {
    all: ["marketplace"] as const,
    state: ["marketplace", "state"] as const,
  },
  traces: {
    turn: (sessionId: string, turnId: string) => ["traces", "turn", sessionId, turnId] as const,
    lines: (sessionId: string, turnId: string) => ["traces", "lines", sessionId, turnId] as const,
    session: (sessionId: string) => ["traces", "session", sessionId] as const,
  },
} as const;
