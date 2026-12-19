// Authorisation scopes (docs/AUTH.md, docs/specs/AUTH_AND_SECRETS_PLAN.md "Scopes"). Each method names the scope a token needs; the
// effective permission is the intersection of the token's scopes and the caller's access policy: a token only narrows.
//
// The catalogue's "Access" column is a `SessionAction` of the access policy (`view`, `run`, `admin`, `search_memory`, `search_history`,
// `read_full`) or a role (`tenant admin`, `operator`). The scope names below are this package's mapping of that column, in the
// vocabulary the auth docs already use (`sessions:read`, `turns:run`, `files:write`, `memory:admin`, `*`).

export const Scope = {
  /** No token at all (`meta.health`). */
  Public: "public",
  /** Any authenticated caller: the catalogue's "any caller". A token with `*` holds every scope. */
  Any: "*",
  SessionsRead: "sessions:read",
  SessionsWrite: "sessions:write",
  TurnsRun: "turns:run",
  /** What a turn changed in the working folder: the list and the diff. */
  TurnChangesRead: "turn_changes:read",
  /** Putting a turn's files back: a write to the folder, an audit event. */
  TurnChangesUndo: "turn_changes:undo",
  FeedbackWrite: "feedback:write",
  ApprovalsRead: "approvals:read",
  FilesRead: "files:read",
  FilesWrite: "files:write",
  AutomationRead: "automation:read",
  AutomationWrite: "automation:write",
  AutomationRun: "automation:run",
  AutomationAuthorize: "automation:authorize",
  BrowserRead: "browser:read",
  BrowserAuthorize: "browser:authorize",
  /** The app's native computer controller: bind, list, claim and answer computer actions of the person's own desktop. */
  ComputerControl: "computer:control",
  /** The person's view of computer use for a session: availability, the live grant and the target. */
  ComputerRead: "computer:read",
  /** The person revokes a computer grant or hands a waiting window back. */
  ComputerAuthorize: "computer:authorize",
  HistoryRead: "history:read",
  MemoryRead: "memory:read",
  MemoryWrite: "memory:write",
  MemoryAdmin: "memory:admin",
  UsageRead: "usage:read",
  ConfigAdmin: "config:admin",
  TracesRead: "traces:read",
  JobsRead: "jobs:read",
  EventsRead: "events:read",
  NotificationsRead: "notifications:read",
  NotificationsWrite: "notifications:write",
  ProjectsRead: "projects:read",
  ProjectsWrite: "projects:write",
  WebhooksRead: "webhooks:read",
  WebhooksWrite: "webhooks:write",
  IssuesRead: "issues:read",
  IssuesWrite: "issues:write",
  /** Plugin data (docs/PLUGIN_DATA.md): read the records of the collections the public API serves. */
  PluginDataRead: "plugin_data:read",
  PluginDataWrite: "plugin_data:write",
  /** The reactions of a collection (`plugin_data.reactions.*`); the collection settings come later. */
  PluginDataAdmin: "plugin_data:admin",
  /** A terminal is a shell: running one, typing into it and closing it. Never in an agent session token without a human approval. */
  TerminalsRun: "terminals:run",
  TerminalsRead: "terminals:read",
  SpeechRead: "speech:read",
  SpeechWrite: "speech:write",
  AdminOperator: "admin:operator",
  /** Calls of the model API: `/api/v1/*` and `/api/alpha/*` (docs/AUTH.md, "Model API seam"). A token without it and without `*` is refused `forbidden_scope`. */
  ModelsCall: "models:call",
} as const;

export type ScopeName = (typeof Scope)[keyof typeof Scope];

