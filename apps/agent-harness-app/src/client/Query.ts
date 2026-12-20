import { QueryClient, QueryClientProvider, QueryObserver } from "@tanstack/react-query";

export { QueryClientProvider, QueryObserver };

import { isAgentError } from "@agent-harness/client-sdk";


const NO_RETRY = /_not_found$|^invalid_|_forbidden$|^unauthenticated$|^unsupported$|^not_scripted$/;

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
  meta: { info: ["meta", "info"] as const, whoami: ["meta", "whoami"] as const },
  speech: { all: ["speech"] as const, status: (model: string) => ["speech", "status", model] as const },
  computer: { all: ["computer"] as const, status: (sessionId: string) => ["computer", "status", sessionId] as const, host: ["computer", "status", "host"] as const },
  harnesses: { status: ["harnesses", "status"] as const, models: ["harnesses", "models"] as const },
  transcriptionModels: ["ai", "transcriptions", "models"] as const,
  models: ["models"] as const,
  rowModel: (sessionId: string) => ["row-model", sessionId] as const,
  tokens: { count: (texts: readonly string[]) => ["tokens", "count", texts] as const },
  modelCatalogue: { all: ["model_catalogue"] as const },
  agentCatalogue: ["agents", "list"] as const,
  agents: {
    all: ["delegates"] as const,
    of: (scope: { readonly sessionId?: string | null; readonly projectId?: string | null }) => ["delegates", scope.sessionId ?? null, scope.projectId ?? null] as const,
  },
  sessions: {
    all: ["sessions"] as const,
    list: (filter: { readonly search?: string; readonly project?: string } = {}) => ["sessions", "list", filter] as const,
    lists: ["sessions", "list"] as const,
    recent: (project: string) => ["sessions", "recent", project] as const,
    archived: ["sessions", "archived"] as const,
    attentionAll: ["sessions", "attention"] as const,
    attention: (project: string) => ["sessions", "attention", project] as const,
    get: (sessionId: string) => ["sessions", "get", sessionId] as const,
    root: (sessionId: string | null) => ["sessions", "root", sessionId] as const,
    settings: (sessionId: string) => ["sessions", "settings", sessionId] as const,
    timelines: (sessionId: string) => ["sessions", "timelines", sessionId] as const,
    agent: (sessionId: string) => ["sessions", "agent", sessionId] as const,
    project: (sessionId: string) => ["sessions", "project", sessionId] as const,
    agentHistory: (sessionId: string) => ["sessions", "agent", sessionId, "history"] as const,
    turnChanges: (sessionId: string) => ["sessions", "turn_changes", sessionId] as const,
    branchChanges: (sessionId: string) => ["sessions", "branch_changes", sessionId] as const,
    gitBranches: (sessionId: string) => ["sessions", "git_branches", sessionId] as const,
    transcript: (sessionId: string, timelineId: string | null) => ["sessions", "transcript", sessionId, timelineId] as const,
    reportTurn: (sessionId: string | null, reportId: string) => ["sessions", "transcript", sessionId, "report", reportId] as const,
    thread: (sessionId: string, timelineId: string | null) => ["sessions", "thread", sessionId, timelineId] as const,
    turns: (sessionId: string, timelineId: string) => ["sessions", "turns", sessionId, timelineId] as const,
    queue: (sessionId: string) => ["sessions", "queue", sessionId] as const,
    context: (sessionId: string, timelineId: string | null) => ["sessions", "context", sessionId, timelineId] as const,
    boundary: [["sessions", "thread"], ["sessions", "timelines"], ["sessions", "turns"], ["sessions", "queue"], ["sessions", "get"], ["sessions", "context"], ["sessions", "list"]] as const,
    boundaryOf: (sessionId: string) => [["sessions", "thread", sessionId], ["sessions", "timelines", sessionId], ["sessions", "turns", sessionId], ["sessions", "queue", sessionId], ["sessions", "get", sessionId], ["sessions", "context", sessionId]] as const,
    changesAll: [["sessions", "turn_changes"], ["sessions", "branch_changes"]] as const,
  },
  ui: {
    all: ["ui"] as const,
    contributions: ["ui", "contributions"] as const,
    list: (preview: boolean, safe: boolean) => ["ui", "contributions", { preview, safe }] as const,
    plugins: ["ui", "plugins"] as const,
  },
  notifications: {
    all: ["notifications"] as const,
    list: ["notifications", "list"] as const,
    settings: ["notifications", "settings"] as const,
    hookScripts: ["notifications", "hook-scripts"] as const,
  },
  approvals: {
    all: ["approvals"] as const,
    waiting: ["approvals", "waiting"] as const,
    inbox: ["approvals", "inbox"] as const,
    list: (sessionId: string) => ["approvals", "list", sessionId] as const,
  },
  files: {
    all: ["files"] as const,
    list: (sessionId: string) => ["files", "list", sessionId] as const,
    get: (fileId: string) => ["files", "get", fileId] as const,
    units: (fileId: string, from: number) => ["files", "units", fileId, from] as const,
    treeOf: (projectId: string) => ["files", "tree", projectId] as const,
    roots: (projectId: string, sessionId: string | null = null) => ["files", "tree", projectId, "roots", sessionId] as const,
    folder: (projectId: string, path: string, sessionId: string | null = null) => ["files", "tree", projectId, "folder", sessionId, path] as const,
    find: (scope: { readonly sessionId: string } | { readonly projectId: string }, kind: "file" | "folder" | null, query: string) => ["files", "find", scope, kind, query] as const,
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
  commands: {
    list: (sessionId: string | null) => ["commands", "list", sessionId] as const,
    skills: ["commands", "skills"] as const,
    tools: (sessionId: string | null) => ["commands", "tools", sessionId] as const,
    toolsAll: ["commands", "tools"] as const,
    toolGroups: ["commands", "tool-groups"] as const,
    browserProfiles: ["commands", "browser-profiles"] as const,
    computerProfiles: ["commands", "computer-profiles"] as const,
    plugins: ["commands", "plugins"] as const,
    communityCatalogue: ["commands", "community-catalogue"] as const,
    communityGate: ["commands", "community-gate"] as const,
    library: ["commands", "library"] as const,
    file: (id: string) => ["commands", "file", id] as const,
    exported: (id: string) => ["commands", "exported", id] as const,
    skill: (name: string) => ["commands", "skill", name] as const,
    tool: (name: string) => ["commands", "tool", name] as const,
  },
  prompts: {
    all: ["prompts"] as const,
    list: ["prompts", "list"] as const,
    get: (id: string) => ["prompts", "get", id] as const,
  },
  versions: {
    all: ["versions"] as const,
    keys: (kind: string) => ["versions", kind, "keys"] as const,
    list: (kind: string, key: string) => ["versions", kind, "list", key] as const,
    get: (kind: string, key: string, v: number | string) => ["versions", kind, "get", key, v] as const,
  },
  operations: {
    all: ["operations"] as const,
    catalogue: ["operations", "catalogue"] as const,
    runs: (sessionId: string, filter: object) => ["operations", "runs", sessionId, filter] as const,
  },
  workspaceFolders: ["workspace", "folders"] as const,
  sessionFoldersAll: ["session", "folders"] as const,
  sessionFolders: (sessionId: string) => ["session", "folders", sessionId] as const,
  projects: {
    all: ["projects"] as const,
    list: ["projects", "list"] as const,
    summaries: ["projects", "summaries"] as const,
    get: (id: string) => ["projects", "get", id] as const,
    people: (id: string) => ["projects", "people", id] as const,
    repos: (id: string) => ["projects", "repos", id] as const,
    workspaces: (id: string) => ["projects", "workspaces", id] as const,
    workspaceStatus: (id: string) => ["projects", "workspaces", "status", id] as const,
    gitBranches: (id: string, workspace: string | null) => ["projects", "git_branches", id, workspace] as const,
    sharedFolders: (excludeProjectId: string) => ["projects", "folders", "shared", excludeProjectId] as const,
  },
  webhooks: {
    all: ["webhooks"] as const,
    list: ["webhooks", "list"] as const,
    deliveries: (id: string) => ["webhooks", "deliveries", id] as const,
  },
  issues: {
    all: ["issues"] as const,
    list: (scope: object) => ["issues", "list", scope] as const,
    get: (id: string) => ["issues", "get", id] as const,
    events: (id: string) => ["issues", "events", id] as const,
    milestones: (projectId: string | null) => ["issues", "milestones", projectId] as const,
  },
  mcp: {
    servers: ["mcp", "servers"] as const,
  },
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
