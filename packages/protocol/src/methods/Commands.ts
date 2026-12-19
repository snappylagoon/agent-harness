import { z } from "zod";

import { FILE_VIEW_DEFAULT_BYTES, FILE_VIEW_MAX_BYTES, LineEnding } from "../FileView";
import { defineMethod, methodsOf } from "../Method";
import { Scope } from "../Scopes";
import { HARNESS_PREFIX } from "../wire/Prefixes";
import { limitParam, page } from "../wire/Pagination";
import { PluginCategorySchema, PluginKindSchema } from "../wire/PluginKind";
import { PluginOriginWire } from "../wire/PluginOrigin";
import { Count, Id, OpenMap } from "../wire/Primitives";
import { UiContributionsResult, UiSlotsResult } from "../wire/Ui";
import { UiPluginInstallParams, UiPluginInstallResult, UiPluginListResult, UiPluginRemoveParams, UiPluginRemoveResult, UiPluginRestoreParams, UiPluginSetStatusParams, UiPluginApplication, UiPluginValidateParams, UiPluginValidateResult } from "../wire/UiPlugin";
import { HistoryNote, Request, TokenCountMethodWire, Turn, WaitingOn } from "../wire/Views";

const str = z.string();

/** The kinds of command (`CommandKind` in `packages/kernel`): the engine spells them, the contract mirrors them. */
const CommandKindWire = z.enum(["prompt", "action", "client"]);

const CommandArgument = z.object({
  name: str,
  description: str,
  required: z.boolean(),
  type: z.enum(["string", "number", "boolean", "enum", "session", "file"]),
  choices: z.array(str).optional(),
});

/** One command of the list: what a client needs to show it, filter it and run it. */
export const CommandView = z.object({
  id: str.meta({ description: "The registry id (unique); `name` is what a person types" }),
  name: str.meta({ description: "With its namespace (`git:status`)" }),
  namespace: str.nullable(),
  description: str,
  kind: CommandKindWire,
  arguments: z.array(CommandArgument),
  argument_hint: str,
  plugin: str.nullable().meta({ description: "The plugins row that registered it; null for a command of a working folder" }),
  origin: z.enum(["builtin", "user", "workspace", "plugin"]).meta({ description: "A `workspace` command is untrusted content: the app must show it" }),
  can_edit: z.boolean().meta({ description: "A file directly in the host's user commands folder: `commands.save` (with its id) and `commands.delete` may change it. False for a built-in, a plugin's example, a working folder's or a namespaced one" }),
  enabled: z.boolean(),
  disabled_reason: z.enum(["not_enabled", "disabled", "workspace_off", "colliding", "shadowed", "malformed"]).nullable(),
  allowed: z.boolean().meta({ description: "The caller may run it" }),
  requires: z.enum(["view", "run", "admin"]),
  access: z.enum(["read", "write", "admin"]),
  confirm: z.boolean().meta({ description: "The client asks first; the run is refused without `confirmed`" }),
  override: z.boolean(),
  standing: z.enum(["active", "shadowed", "colliding"]),
  client_action: str.nullable(),
  model: str.nullable(),
  allowed_tools: z.array(str).nullable(),
});

/** One command in full: the list view, its template and the text of its file. */
export const CommandDetail = CommandView.extend({
  template: str.meta({ description: "The body of a prompt command: placeholders `$ARGUMENTS`, `$1` to `$9`, `$name`, `$$`. Empty for an action or a client command" }),
  file_text: str.meta({ description: "The whole file as written (front matter and body) for a command with `can_edit`; for any other prompt command the file it would be saved as (what to copy into a new command); empty for an action or a client command" }),
});

const commandId = str.min(1).meta({ description: "The `id` of `commands.list` (a name, with or without the slash, is also taken)" });

const PromptRun = z.object({
  kind: z.literal("prompt"),
  command: str,
  text: str.meta({ description: "The expanded message" }),
  request: Request,
  turn: Turn.nullable(),
  queued: z.boolean(),
  waiting_on: WaitingOn.nullable(),
  created: z.boolean(),
});
const ActionRun = z.object({ kind: z.literal("action"), command: str, ok: z.boolean(), message: str, effects: z.array(str) });
const ClientRun = z.object({ kind: z.literal("client"), command: str, client_action: str, arguments: OpenMap });

const SkillReferenceSourceWire = z.enum(["declared", "detected", "own"]);
const SkillReferenceStatusWire = z.enum(["found", "disabled", "missing", "ambiguous"]);

const SkillReferences = z.object({
  tools: z.array(
    z.object({
      name: str.meta({ description: "A registry id, a bare MCP tool name or a pattern, as the skill writes it" }),
      source: SkillReferenceSourceWire,
      status: SkillReferenceStatusWire,
      server: str.nullable().meta({ description: "The MCP server of the tool it resolves to; null for another tool or a pattern" }),
      plugin: str.nullable().meta({ description: "The plugin that registered the tool it resolves to" }),
      candidates: z.array(str).meta({ description: "For `ambiguous`: the registry ids the bare name fits" }),
    }),
  ),
  mcp_servers: z.array(z.object({ id: str, source: SkillReferenceSourceWire, status: SkillReferenceStatusWire })),
});