/** The mapping, one row per catalogue access rule: what the rule is, and the scope a method with it declares. */
export const SCOPE_TABLE: readonly { readonly access: string; readonly scope: ScopeName; readonly methods: string }[] = [
  { access: "view (session-owned visible browser consent, action reconciliation and PNG captures)", scope: Scope.BrowserRead, methods: "browser.grants.list; browser.actions.pending; browser.captures.get, list, read" },
  { access: "admin and a person (grant or revoke visible browser authority)", scope: Scope.BrowserAuthorize, methods: "browser.grants.create, revoke" },
  { access: "a person (the app's native desktop controller: bind, list queued actions, claim, receipt, report a takeover, upload a screenshot PNG)", scope: Scope.ComputerControl, methods: "computer.controller.bind, unbind; computer.actions.pending, claim, receipt; computer.takeover.report; computer.captures.upload" },
  { access: "view (session-owned computer availability, grant and target)", scope: Scope.ComputerRead, methods: "computer.status" },
  { access: "admin and a person (revoke visible computer authority, resume a window that waits for the person, consent for screenshot pixels to reach the model)", scope: Scope.ComputerAuthorize, methods: "computer.grants.revoke; computer.resume; computer.consent.screenshots" },
  { access: "run (request approved automation execution or cancellation)", scope: Scope.AutomationRun, methods: "automation.grants.request; automation.runs.start, cancel" },
  { access: "admin and a person (decide or revoke exact automation authority)", scope: Scope.AutomationAuthorize, methods: "automation.grants.decide, revoke" },
  { access: "view (automation execution status and approvals)", scope: Scope.AutomationRead, methods: "automation.grants.get, list; automation.runs.get, list; automation.artifacts.list, read" },
  { access: "view (automation source and history)", scope: Scope.AutomationRead, methods: "automation.scripts.list, get" },
  { access: "run (save automation source), admin (delete)", scope: Scope.AutomationWrite, methods: "automation.scripts.create, update, delete" },
  { access: "none, no token", scope: Scope.Public, methods: "meta.health" },
  { access: "any caller", scope: Scope.Any, methods: "meta.info, meta.whoami, models.*, operations.catalogue, config.describe, config.explain, config.keys, session_types.* (reads), commands.list, commands.get, commands.export, skills.list, skills.get, skills.export, tools.list, tools.get, tokens.count, tool_groups.list, browser_profiles.list, browser_profiles.get, computer_profiles.list, computer_profiles.get, plugins.list, ui.contributions.list, ui.slots.list, files.tree, files.view and files.find (the access policy gates the session or project they name), ui.watch, agents.list, agents.get, agents.export, harnesses.status and harnesses.models (the probe runs fixed, read-only commands on the host)" },
  { access: "view (a session, its turns, queue, transcript, timelines, summaries, children, feedback)", scope: Scope.SessionsRead, methods: "sessions.get, list, children, delegates, mark_seen, timelines, agent.get, agent.history, transcript, summaries.list, context.measure, workspace.get, project.get, export, operations.list, operations.get; workspace.folders.list; session.folders.list; self_edit.status; branches.list; turns.get, list, queue.list, follow, feedback.get; sessions.watch, presence.watch" },
  { access: "none (the caller owns what it creates), admin (one session)", scope: Scope.SessionsWrite, methods: "sessions.create, update, delete, agent.bind, agent.unbind, project.unbind, branch_from_message, branches.switch, operations.run; mcp.session_servers.attach, detach; workspace.folders.add, remove; session.folders.add, remove, set_access, set_project_folders (full access: an operator)" },
  { access: "run (start, steer, cancel, answer, withdraw, regenerate, edit, answer an approval, cancel a job)", scope: Scope.TurnsRun, methods: "turns.start, steer, cancel, answer, queue.withdraw, queue.promote, queue.edit.begin, queue.edit.commit, queue.edit.cancel; sessions.regenerate, edit_and_regenerate; approvals.answer, claim, release; jobs.cancel; commands.run (and what the command wraps: its own requirement, view, run or admin, is held by the token too)" },
  { access: "view (what a turn changed in the working folder, what the branch changed since its base)", scope: Scope.TurnChangesRead, methods: "sessions.turn_changes.list, diff; sessions.branch_changes.list, diff" },
  { access: "run (put a turn's files back)", scope: Scope.TurnChangesUndo, methods: "sessions.turn_changes.undo" },
  { access: "view, and a person (rate, edit, remove a rating)", scope: Scope.FeedbackWrite, methods: "turns.feedback.rate, edit, remove" },
  { access: "view (approvals)", scope: Scope.ApprovalsRead, methods: "approvals.list, waiting, inbox, watch" },
  { access: "view (files)", scope: Scope.FilesRead, methods: "files.list, get, read, units.read" },
  { access: "run (files)", scope: Scope.FilesWrite, methods: "files.attach, delete" },
  { access: "search_history, view; turn_full also read_full", scope: Scope.HistoryRead, methods: "history.search, history.read" },
  { access: "search_memory, view (facts)", scope: Scope.MemoryRead, methods: "memory.search, memory.facts.list, get, history, members; memory.watch" },
  { access: "admin (one session's facts)", scope: Scope.MemoryWrite, methods: "memory.facts.add, edit, remove, import" },
  { access: "tenant admin (memory)", scope: Scope.MemoryAdmin, methods: "memory.admin.*" },
  { access: "view (usage and cost)", scope: Scope.UsageRead, methods: "usage.report, usage.active, usage.accounts, sessions.usage, turns.calls" },
  { access: "tenant admin (configuration)", scope: Scope.ConfigAdmin, methods: "config.doctor, session_types.settings.update, restore, marketplace.*, mcp.servers.*, tool_groups.put, delete, browser_profiles.put, delete, computer_profiles.put, delete, agents.save, delete, import, prompts.*, model_catalogue.*, commands.save, delete, import, skills.put, versions.*, ui.plugins.*, plugins.grants.* (a person approves, denies or revokes a plugin capability grant), plugins.audit.list (the plugin audit trail)" },
  { access: "view (traces)", scope: Scope.TracesRead, methods: "traces.*" },
  { access: "view (jobs)", scope: Scope.JobsRead, methods: "jobs.list, get, watch" },
  { access: "view (events of the sessions the caller may view; the scope of the event type too: EVENT_TYPE_SCOPES)", scope: Scope.EventsRead, methods: "events.subscribe, events.read" },
  { access: "view (the inbox of the sessions the caller may view, the preferences)", scope: Scope.NotificationsRead, methods: "notifications.list, notifications.settings.get" },
  { access: "none (the inbox and the preferences of the host; presence is the client own)", scope: Scope.NotificationsWrite, methods: "notifications.mark_seen, dismiss, settings.set; presence.set" },
  { access: "view (a project and its repos)", scope: Scope.ProjectsRead, methods: "projects.get, list, summaries; projects.folders.shared; projects.repos.list; projects.people.list; projects.workspaces.list, lineage, status; projects.branches.list" },
  { access: "none (the caller owns what it creates), admin (one project)", scope: Scope.ProjectsWrite, methods: "projects.create, add, update, remove; projects.repos.add, remove, redetect; projects.people.add, remove; projects.workspaces.create, recreate, remove; projects.branches.switch" },
  { access: "view (the webhook subscriptions and their deliveries)", scope: Scope.WebhooksRead, methods: "webhooks.list, deliveries, inbound_list" },
  { access: "admin (the webhook subscriptions)", scope: Scope.WebhooksWrite, methods: "webhooks.create, update, delete, test, inbound_create, inbound_delete" },
  { access: "view (an issue and its log of a project the caller may view)", scope: Scope.IssuesRead, methods: "issues.get, list, events" },
  { access: "admin (the issue's project)", scope: Scope.IssuesWrite, methods: "issues.create, update, comment" },
  { access: "view (the records of a plugin collection that its plugin opened to the API and the user allowed)", scope: Scope.PluginDataRead, methods: "plugin_data.collections, schema, list, query, get, vector_search, files.get, subscribe" },
  { access: "run (write the records of a collection opened with `api: read_write`)", scope: Scope.PluginDataWrite, methods: "plugin_data.create, update, delete, batch, files.put, files.delete" },
  { access: "admin (bind, list, read and delete the reactions of a collection)", scope: Scope.PluginDataAdmin, methods: "plugin_data.reactions.create, list, get, delete" },
  { access: "operator (a terminal is a shell: create, close, resize, type, attach, ack)", scope: Scope.TerminalsRun, methods: "terminals.create, update, close, resize, input, attach, ack; harnesses.sign_in, harnesses.install" },
  { access: "operator (list and watch the terminals, the shells to pick from)", scope: Scope.TerminalsRead, methods: "terminals.list, get, watch, shells" },
  { access: "none (the status of the dictation engine and model of the host)", scope: Scope.SpeechRead, methods: "speech.status" },
  { access: "none (the caller dictates: download a local model with consent, remove one, consent to a remote model, start, audio, stop, follow)", scope: Scope.SpeechWrite, methods: "speech.download, download_cancel, model_remove, consent, start, audio, stop, follow" },
  { access: "operator", scope: Scope.AdminOperator, methods: "admin.*, host.events; self_edit.create, cancel, retry" },
  { access: "any caller (a call of a model, spent from the token's limits)", scope: Scope.ModelsCall, methods: "/api/v1/chat/completions, /api/v1/responses, /api/v1/messages, /api/v1/embeddings, /api/v1/rerank, /api/v1/models, /api/v1/models/{author}/{slug}/endpoints, /api/v1/generation, /api/v1/generation/content, /api/v1/systemone, /api/alpha/decisions (HTTP routes, not catalogue methods)" },
];