const SkillView = z.object({
  name: str,
  description: str,
  loading: str,
  plugin: str.nullable(),
  inputs: z.array(z.object({ name: str, description: str })),
  origin: str.meta({ description: "Where the skill comes from: `user` (a folder or file the person owns), `bundle:<name>`, `internal` (a plugin's own), `shipped`, or the harness folder it was read from, read-only: `claude`, `dsh`, `agents`, `codex` or `antigravity`" }),
  editable: z.boolean().meta({ description: "A user-owned skill can be written with `skills.put` and has a history; the others are copied to edit" }),
  reference_count: Count.meta({ description: "How many tools and MCP servers the skill refers to (declared in `allowed-tools`, detected in its body, or its own)" }),
  broken_count: Count.meta({ description: "How many of them are not `found`: disabled, missing or ambiguous" }),
  tokens: z.object({
    listing: Count.meta({ description: "What is always in context: the name, the description and the `when_to_use`, as the model sees them in the skills listing" }),
    body: Count.meta({ description: "The instructions (the template), added when the skill loads" }),
    files: Count.meta({ description: "The text files attached to the skill, added when the model reads them" }),
  }).optional().meta({ description: "An ESTIMATE of what the skill occupies in context (`tokens_method`). The host always sets it" }),
  tokens_method: TokenCountMethodWire.optional().meta({ description: "How `tokens` was counted; once per row" }),
  scope: z.enum(["user", "project"]).nullable().meta({ description: "The scope of the script tools the skill is linked to (a skill written with its tools has one); null when it has no linked tool" }),
  linked_tools: z.array(str).meta({ description: "The names of the script tools whose manifest names this skill (the `skill` link); empty for a skill with none" }),
});

const SkillDetail = SkillView.extend({
  body: str.meta({ description: "What the skill tells the model to do: its instructions, as the model reads them (a skill with parameters is shown as its template)" }),
  user_invocable: z.boolean().meta({ description: "A person may call it with `$name` or `/name`" }),
  allowed_tools: z.array(str).meta({ description: "The `allowed-tools` of its front matter: recorded, never a grant" }),
  references: SkillReferences.meta({ description: "What the skill refers to, against the live registry. With a `session_id`, `found` means on in that session and `disabled` off in it; with none, a mounted tool is `found`" }),
});

const ToolView = z.object({
  name: str,
  description: str,
  access: z.enum(["read", "write"]),
  enabled: z.boolean().meta({ description: "In the session's tool list; with no session, every tool" }),
  workspace: str.nullable().meta({ description: "The working folder of a file tool, shown only to the session's owner" }),
  plugin: str.nullable(),
  server: str.nullable().meta({ description: "For a tool of an MCP server: the server's id; null for any other tool" }),
  tokens: Count.meta({ description: "An ESTIMATE of the tokens the tool's definition (name, description, input schema) adds to every request (`tokens_method`)" }),
  tokens_method: TokenCountMethodWire.optional().meta({ description: "How `tokens` was counted. The host always sets it" }),
  groups: z.array(str).meta({ description: "The ids of the tool groups it belongs to: the derived ones (topic:<what it is for>, or mcp:<server> for a tool of an MCP server) and the custom ones" }),
  scope: z.enum(["user", "project"]).nullable().meta({ description: "For a script tool (`script___<name>`): where it lives, in the person's workspace (project) or for the person (user); null for any other tool" }),
  linked_skill: str.nullable().meta({ description: "For a script tool: the skill it is linked to; null for a tool with none and for any other tool" }),
});

const ToolDetail = ToolView.extend({
  input_schema: OpenMap.meta({ description: "The JSON Schema of the tool's input, as the model is given it" }),
  output_schema: OpenMap.nullable().meta({ description: "The JSON Schema of the structured result, when the tool declares one (an MCP server may); null: it returns text" }),
  server: str.nullable().meta({ description: "For a tool of an MCP server: the server's id; null for any other tool" }),
  used_by_skills: z.array(str).meta({ description: "The skills that refer to the tool, declared in `allowed-tools` or detected in the body (no session scope)" }),
});

const PluginDataView = z.object({
  collections: z.array(z.object({ name: str, tier: str, scopes: z.array(str), api: str })).meta({ description: "The collections the plugin declared (never its options)" }),
  files: z.boolean().meta({ description: "Whether a declared collection has a file field" }),
  vectors: z.boolean().meta({ description: "Whether a declared collection has a vector" }),
});

const PluginCapabilityView = z.object({
  capability: str.meta({ description: "A declared capability, as its wire string (`contribute_tools`, `data:notes`)" }),
  state: z.enum(["requested", "granted", "denied", "revoked", "expired", "refused"]).meta({ description: "`granted`: in force (a bundled plugin, an operator allow or an approval). `requested`: declared, waiting for a person. `refused`: the plugin's tier never gets it now. Default closed: only `granted` is in force" }),
  enforced: z.boolean().meta({ description: "False for a capability no code path checks yet (network, fs, native, mcp_servers): a grant of it changes nothing" }),
  needs_second: z.boolean().meta({ description: "True when the first of two approvals is taken and the second is missing" }),
});