/**
 * The scope an event type needs besides `events:read` (`events.subscribe`, `events.read`): the first row whose pattern matches. A pattern is an exact
 * type or `prefix.*` (every type that starts with `prefix.`). A type no row names (the plugin metadata) needs `events:read` alone. A token with `*`
 * holds every scope.
 */
export const EVENT_TYPE_SCOPES: readonly { readonly pattern: string; readonly scope: ScopeName }[] = [
  { pattern: "session.project_changed", scope: Scope.ProjectsRead },
  { pattern: "host.restarting", scope: Scope.EventsRead },
  { pattern: "issue.*", scope: Scope.IssuesRead },
  { pattern: "project.*", scope: Scope.ProjectsRead },
  { pattern: "session.*", scope: Scope.SessionsRead },
  { pattern: "turn.*", scope: Scope.SessionsRead },
  { pattern: "turn_queue.*", scope: Scope.SessionsRead },
  { pattern: "turn_changes.*", scope: Scope.SessionsRead },
  { pattern: "delegate.*", scope: Scope.SessionsRead },
  { pattern: "approval.*", scope: Scope.ApprovalsRead },
  { pattern: "job.*", scope: Scope.JobsRead },
  { pattern: "memory.*", scope: Scope.MemoryRead },
  { pattern: "notification.*", scope: Scope.NotificationsRead },
  { pattern: "webhook.*", scope: Scope.WebhooksRead },
  { pattern: "automation.*", scope: Scope.AutomationRead },
  { pattern: "browser.*", scope: Scope.BrowserRead },
  { pattern: "computer.*", scope: Scope.ComputerControl },
  { pattern: "self_edit.*", scope: Scope.AdminOperator },
  { pattern: "host.*", scope: Scope.AdminOperator },
  { pattern: "harness.*", scope: Scope.EventsRead },
  // the plugin audit trail is tenant configuration, not a public plugin metadata event
  { pattern: "plugin.audit", scope: Scope.ConfigAdmin },
];

/** The scope an event type (or a literal type name) needs besides `events:read`. */
export function eventTypeScope(type: string): ScopeName {
  for (const row of EVENT_TYPE_SCOPES) {
    if (row.pattern.endsWith(".*") ? type.startsWith(row.pattern.slice(0, -1)) : type === row.pattern) {
      return row.scope;
    }
  }
  return Scope.EventsRead;
}