const PluginView = z.object({
  id: str,
  module: str,
  title: str.meta({ description: "The name a person reads, from the plugin manifest; the id when the plugin has no manifest" }),
  description: str.meta({ description: "One short line (at most 120 characters) on what the plugin does; empty when the plugin has no manifest" }),
  category: PluginCategorySchema.meta({ description: "The group the plugin belongs to in the list; `other` when the manifest does not say" }),
  author: str.nullable().meta({ description: "Who made the plugin, from the manifest; null when it does not say" }),
  repo: str.nullable().meta({ description: "Where the plugin source lives, from the manifest; null when it does not say" }),
  experimental: z.boolean().meta({ description: "True when the manifest marks the plugin as experimental" }),
  kind: PluginKindSchema.meta({ description: "Derived from trust by the host: bundled is core, every other tier is community; a plugin never sets it" }),
  registries: z.array(str),
  version: str.nullable(),
  status: z.enum(["mounted", "failed", "disabled", "loading"]),
  origin: PluginOriginWire.meta({ description: "`builtin` (as shipped) or `system_modified` (the person turned it on or off against what ships); never `user`: those are the `ui.plugins.list` rows" }),
  enabled: z.boolean().meta({ description: "Whether the row is switched on now (a failed one is still enabled)" }),
  can_disable: z.boolean().meta({ description: "False for a plugin that provides a seam (storage, secrets, ...): turning it off would stop the host" }),
  data: PluginDataView.optional().meta({ description: "The data the plugin declared (`ctx.data`); left out when it declared none" }),
  trust: z.enum(["bundled", "user", "marketplace", "self_edited"]).meta({ description: "The trust tier, from where the plugin comes from; a plugin never sets it" }),
  capabilities: z.array(PluginCapabilityView).meta({ description: "The capabilities the plugin declares and where each stands" }),
  native: z.strictObject({ kind: z.enum(["browser", "computer"]), available: z.boolean(), reason: z.enum(["os", "elevated_host", "no_controller"]).optional() }).optional().meta({ description: "The native half the plugin needs (from its browser_automation or computer_automation capability) and whether it is available now; left out when the plugin has none" }),
});
const PluginGrantParams = z.strictObject({ id: str.min(1), capability: str.min(1).meta({ description: "A capability the plugin declares, as its wire string" }) });
const PluginGrantApproveParams = PluginGrantParams.extend({
  confirmation_id: str.min(1).optional().meta({ description: "For a capability that needs two approvals (`replace_seam`): the id of this confirmation; the second approval needs another id" }),
  expiry: z.enum(["none", "once", "session", "30_days"]).optional().meta({ description: "How long the grant lasts; default by capability and trust (high risk: once)" }),
});
const PluginAuditParams = z.strictObject({ limit: limitParam(1, 200, 50).meta({ description: "The most rows to return (default 50, at most 200)" }) });
/** One fact of the audit trail as the wire shows it: who acted, the code hash and the grant hashes stay in the host. `kind` mirrors `PluginAuditKind` (packages/event-bus; the protocol has no workspace imports). */
const PluginAuditRow = z.strictObject({
  plugin: str.meta({ description: "The plugin id; empty for a fact about the host (safe mode, the global kill flag)" }),
  capability: str.meta({ description: "The capability wire string; empty for a fact about the whole plugin" }),
  tier: str.meta({ description: "The trust tier of the plugin when the fact happened" }),
  kind: z.enum(["grant_transition", "capability_denied", "sensitive_use", "kill", "safe_mode", "community_gate"]),
  at: z.number().int().meta({ description: "Epoch milliseconds" }),
});
const PluginKillParams = z.strictObject({ id: str.min(1) });
const PluginKillStage = z.strictObject({ stage: z.enum(["hooks", "turn_tools", "services"]), error: str.optional().meta({ description: "The message of a stage that threw; the later stages still ran" }) });
const PluginKillResult = z.strictObject({
  id: str,
  stages: z.array(PluginKillStage).meta({ description: "The stages the kill ran, in order" }),
  persisted: z.boolean().meta({ description: "Whether the plugin stays off at the next boot (false when the host keeps no plugin overrides file)" }),
});
const PluginFlagParams = z.strictObject({ enabled: z.boolean() });
const PluginSafeModeResult = z.strictObject({
  enabled: z.boolean(),
  takes_effect: z.literal("restart").meta({ description: "Safe mode starts when the host restarts; the running plugins are not touched now" }),
  persisted: z.boolean().meta({ description: "Whether the choice is kept for the next boot (false when the host keeps no plugin overrides file)" }),
});
const PluginKillAllResult = z.strictObject({ enabled: z.boolean() });
const PluginToggleParams = z.strictObject({ id: str.min(1), enabled: z.boolean() });
const PluginResetParams = z.strictObject({ id: str.min(1) });

const sessionIdQuery = Id.optional().meta({ description: "With a session: what is on in it, and what the caller may do there; the caller needs to view it" });

const FilesTreeParams = z
  .strictObject({
    session_id: Id.optional().meta({ description: "A session: its roots are its working folder and the folders given to the file tools. With project_id too, and the session in a task folder of that project, its roots are the worktrees of the task folder" }),
    project_id: Id.optional().meta({ description: "A project (id or slug): its roots are its own root folder, then its repos. With session_id too, the session's task folder (if it has one in this project) decides the roots" }),
    path: str.min(1).optional().meta({ description: "An absolute folder under a root (a path of an earlier answer); left out, the roots are listed" }),
  })
  .refine((params) => params.session_id !== undefined || params.project_id !== undefined, { error: "at least one of session_id or project_id is needed" });

const FilesTreeResult = z.union([
  z.object({ roots: z.array(z.object({ name: str, path: str, kind: z.enum(["project", "repo", "granted"]).optional().meta({ description: "What the root is: the project's own folder (listed first), one of its repos, or a folder granted to the file tools; left out for a session's working folder" }), branch: z.string().nullable().optional().meta({ description: "The branch of a task folder worktree; null when it cannot be read; left out for other roots" }) })).meta({ description: "The granted roots, a folder once; empty when there are none (never the disk)" }), task_folder: z.object({ name: str, missing: z.boolean().meta({ description: "True when the task folder is gone from the disk (then roots is empty)" }) }).optional().meta({ description: "Present when the roots are those of the session's task folder" }) }),
  z.object({
    path: str,
    entries: z.array(z.object({ name: str, path: str, kind: z.enum(["dir", "file", "link"]), size: Count.optional().meta({ description: "Bytes, files only" }) })).meta({ description: "Folders first, then files, by name without case; a link is listed and never followed" }),
    truncated: z.boolean().meta({ description: "True when the folder holds more than 1000 entries and the rest is left out" }),
  }),
]);

const FilesViewParams = z
  .strictObject({
    session_id: Id.optional().meta({ description: "A session: the file must be inside its working folder or a folder given to the file tools. With project_id too, a session in a task folder of that project reads the worktrees of the task folder" }),
    project_id: Id.optional().meta({ description: "A project (id or slug): the file must be inside its own root folder or one of its repos. With session_id too, the session's task folder decides" }),
    path: str.min(1).meta({ description: "An absolute path of a file under a root (a path of a `files.tree` answer)" }),
    max_bytes: Count.optional().meta({ description: `The most bytes the file may have; the default is ${FILE_VIEW_DEFAULT_BYTES} (1 MiB), a larger value is clamped to ${FILE_VIEW_MAX_BYTES} (2 MiB)` }),
  })
  .refine((params) => params.session_id !== undefined || params.project_id !== undefined, { error: "at least one of session_id or project_id is needed" });

const FilesViewResult = z.object({
  path: str,
  content: str.meta({ description: "The file as UTF-8 text with a leading BOM stripped; the line endings are left as they are" }),
  size: Count.meta({ description: "Bytes on disk" }),
  mtime_ms: z.number().meta({ description: "Last modified, milliseconds since the epoch" }),
  truncated: z.boolean().meta({ description: "Always false today: a file over the cap is refused `file_too_large`, never cut" }),
  encoding: z.literal("utf8"),
  bom: z.boolean().meta({ description: "True when the file began with a UTF-8 byte order mark (stripped from `content`)" }),
  line_ending: z.enum([LineEnding.Lf, LineEnding.Crlf, LineEnding.Mixed]).meta({ description: "`lf`, `crlf` or `mixed`; a file with no newline is `lf`" }),
});

const FilesFindParams = z
  .strictObject({
    session_id: Id.optional().meta({ description: "A session: the search covers its working folder and the folders given to the file tools. With project_id too, a session in a task folder of that project searches the worktrees of the task folder" }),
    project_id: Id.optional().meta({ description: "A project (id or slug): the search covers its folder and its repos. With session_id too, the session's task folder decides" }),
    query: z.string().meta({ description: "Matched without case against the name, then the path; an empty query lists the shallowest entries" }),
    kind: z.enum(["file", "folder"]).optional().meta({ description: "Only files, or only folders; left out, both" }),
    limit: z.number().int().min(1).max(100).optional().meta({ description: "The most items to return (default 30, at most 100)" }),
  })
  .refine((params) => params.session_id !== undefined || params.project_id !== undefined, { error: "at least one of session_id or project_id is needed" });

const FilesFindResult = z.object({
  items: z
    .array(z.object({ name: str, path: str, dir: str.meta({ description: "The folder that holds it" }), kind: z.enum(["file", "folder"]), root: str.meta({ description: "The granted root it was found under" }) }))
    .meta({ description: "Name starts with the query first, then name contains it, then path contains it; shorter paths first. Links are never listed" }),
  truncated: z.boolean().meta({ description: "True when more matched than `limit`, or the walk hit its entry or time bound" }),
});

export const commands = methodsOf([
  defineMethod({
    method: "commands.list",
    transport: "rest",
    rest: { verb: "GET", route: `${HARNESS_PREFIX}/commands`, status: 200 },
    summary: "The commands (`/name`), with what is on in a session and what the caller may run",
    params: z.strictObject({ session_id: sessionIdQuery }),
    result: page(CommandView),
    errors: ["session_not_found"],
    scope: Scope.Any,
    host: "NEW",
    hostStatus: "NEW",
    idempotent: true,
  }),
  defineMethod({
    method: "commands.get",
    transport: "rest",
    rest: { verb: "GET", route: `${HARNESS_PREFIX}/commands/{command_id}`, status: 200 },
    summary: "One command in full: the list view with its template and the text of its file, and whether a person may edit it",
    params: z.strictObject({ command_id: commandId }),
    result: z.object({ command: CommandDetail }),
    errors: ["command_not_found"],
    scope: Scope.Any,
    host: "NEW",
    hostStatus: "NEW",
    idempotent: true,
  }),
  defineMethod({
    method: "commands.save",
    transport: "rest",
    rest: { verb: "POST", route: `${HARNESS_PREFIX}/commands`, status: 200 },
    summary: "Write a user prompt command: `text` is the whole file (front matter and body). A new command (no `command_id`) with a name that any command has is refused; with `command_id` a command of the user's folder is updated (a changed `name` renames the file). It is checked as the commands plugin checks a file, and a refused text writes nothing; it is listed and runnable at once",
    params: z.strictObject({
      text: str.meta({ description: "The whole file: `---` front matter (`name`, `description`, `arguments`, `argument-hint`) `---` and the template. `override: true`, `confirm: true`, `model`, `allowed-tools` and a namespaced name are refused" }),
      command_id: commandId.optional().meta({ description: "The command being updated (a file of the user's folder). Left out, a new command is made and `name` is needed in the front matter" }),
    }),
    result: z.object({ command: CommandDetail }),
    errors: ["command_invalid", "command_exists", "command_read_only", "command_not_found", "commands_not_configured"],
    scope: Scope.ConfigAdmin,
    host: "NEW",
    hostStatus: "NEW",
    idempotent: false,
  }),
  defineMethod({
    method: "commands.delete",
    transport: "rest",
    rest: { verb: "DELETE", route: `${HARNESS_PREFIX}/commands/{command_id}`, status: 200 },
    summary: "Remove the file of a command of the user's folder. Any other command is refused",
    params: z.strictObject({ command_id: commandId }),
    result: z.object({}),
    errors: ["command_not_found", "command_read_only", "commands_not_configured"],
    scope: Scope.ConfigAdmin,
    host: "NEW",
    hostStatus: "NEW",
    idempotent: true,
  }),
  defineMethod({
    method: "commands.import",
    transport: "rest",
    rest: { verb: "POST", route: `${HARNESS_PREFIX}/commands/import`, status: 200 },
    summary: "Read a command from file text: check it as `commands.save` does, say what it is and whether the name is taken, and write it only when `save` is true. It runs nothing; a text that does not read answers `valid: false` with why",
    params: z.strictObject({
      text: str.meta({ description: "The whole file; `name` is needed in its front matter" }),
      save: z.boolean().default(false).meta({ description: "Write the command into the user's folder when it is valid (a name already taken is refused `command_exists`)" }),
    }),
    result: z.object({
      valid: z.boolean(),
      errors: z.array(z.object({ path: str.meta({ description: "Empty: the file as a whole" }), message: str })),
      preview: z
        .object({ name: str, description: str, arguments: z.array(CommandArgument), argument_hint: str, template: str, file_text: str })
        .nullable()
        .meta({ description: "What the file says; null when it is not valid" }),
      exists: z.boolean().meta({ description: "A command of this name is already listed" }),
      saved: CommandDetail.nullable().meta({ description: "The command as written, when `save` was true and it was valid" }),
    }),
    errors: ["command_exists", "commands_not_configured"],
    scope: Scope.ConfigAdmin,
    host: "NEW",
    hostStatus: "NEW",
    idempotent: false,
  }),
  defineMethod({
    method: "commands.export",
    transport: "rest",
    rest: { verb: "POST", route: `${HARNESS_PREFIX}/commands/{command_id}/export`, status: 200 },
    summary: "The file text of a prompt command, to share (an action or a client command has none: empty text), and a name for the file",
    params: z.strictObject({ command_id: commandId }),
    result: z.object({ text: str, file_name: str.meta({ description: "A name for the file: `<name>.md`" }) }),
    errors: ["command_not_found"],
    scope: Scope.Any,
    host: "NEW",
    hostStatus: "NEW",
    idempotent: true,
  }),
  defineMethod({
    method: "commands.run",
    transport: "rest",
    rest: { verb: "POST", route: `${HARNESS_PREFIX}/commands/run`, status: 200, alt: [{ verb: "POST", route: `${HARNESS_PREFIX}/sessions/{session_id}/commands` }] },
    summary: "Resolve and run a command: a prompt is sent as a message, an action runs with the caller's rights, a client command is handed back",
    params: z.strictObject({
      session_id: Id.optional(),
      command: str.min(1).meta({ description: "The name, with or without the slash" }),
      arguments: z.union([str, OpenMap]).optional().meta({ description: "The text after the name, or the arguments by name" }),
      confirmed: z.boolean().default(false),
    }),
    result: z.discriminatedUnion("kind", [PromptRun, ActionRun, ClientRun]),
    errors: ["session_not_found", "command_not_found", "command_disabled", "command_forbidden", "command_invalid_arguments", "command_needs_confirmation", "session_forbidden", "session_state", "queue_full", "no_agent_source", "limit_reached"],
    scope: Scope.TurnsRun,
    host: "NEW",
    hostStatus: "NEW",
    idempotent: false,
  }),
  defineMethod({
    method: "skills.list",
    transport: "rest",
    rest: { verb: "GET", route: `${HARNESS_PREFIX}/skills`, status: 200 },
    summary: "The skills mounted: name, description, loading, the plugin, the inputs, and how many tools they refer to and how many of those are broken (in the session, with `session_id`)",
    params: z.strictObject({ session_id: sessionIdQuery }),
    result: page(SkillView),
    errors: ["session_not_found"],
    scope: Scope.Any,
    host: "NEW",
    hostStatus: "NEW",
    idempotent: true,
  }),
  defineMethod({
    method: "skills.get",
    transport: "rest",
    rest: { verb: "GET", route: `${HARNESS_PREFIX}/skills/{name}`, status: 200 },
    summary: "One skill in full: its instructions, how it is called, its inputs and the tools it names",
    params: z.strictObject({ name: str.min(1).meta({ description: "The skill's name, as `skills.list` gives it" }), session_id: sessionIdQuery }),
    result: z.object({ skill: SkillDetail }),
    errors: ["skill_not_found", "session_not_found"],
    scope: Scope.Any,
    host: "NEW",
    hostStatus: "NEW",
    idempotent: true,
  }),
  defineMethod({
    method: "skills.put",
    transport: "rest",
    rest: { verb: "PUT", route: `${HARNESS_PREFIX}/skills/{name}`, status: 200 },
    summary: "Write a user-owned skill: its SKILL.md and the text files beside it, gated as `skill_write` is. A skill of another origin is refused",
    params: z.strictObject({
      name: str.min(1).meta({ description: "The skill's name (its folder)" }),
      skill_md: str.meta({ description: "The whole SKILL.md: front matter and body" }),
      files: z.record(str, str).default({}).meta({ description: "The other text files of the skill, by path inside its folder; the files not named are removed" }),
      expected_revision: str.optional().meta({ description: "The `content_hash` of the version the caller read: when the skill now hashes differently, the write is `version_conflict`. Left out, the last write wins" }),
      note: str.max(500).optional().meta({ description: "Free text kept with the new version of the history" }),
    }),
    result: z.object({
      skill: SkillDetail,
      content_hash: str.meta({ description: "The hash of the SKILL.md plus the files as written: the next `expected_revision`" }),
      version: z.number().int().nullable().meta({ description: "The version this write recorded or found current; null when no history is kept" }),
      history: HistoryNote.optional().meta({ description: "`skipped_too_large`: the write worked but the version was not recorded" }),
    }),
    errors: ["invalid_input", "version_conflict"],
    scope: Scope.ConfigAdmin,
    host: "NEW",
    hostStatus: "NEW",
    idempotent: true,
  }),
  defineMethod({
    method: "skills.export",
    transport: "rest",
    rest: { verb: "POST", route: `${HARNESS_PREFIX}/skills/{name}/export`, status: 200 },
    summary: "A skill to share: a zip of its folder (`<name>/SKILL.md` and its text files) or the inline form an agent file carries. Machine-specific secret references become placeholder names",
    params: z.strictObject({
      name: str.min(1).meta({ description: "The skill's name, as `skills.list` gives it" }),
      format: z.enum(["zip", "inline"]).default("zip").meta({ description: "`zip`: a folder as a zip (`data`, base64). `inline`: YAML to paste under `skills:` of an agent file (`text`); refused when the skill does not fit the inline caps" }),
    }),
    result: z.object({
      file_name: str.meta({ description: "A name for the file: `<name>.zip` or `<name>.skill.yaml`" }),
      format: z.enum(["zip", "inline"]),
      text: str.nullable().meta({ description: "The inline form; null for a zip" }),
      data: str.nullable().meta({ description: "The zip, base64; null for the inline form" }),
    }),
    errors: ["skill_not_found", "agent_invalid"],
    scope: Scope.Any,
    host: "NEW",
    hostStatus: "NEW",
    idempotent: true,
  }),
  defineMethod({
    method: "tools.get",
    transport: "rest",
    rest: { verb: "GET", route: `${HARNESS_PREFIX}/tools/{name}`, status: 200 },
    summary: "One tool in full: its description, access, the JSON Schemas of its input and its result, and the skills that refer to it",
    params: z.strictObject({ name: str.min(1).meta({ description: "The tool's registry id, as `tools.list` gives it (`server___tool` for an MCP server's)" }) }),
    result: z.object({ tool: ToolDetail }),
    errors: ["tool_not_found"],
    scope: Scope.Any,
    host: "NEW",
    hostStatus: "NEW",
    idempotent: true,
  }),
  defineMethod({
    method: "tools.list",
    transport: "rest",
    rest: { verb: "GET", route: `${HARNESS_PREFIX}/tools`, status: 200 },
    summary: "The tools mounted, and for a session which are enabled",
    params: z.strictObject({ session_id: sessionIdQuery }),
    result: page(ToolView),
    errors: ["session_not_found"],
    scope: Scope.Any,
    host: "NEW",
    hostStatus: "NEW",
    idempotent: true,
  }),
  defineMethod({
    method: "plugins.list",
    transport: "rest",
    rest: { verb: "GET", route: `${HARNESS_PREFIX}/plugins`, status: 200 },
    summary: "The plugins mounted: id, module, title, description, category, author, repo, experimental, kind (core or community), the registries they fill, version, status. Never their options",
    params: z.strictObject({}),
    result: page(PluginView),
    errors: [],
    scope: Scope.Any,
    host: "NEW",
    hostStatus: "NEW",
    idempotent: true,
  }),
  defineMethod({
    method: "plugins.set_enabled",
    transport: "rest",
    rest: { verb: "POST", route: `${HARNESS_PREFIX}/plugins/{id}/enabled`, status: 200 },
    summary: "Turn a shipped plugin row on or off and keep the choice (the person's override of the plugins file); a value other than the shipped one makes the plugin `system_modified`. Refused for a plugin that provides a seam",
    params: PluginToggleParams,
    result: PluginView,
    errors: ["invalid_input"],
    scope: Scope.ConfigAdmin,
    host: "NEW",
    hostStatus: "NEW",
    idempotent: true,
  }),
  defineMethod({
    method: "plugins.grants.approve",
    transport: "rest",
    rest: { verb: "POST", route: `${HARNESS_PREFIX}/plugins/{id}/grants/approve`, status: 200 },
    summary: "A person approves a declared capability of a plugin (a capability that needs two approvals stays requested after the first). Refused for a service caller and for a capability the plugin's tier never gets",
    params: PluginGrantApproveParams,
    result: PluginView,
    errors: ["invalid_input", "forbidden_scope", "capability_denied"],
    scope: Scope.ConfigAdmin,
    host: "NEW",
    hostStatus: "NEW",
    idempotent: true,
  }),
  defineMethod({
    method: "plugins.grants.deny",
    transport: "rest",
    rest: { verb: "POST", route: `${HARNESS_PREFIX}/plugins/{id}/grants/deny`, status: 200 },
    summary: "A person denies a requested capability of a plugin",
    params: PluginGrantParams,
    result: PluginView,
    errors: ["invalid_input", "forbidden_scope"],
    scope: Scope.ConfigAdmin,
    host: "NEW",
    hostStatus: "NEW",
    idempotent: true,
  }),
  defineMethod({
    method: "plugins.grants.revoke",
    transport: "rest",
    rest: { verb: "POST", route: `${HARNESS_PREFIX}/plugins/{id}/grants/revoke`, status: 200 },
    summary: "A person takes back a granted capability of a plugin; the plugin is remounted without it",
    params: PluginGrantParams,
    result: PluginView,
    errors: ["invalid_input", "forbidden_scope"],
    scope: Scope.ConfigAdmin,
    host: "NEW",
    hostStatus: "NEW",
    idempotent: true,
  }),
  defineMethod({
    method: "plugins.kill",
    transport: "rest",
    rest: { verb: "POST", route: `${HARNESS_PREFIX}/plugins/{id}/kill`, status: 200 },
    summary: "The operator kills one plugin: what it put in hooks, turn tools and services is dropped in that order, the row is turned off and stays off at the next boot. Recorded in the audit trail",
    params: PluginKillParams,
    result: PluginKillResult,
    errors: ["invalid_input", "capability_denied"],
    scope: Scope.ConfigAdmin,
    host: "NEW",
    hostStatus: "NEW",
    idempotent: true,
  }),
  defineMethod({
    method: "plugins.audit.list",
    transport: "rest",
    rest: { verb: "GET", route: `${HARNESS_PREFIX}/plugins/audit`, status: 200 },
    summary: "The latest facts of the plugin audit trail, newest first: plugin, capability, tier, kind and time. Never the actor, a hash or a payload",
    params: PluginAuditParams,
    result: page(PluginAuditRow),
    errors: [],
    scope: Scope.ConfigAdmin,
    host: "NEW",
    hostStatus: "NEW",
    idempotent: true,
  }),
  defineMethod({
    method: "plugins.safe_mode.set",
    transport: "rest",
    rest: { verb: "POST", route: `${HARNESS_PREFIX}/plugins/safe-mode`, status: 200 },
    summary: "The operator asks for safe mode (only bundled plugins mount) or takes it back. The choice is kept and takes effect when the host restarts",
    params: PluginFlagParams,
    result: PluginSafeModeResult,
    errors: ["invalid_input", "capability_denied"],
    scope: Scope.ConfigAdmin,
    host: "NEW",
    hostStatus: "NEW",
    idempotent: true,
  }),
  defineMethod({
    method: "plugins.kill_all.set",
    transport: "rest",
    rest: { verb: "POST", route: `${HARNESS_PREFIX}/plugins/kill-all`, status: 200 },
    summary: "The operator turns the global kill flag on or off. While on, a plugin that is not bundled cannot register or mount, and the hooks of the running ones are stopped once",
    params: PluginFlagParams,
    result: PluginKillAllResult,
    errors: ["invalid_input", "capability_denied"],
    scope: Scope.ConfigAdmin,
    host: "NEW",
    hostStatus: "NEW",
    idempotent: true,
  }),
  defineMethod({
    method: "plugins.reset",
    transport: "rest",
    rest: { verb: "POST", route: `${HARNESS_PREFIX}/plugins/{id}/reset`, status: 200 },
    summary: "Drop the person's override of a shipped plugin row: it is as shipped again (`builtin`)",
    params: PluginResetParams,
    result: PluginView,
    errors: ["invalid_input"],
    scope: Scope.ConfigAdmin,
    host: "NEW",
    hostStatus: "NEW",
    idempotent: true,
  }),
  defineMethod({
    method: "ui.contributions.list",
    transport: "rest",
    rest: { verb: "GET", route: `${HARNESS_PREFIX}/ui/contributions`, status: 200 },
    summary: "What the plugins and `config/ui/` put in the app's slots (docs/specs/UI_SLOTS.md): the validated manifest entries the caller may see, a revision and the contract served",
    params: z.strictObject({
      include_preview: z.boolean().optional().meta({ description: "Also serve the entries of plugins in status `preview` (a window that previews asks; default false)" }),
      safe: z.boolean().optional().meta({ description: "Safe mode: serve only the entries that are not user-installed (no plugin of the `ui-user` or `ui-plugins` rows)" }),
    }),
    result: UiContributionsResult,
    errors: [],
    scope: Scope.Any,
    host: "NEW",
    hostStatus: "NEW",
    idempotent: true,
  }),
  defineMethod({
    method: "ui.plugins.list",
    transport: "rest",
    rest: { verb: "GET", route: `${HARNESS_PREFIX}/ui/plugins`, status: 200 },
    summary: "The installed UI plugins with status, version, last error, refusals and entries (docs/specs/UI_PLUGINS_PLAN.md)",
    params: z.strictObject({}),
    result: UiPluginListResult,
    errors: [],
    scope: Scope.ConfigAdmin,
    host: "NEW",
    hostStatus: "NEW",
    idempotent: true,
  }),
  defineMethod({
    method: "ui.slots.list",
    transport: "rest",
    rest: { verb: "GET", route: `${HARNESS_PREFIX}/ui/slots`, status: 200 },
    summary: "The slot catalogue (docs/PLUGINS.md): every slot with its contract, kinds, bindings, cardinality, scope and whether it is replaceable, built from the slot tables",
    params: z.strictObject({}),
    result: UiSlotsResult,
    errors: [],
    scope: Scope.Any,
    host: "NEW",
    hostStatus: "NEW",
    idempotent: true,
  }),
  defineMethod({
    method: "files.tree",
    transport: "rest",
    rest: { verb: "GET", route: `${HARNESS_PREFIX}/files/tree`, status: 200 },
    summary: "One level of the folders granted to a session or a project (read-only, never file content): the roots (a project: its own folder, then its repos) with no `path`, else the entries of a folder under a root",
    params: FilesTreeParams,
    result: FilesTreeResult,
    errors: ["session_not_found", "project_not_found", "path_not_granted", "invalid_params"],
    scope: Scope.Any,
    host: "NEW",
    hostStatus: "NEW",
    idempotent: true,
  }),
  defineMethod({
    method: "files.view",
    transport: "rest",
    rest: { verb: "GET", route: `${HARNESS_PREFIX}/files/view`, status: 200 },
    summary: "The text of one file inside a granted folder of a session or project, for the read-only file viewer (named `view` because `files.read` is the attachment download): refused `binary_file` (a NUL byte in the first 8 KB) and `file_too_large` (over the cap), never with content",
    params: FilesViewParams,
    result: FilesViewResult,
    errors: ["session_not_found", "project_not_found", "path_not_granted", "binary_file", "file_too_large", "invalid_params"],
    scope: Scope.Any,
    host: "NEW",
    hostStatus: "NEW",
    idempotent: true,
  }),
  defineMethod({
    method: "files.find",
    transport: "rest",
    rest: { verb: "GET", route: `${HARNESS_PREFIX}/files/find`, status: 200 },
    summary: "Files and folders by name under the folders granted to a session or a project (read-only, never file content; ranked, bounded, links never followed)",
    params: FilesFindParams,
    result: FilesFindResult,
    errors: ["session_not_found", "project_not_found", "invalid_params"],
    scope: Scope.Any,
    host: "NEW",
    hostStatus: "NEW",
    idempotent: true,
  }),
  defineMethod({
    method: "ui.plugins.validate",
    transport: "rest",
    rest: { verb: "POST", route: `${HARNESS_PREFIX}/ui/plugins/validate`, status: 200 },
    summary: "Check a plugin folder (or inline files) without writing anything: layout, manifest, entries, paths, and the compatibility gate; every problem named",
    params: UiPluginValidateParams,
    result: UiPluginValidateResult,
    errors: [],
    scope: Scope.ConfigAdmin,
    host: "NEW",
    hostStatus: "NEW",
    idempotent: true,
  }),
  defineMethod({
    method: "ui.plugins.install",
    transport: "rest",
    rest: { verb: "POST", route: `${HARNESS_PREFIX}/ui/plugins`, status: 200 },
    summary: "Install a validated plugin folder as `preview` or `active`: refused before any file is written when it is incompatible (`refusal`), unless `accept_risk` names this exact plugin, version and host; records a `ui_plugin` version",
    params: UiPluginInstallParams,
    result: UiPluginInstallResult,
    errors: [],
    scope: Scope.ConfigAdmin,
    host: "NEW",
    hostStatus: "NEW",
    idempotent: false,
  }),
  defineMethod({
    method: "ui.plugins.set_status",
    transport: "rest",
    rest: { verb: "POST", route: `${HARNESS_PREFIX}/ui/plugins/{id}/status`, status: 200 },
    summary: "Set a plugin's status (`preview`, `active`, `disabled`); the typed `application` says whether it is in effect",
    params: UiPluginSetStatusParams,
    result: UiPluginApplication,
    errors: [],
    scope: Scope.ConfigAdmin,
    host: "NEW",
    hostStatus: "NEW",
    idempotent: true,
  }),
  defineMethod({
    method: "ui.plugins.remove",
    transport: "rest",
    rest: { verb: "POST", route: `${HARNESS_PREFIX}/ui/plugins/{id}/remove`, status: 200 },
    summary: "Remove an installed UI plugin: its state is recorded as a `ui_plugin` version first, then its folder is deleted; `ui.plugins.restore` with the returned version puts it back. Refused when the host keeps no history",
    params: UiPluginRemoveParams,
    result: UiPluginRemoveResult,
    errors: ["invalid_input"],
    scope: Scope.ConfigAdmin,
    host: "NEW",
    hostStatus: "NEW",
    idempotent: false,
  }),
  defineMethod({
    method: "ui.plugins.restore",
    transport: "rest",
    rest: { verb: "POST", route: `${HARNESS_PREFIX}/ui/plugins/{id}/restore`, status: 200 },
    summary: "Put an old `ui_plugin` version back (a new version, active)",
    params: UiPluginRestoreParams,
    result: UiPluginApplication,
    errors: [],
    scope: Scope.ConfigAdmin,
    host: "NEW",
    hostStatus: "NEW",
    idempotent: false,
  }),
]);
