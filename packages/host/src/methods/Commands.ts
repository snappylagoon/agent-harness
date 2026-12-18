/**
 * The host's commands methods (docs/COMMANDS.md): list the commands a session offers, run one, and the gate that expands a typed
 * `/name` in a message. The rules live in the pure resolver of `plugin-commands` (`resolveCommand`); this file builds its inputs from the kernel
 * (the `commands` registry, who registered what, the working folder's files) and the session (its effective settings, the access
 * policy for the caller), and carries out what it resolved: one `switch` per union, each ending in `assertNever`.
 *
 * Also the read-only lists of the other menus: skills, tools and plugins. A plugin is listed by what it is, never by its options (which
 * may hold secrets).
 */

import { AiErrorCode, CommandErrorCode, InspectErrorCode, SCRIPT_TOOL_PREFIX, SkillReferenceSource, TokenCountMethod, assertNever, commandInvocation, countTexts } from "@agent-harness/core";
import type { AiCaller } from "@agent-harness/core";
import { SkillOrigin } from "@agent-harness/core/SkillOrigin";
import type { IScriptToolsService, ScriptToolListing } from "@agent-harness/agent";
import { CommandKind, CommandOrigin, CommandRequires, PluginStatus } from "@agent-harness/kernel";
import type { CommandValues, ICommandArgument, ICommandEntry, ISkillEntry, IVersionApplier, PluginTrust, RegistryKey, TurnToolRow, TurnToolsQuery } from "@agent-harness/kernel";
import type { IPluginCapabilityRow } from "../PluginGrants";
import { CommandStanding, DEFAULT_COMMAND_POLICY, ResolutionKind, argumentHint, buildCatalogue, describeProblem, disabledReason, requiresOf, resolveCommand } from "@agent-harness/plugin-commands";
import type { ICommandPolicy, ICommandRow, ICommandSource, Resolution } from "@agent-harness/plugin-commands";
import { skillSummary } from "@agent-harness/agent";
import { liveAccess } from "@agent-harness/plugin-seams/Access";
import { countBroken, resolveSkillReferences } from "@agent-harness/plugin-skills";
import type { IReferenceServer, IRegistryTool, ISkillReferenceScope, ISkillReferences } from "@agent-harness/plugin-skills";
import { SKILL_NAME_RULE, writeSkillFolder } from "@agent-harness/plugin-skills/Authored";
import { readSkillFiles, skillFolderSnapshot } from "@agent-harness/plugin-skills/Directory";
import type { ISkillFolderEntry, SkillsFiles } from "@agent-harness/plugin-skills/Directory";
import type { PluginOrigin } from "@agent-harness/protocol/wire";
import { CommandExpansionKind } from "@agent-harness/sessions";
import type { CommandExpansion, ICommandGate, Session } from "@agent-harness/sessions";
import { SessionConflict, SessionForbidden, SessionNotFound, SessionRefused, effectiveCommandSettings, SessionAction, loadSession, sessionAccess, sessionConfigOf, toolServerOf } from "@agent-harness/sessions/services";
import type { SendMessageOutput, SessionEnv } from "@agent-harness/sessions/services";
import { defaultContentHash, scrubbedContentHash } from "@agent-harness/sessions/services";
import { createHash } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import { basename, dirname, join, resolve } from "node:path";

import type { IHost } from "../Host";
import { mayOffer } from "../PluginTurnTools";
import { sessionWorkspace } from "../Workspace";
import { originOfRow, providesSeam } from "./PluginOverrides";
import { groupIdsByTool } from "./ToolGroupResolve";
import { versionsOf } from "./Versions";
import { browserToolCatalogue } from "../browser/Tools";

/** The registry the commands come from, as a hook event and a trace name it. */
export const COMMANDS_SOURCE = "commands";

/** Whether the caller's token allows what a command needs (the API maps the requirement to a scope); the engine's own callers allow all. */
export type CommandHolds = (requires: CommandRequires) => boolean;

const allowAll: CommandHolds = () => true;

// ── the catalogue ───────────────────────────────────────────────────────────────────────────────────────────────────

/** The commands of a working folder, when the `commandsWorkspace` seam is mounted and the folder is there. Read at each call. */
function workspaceSources(host: IHost, sessionId: string): ICommandSource[] {
  const root = host.kernel.root;
  const folder = root.get("commandsWorkspace");
  const path = folder === undefined ? null : sessionWorkspace(root, sessionId);
  if (folder === undefined || path === null || !existsSync(path)) {
    return [];
  }
  return folder.read(path).commands.map(({ id, entry }) => ({ id, entry, plugin: null }));
}

/** What the resolver is given for one caller in one session (or none): the catalogue, the policy, and what the caller may do. */
type CommandState = {
  readonly catalogue: readonly ICommandRow[];
  readonly policy: ICommandPolicy;
  readonly permits: (requires: CommandRequires) => boolean;
};

async function stateFor(host: IHost, env: SessionEnv, session: Session | null, caller: AiCaller, holds: CommandHolds): Promise<CommandState> {
  const root = host.kernel.root;
  const settings = session === null ? DEFAULT_COMMAND_POLICY : await effectiveCommandSettings(env, session);
  const registered: ICommandSource[] = root.commands.list().map(({ id, entry, owner }) => ({ id, entry, plugin: owner ?? null }));
  const files = session !== null && settings.workspace ? workspaceSources(host, session.id) : [];
  // what the caller may do to the session, decided once by the resolver (it reads the project role), then looked up per command
  const mayDo = {
    [CommandRequires.View]: session === null || (await sessionAccess(env, caller, session, SessionAction.View)),
    [CommandRequires.Run]: session === null || (await sessionAccess(env, caller, session, SessionAction.Run)),
    [CommandRequires.Admin]: session === null || (await sessionAccess(env, caller, session, SessionAction.Admin)),
  };
  const may = (requires: CommandRequires): boolean => {
    switch (requires) {
      case CommandRequires.View:
      case CommandRequires.Run:
      case CommandRequires.Admin:
        return mayDo[requires];
      default:
        return assertNever(requires, "command requirement");
    }
  };
  return {
    catalogue: buildCatalogue([...registered, ...files]),
    policy: { enabled: settings.enabled, disabled: settings.disabled, workspace: settings.workspace },
    permits: (requires) => holds(requires) && may(requires),
  };
}

// ── commands.list ───────────────────────────────────────────────────────────────────────────────────────────────────

/** A command a person may edit or remove: a file directly in the host's commands folder, read as the user's own (not a built-in, a plugin's example, a working folder's or a namespaced one). */
export function canEditCommand(host: IHost, entry: ICommandEntry): boolean {
  const folder = host.commandsDir;
  return folder !== null && entry.origin === CommandOrigin.User && entry.file !== undefined && resolve(dirname(entry.file)) === resolve(folder);
}

export type ListCommandsInput = { readonly caller: AiCaller; readonly sessionId?: string | null; readonly holds?: CommandHolds };

/** One command as a client lists it. */
export type CommandListed = {
  /** The registry id (unique); `name` is what a person types. */
  readonly id: string;
  readonly name: string;
  readonly namespace: string | null;
  readonly description: string;
  readonly kind: CommandKind;
  readonly arguments: readonly ICommandArgument[];
  readonly argumentHint: string;
  /** The plugins row that registered it; null for a command of a working folder. */
  readonly plugin: string | null;
  readonly origin: string;
  /** A file of the user's commands folder: `commands.save` and `commands.delete` may change it. */
  readonly canEdit: boolean;
  /** On in this session's settings (and the active one of its name). */
  readonly enabled: boolean;
  /** Why it is off: `not_enabled`, `disabled`, `workspace_off`, `colliding`, `shadowed`, `malformed`. */
  readonly disabledReason: string | null;
  /** The caller may run it. */
  readonly allowed: boolean;
  readonly requires: CommandRequires;
  readonly access: string;
  readonly confirm: boolean;
  readonly override: boolean;
  readonly standing: CommandStanding;
  readonly clientAction: string | null;
  readonly model: string | null;
  readonly allowedTools: readonly string[] | null;
};

export async function listCommands(host: IHost, input: ListCommandsInput): Promise<{ readonly items: readonly CommandListed[] }> {
  return await host.withEnv(async (env) => {
    const session = input.sessionId === undefined || input.sessionId === null ? null : await loadSession(env, input.sessionId, input.caller);
    const state = await stateFor(host, env, session, input.caller, input.holds ?? allowAll);
    return {
      items: state.catalogue.map((row) => {
        const off = disabledReason(row, state.policy);
        const requires = requiresOf(row.entry);
        return {
          id: row.id,
          name: row.name,
          namespace: row.namespace,
          description: row.entry.description,
          kind: row.entry.kind,
          arguments: row.entry.arguments ?? [],
          argumentHint: argumentHint(row.entry),
          plugin: row.plugin,
          origin: row.origin,
          canEdit: canEditCommand(host, row.entry),
          enabled: off === null,
          disabledReason: off,
          allowed: state.permits(requires),
          requires,
          access: row.entry.access,
          confirm: row.entry.confirm === true,
          override: row.entry.override === true,
          standing: row.standing,
          clientAction: row.entry.clientAction ?? null,
          model: row.entry.model ?? null,
          allowedTools: row.entry.allowedTools ?? null,
        };
      }),
    };
  });
}

// ── commands.run ────────────────────────────────────────────────────────────────────────────────────────────────────

export type RunCommandInput = {
  readonly caller: AiCaller;
  readonly sessionId: string;
  /** The name, with or without the slash. */
  readonly command: string;
  /** The text after the name, or the arguments by name. */
  readonly arguments?: string | Readonly<Record<string, unknown>>;
  /** The person confirmed a command that asks for it. */
  readonly confirmed?: boolean;
  readonly holds?: CommandHolds;
};

/** What a run did, by kind of command. */
export type CommandRunOutput =
  | { readonly kind: typeof CommandKind.Prompt; readonly command: string; readonly text: string; readonly sent: SendMessageOutput }
  | { readonly kind: typeof CommandKind.Action; readonly command: string; readonly ok: boolean; readonly message: string; readonly effects: readonly string[] }
  | { readonly kind: typeof CommandKind.Client; readonly command: string; readonly clientAction: string; readonly arguments: CommandValues };

const slashless = (name: string): string => (name.startsWith("/") ? name.slice(1) : name);

/** The refusal a resolution that did not resolve is, as the error a client reads. Exhaustive over the other states. */
function refusalOf(resolution: Exclude<Resolution, { readonly kind: typeof ResolutionKind.Resolved }>): SessionRefused | SessionForbidden | SessionNotFound {
  switch (resolution.kind) {
    case ResolutionKind.Unknown:
      return new SessionNotFound(CommandErrorCode.NotFound, `no command /${resolution.name}${resolution.suggestions.length === 0 ? "" : `: did you mean ${resolution.suggestions.map((one) => `/${one}`).join(", ")}?`}`, {
        command: resolution.name,
        suggestions: resolution.suggestions,
      });
    case ResolutionKind.Disabled:
      return new SessionRefused(CommandErrorCode.Disabled, `/${resolution.command.name} is off in this session (${resolution.why})`, { command: resolution.command.name, reason: resolution.why });
    case ResolutionKind.Forbidden:
      return new SessionForbidden(CommandErrorCode.Forbidden, `you may not run /${resolution.command.name}: it needs the right to ${resolution.requires} this session`, { command: resolution.command.name, requires: resolution.requires });
    case ResolutionKind.InvalidArguments:
      return new SessionRefused(CommandErrorCode.InvalidArguments, `/${resolution.command.name}: ${resolution.problems.map(describeProblem).join("; ")}`, {
        command: resolution.command.name,
        hint: argumentHint(resolution.command.entry),
        problems: resolution.problems.map((problem) => ({ kind: problem.kind, message: describeProblem(problem) })),
      });
    case ResolutionKind.NeedsConfirmation:
      return new SessionRefused(CommandErrorCode.NeedsConfirmation, `/${resolution.command.name} asks for confirmation: run it again with confirmed set`, { command: resolution.command.name });
    default:
      return assertNever(resolution, "command resolution");
  }
}

/** Carry out a resolved command: a prompt is sent as a message, an action runs with the caller's identity, a client command is handed back. */
async function perform(host: IHost, input: RunCommandInput, resolution: Extract<Resolution, { readonly kind: typeof ResolutionKind.Resolved }>): Promise<CommandRunOutput> {
  const { command, plan } = resolution;
  host.kernel.root.provenance.record({ kind: "command", registry: "commands" satisfies RegistryKey, id: command.id, ref: input.sessionId });
  switch (plan.kind) {
    case CommandKind.Prompt: {
      const sent = await host.startTurn({
        caller: input.caller,
        sessionId: input.sessionId,
        message: plan.text,
        metadata: { command: command.name },
        mentionText: typedArguments(input.arguments),
        commandLine: [`/${command.name}`, typedArguments(input.arguments)].filter((part) => part !== "").join(" "),
        expansion: { name: command.name, source: COMMANDS_SOURCE, argumentKeys: plan.argumentKeys },
      });
      return { kind: CommandKind.Prompt, command: command.name, text: plan.text, sent };
    }
    case CommandKind.Action: {
      const outcome = await plan.handler(plan.values, { sessionId: input.sessionId, caller: input.caller, host });
      return { kind: CommandKind.Action, command: command.name, ok: outcome.ok, message: outcome.message, effects: outcome.ok ? outcome.effects : [] };
    }
    case CommandKind.Client:
      return { kind: CommandKind.Client, command: command.name, clientAction: plan.clientAction, arguments: plan.values };
    default:
      return assertNever(plan, "command plan");
  }
}

export async function runCommand(host: IHost, input: RunCommandInput): Promise<CommandRunOutput> {
  const resolution = await host.withEnv(async (env) => {
    const session = await loadSession(env, input.sessionId, input.caller);
    const state = await stateFor(host, env, session, input.caller, input.holds ?? allowAll);
    return resolveCommand({ name: slashless(input.command), arguments: input.arguments ?? "", confirmed: input.confirmed === true, sessionId: input.sessionId, ...state });
  });
  switch (resolution.kind) {
    case ResolutionKind.Resolved:
      return await perform(host, input, resolution);
    case ResolutionKind.Unknown:
    case ResolutionKind.Disabled:
    case ResolutionKind.Forbidden:
    case ResolutionKind.InvalidArguments:
    case ResolutionKind.NeedsConfirmation:
      throw refusalOf(resolution);
    default:
      return assertNever(resolution, "command resolution");
  }
}

// ── skill mentions ──────────────────────────────────────────────────────────────────────────────────────────────────

/**
 * The body of the skill `name` as a mention appends it: rendered with no inputs. A user mention is explicit, so a skill that keeps itself from
 * the model (`disableModelInvocation`) is allowed; the commands settings do not gate skills. A name that is no skill, or a skill that needs inputs, is null.
 */
function renderedSkill(host: IHost, name: string, mention?: { readonly arguments: string; readonly sessionId: string }): string | null {
  const entry = host.kernel.root.skills.get(name);
  if (entry === undefined || entry.userInvocable === false) {
    return null;
  }
  try {
    if (mention !== undefined) {
      // the trace names the skill and the hash of the text that was used (the entry's `version`)
      host.kernel.root.provenance.record({ kind: "skill", registry: "skills" satisfies RegistryKey, id: name, ref: mention.sessionId });
    }
    return entry.invoke === undefined ? entry.render() : entry.invoke({ arguments: mention?.arguments ?? "", ...(mention === undefined ? {} : { sessionId: mention.sessionId }) });
  } catch {
    return null;
  }
}

/** The text of the arguments a person typed: what `commands.run` reads for `$skill` mentions (never the command's own template). */
const typedArguments = (given: RunCommandInput["arguments"]): string =>
  typeof given === "string" ? given : Object.values(given ?? {}).filter((value): value is string => typeof value === "string").join(" ");

// ── the message gate ────────────────────────────────────────────────────────────────────────────────────────────────

/**
 * The port the session layer asks (`env.commands`): the same resolver as `commands.run`. A name no command has is not a command
 * (the message goes on as typed); a command that is off, forbidden or wrongly called refuses the send; a prompt command is expanded;
 * an action or a client command is refused (`command_not_expandable`: a send has no one to confirm and no app to hand it to).
 */
export function commandGate(host: IHost): ICommandGate {
  return {
    skillBody: (name, mention) => renderedSkill(host, name, mention),
    async expand({ env, session, caller, text }): Promise<CommandExpansion> {
      const invocation = commandInvocation(text);
      if (invocation === null) {
        return { kind: CommandExpansionKind.NotACommand };
      }
      const state = await stateFor(host, env, session, caller, allowAll);
      const resolution = resolveCommand({ name: invocation.name, arguments: invocation.rest, confirmed: false, sessionId: session.id, ...state });
      switch (resolution.kind) {
        case ResolutionKind.Unknown:
          return { kind: CommandExpansionKind.NotACommand };
        case ResolutionKind.Resolved: {
          const plan = resolution.plan;
          switch (plan.kind) {
            case CommandKind.Prompt:
              host.kernel.root.provenance.record({ kind: "command", registry: "commands" satisfies RegistryKey, id: resolution.command.id, ref: session.id });
              return { kind: CommandExpansionKind.Expanded, text: plan.text, name: resolution.command.name, source: COMMANDS_SOURCE, argumentKeys: plan.argumentKeys };
            case CommandKind.Action:
            case CommandKind.Client:
              throw new SessionRefused(CommandErrorCode.NotExpandable, `/${resolution.command.name} is ${plan.kind === CommandKind.Action ? "an action" : "something the app does"}, not a prompt: run it with commands.run`, { command: resolution.command.name });
            default:
              return assertNever(plan, "command plan");
          }
        }
        case ResolutionKind.Disabled:
        case ResolutionKind.Forbidden:
        case ResolutionKind.InvalidArguments:
        case ResolutionKind.NeedsConfirmation:
          throw refusalOf(resolution);
        default:
          return assertNever(resolution, "command resolution");
      }
    },
  };
}

// ── skills, tools and plugins ───────────────────────────────────────────────────────────────────────────────────────

/** Where a skill comes from (core `SkillOrigin`): kept exported here for the importers of the host. */
export { SkillOrigin };

export type SkillListed = {
  readonly name: string;
  readonly description: string;
  readonly loading: string;
  readonly plugin: string | null;
  readonly inputs: readonly { readonly name: string; readonly description: string }[];
  /** `user`, `bundle:<name>`, `internal`, `shipped`, or the harness folder it was read from: `claude`, `dsh`, `agents`, `codex`, `antigravity` (core `SkillOrigin`). */
  readonly origin: string;
  /** Only a user-owned skill can be written with `skills.put`: the others are copied to edit. */
  readonly editable: boolean;
  /** How many tools and MCP servers the skill refers to, and how many of those are not `found`. */
  readonly referenceCount: number;
  readonly brokenCount: number;
  /** An ESTIMATE of what the skill occupies in context (`tokensMethod`): the listing is always there, the body when it loads, the files when they are read. */
  readonly tokens: { readonly listing: number; readonly body: number; readonly files: number };
  readonly tokensMethod: TokenCountMethod;
  /** The scope of the script tools linked to the skill; null when none is linked. */
  readonly scope: "user" | "project" | null;
  /** The script tools whose manifest names the skill. */
  readonly linkedTools: readonly string[];
};

/** The skill as `skillSummary` and the loader know it, when the entry is a folder's: its `when_to_use` and attached text files. */
const skillOf = (entry: object): Partial<ISkillFolderEntry>["skill"] => (entry as Partial<ISkillFolderEntry>).skill;

/**
 * What a skill costs in context, by the shared counter (`countTexts`, an estimate): `listing` is the line the model always sees (name, then the description with
 * its `when_to_use`, cut as `skillSummary` cuts it), `body` the template as rendered, `files` the attached text files (their paths and contents).
 */
function skillTokens(name: string, entry: ISkillEntry): { readonly tokens: SkillListed["tokens"]; readonly tokensMethod: TokenCountMethod } {
  const skill = skillOf(entry);
  const listing = `- ${name}: ${skillSummary({ description: entry.description ?? "", whenToUse: skill?.whenToUse ?? null })}`;
  const files = Object.entries(skill?.files ?? {}).map(([path, text]) => `${path}\n${text}`).join("\n");
  const [listingTokens = 0, bodyTokens = 0, filesTokens = 0] = countTexts([listing, entry.render(), files]);
  return { tokens: { listing: listingTokens, body: bodyTokens, files: filesTokens }, tokensMethod: TokenCountMethod.Estimate };
}

const INTERNAL_SKILLS_MODULE = "@agent-harness/plugin-skills/Internal";

const skillFilesOf = (host: IHost): SkillsFiles | undefined => host.kernel.root.get("skillsFiles" as never) as SkillsFiles | undefined;

/** The origin of a registered skill: a folder under a user-owned root is `user`, one read from another harness's folder says which (read-only), an id with a `<name>:` prefix is a bundle's, the internal plugin's is `internal`, the rest is shipped. */
function originOf(host: IHost, id: string, entry: object, owner: string | undefined): string {
  const directory = (entry as Partial<ISkillFolderEntry>).directory;
  if (directory !== undefined && skillFilesOf(host)?.owns(directory) === true) {
    return SkillOrigin.User;
  }
  const external = (entry as Partial<ISkillFolderEntry>).origin;
  if (external !== undefined) {
    return external;
  }
  const colon = id.indexOf(":");
  if (colon > 0) {
    return `bundle:${id.slice(0, colon)}`;
  }
  const module = owner === undefined ? undefined : host.kernel.snapshot().plugins.find((plugin) => plugin.id === owner)?.module;
  return module === INTERNAL_SKILLS_MODULE ? SkillOrigin.Internal : SkillOrigin.Shipped;
}

const loadingOf = (entry: object): string => (entry as { readonly skill?: { readonly loading?: string } }).skill?.loading ?? "on_demand";

// ── what a skill refers to ──────────────────────────────────────────────────────────────────────────────────────────

/** The resolutions kept per host: valid for one registry revision, keyed by skill content and by the scope (MCP servers, session tool list). */
type ReferenceCache = { revision: number; readonly entries: Map<string, ISkillReferences> };

const referenceCaches = new WeakMap<IHost, ReferenceCache>();
const MAX_CACHED_REFERENCES = 2000;

/** How many resolutions were computed (not served from the cache): for the cache test. */
export const referenceResolutions = { count: 0 };

type ReferenceScope = { readonly scope: ISkillReferenceScope; readonly fingerprint: string };

/** The scope of a call: with a session, the tools its agent has on (unset: every tool); without, none. */
async function referenceScopeOf(host: IHost, input: { readonly caller?: AiCaller; readonly sessionId?: string | null }): Promise<ReferenceScope> {
  if (input.sessionId === undefined || input.sessionId === null || input.caller === undefined) {
    return { scope: {}, fingerprint: "" };
  }
  const caller = input.caller;
  const sessionId = input.sessionId;
  const enabled = await host.withEnv(async (env) => {
    const session = await loadSession(env, sessionId, caller);
    return (await sessionConfigOf(env, session)).agent?.tools?.enabled ?? null;
  });
  return enabled === null ? { scope: {}, fingerprint: "" } : { scope: { enabledTools: new Set(enabled) }, fingerprint: [...enabled].sort().join(",") };
}

/** The references of every mounted skill (or the one named), resolved against the live registry and MCP servers. */
function referencesOf(host: IHost, rows: readonly { readonly id: string; readonly entry: { readonly render: () => string; readonly allowedTools?: readonly string[] } }[], scoped: ReferenceScope): Map<string, ISkillReferences> {
  const tools = host.kernel.root.tools;
  let cache = referenceCaches.get(host);
  if (cache === undefined || cache.revision !== tools.revision || cache.entries.size > MAX_CACHED_REFERENCES) {
    cache = { revision: tools.revision, entries: new Map() };
    referenceCaches.set(host, cache);
  }
  // with no `mcp-servers` row mounted there are no servers to refer to
  const servers: IReferenceServer[] = host.kernel.root.get("mcp") === undefined ? [] : host.listMcpServers().items.map((server) => ({ id: server.id, enabled: server.enabled }));
  const registry: IRegistryTool[] = tools.list().map(({ id, owner }) => ({ name: id, server: toolServerOf(id), plugin: owner ?? null, enabled: true }));
  const context = createHash("sha1").update(JSON.stringify([servers, scoped.fingerprint])).digest("hex");
  const result = new Map<string, ISkillReferences>();
  for (const { id, entry } of rows) {
    const body = entry.render();
    const allowedTools = [...(entry.allowedTools ?? [])];
    const key = createHash("sha1").update(JSON.stringify([id, body, allowedTools, context])).digest("hex");
    let references = cache.entries.get(key);
    if (references === undefined) {
      referenceResolutions.count += 1;
      references = resolveSkillReferences({ allowedTools, body, tools: [] }, registry, servers, scoped.scope);
      cache.entries.set(key, references);
    }
    result.set(id, references);
  }
  return result;
}

type SkillLinks = { readonly scope: "user" | "project" | null; readonly linkedTools: readonly string[] };
const NO_LINKS: SkillLinks = { scope: null, linkedTools: [] };

/** For each skill name the script tools (and the plugin turn-tool rows) that name it and their scope (the first tool's: the skill and its tools are written into one scope). */
function linksOf(scripts: readonly ScriptToolListing[], plugged: readonly PluggedToolRow[] = []): Map<string, SkillLinks> {
  const links = new Map<string, SkillLinks>();
  const add = (skill: string, scope: "user" | "project" | null, name: string): void => {
    const known = links.get(skill);
    links.set(skill, { scope: known?.scope ?? scope, linkedTools: [...(known?.linkedTools ?? []), name] });
  };
  for (const one of scripts) {
    if (one.skill !== null) {
      add(one.skill, one.scope, one.name);
    }
  }
  for (const { row } of plugged) {
    if (row.skill !== undefined && row.skill !== null) {
      add(row.skill, row.scope ?? null, row.name);
    }
  }
  return links;
}

/** A turn-tool row a plugin listed, with the plugin that listed it. */
export type PluggedToolRow = { readonly plugin: string; readonly row: TurnToolRow };

/**
 * The rows the `list` of each live `turn_tools` entry gives (same grant predicate as a turn). With a session its id is asked, else no project
 * (the settings screens have none). A throw or rejection gives no rows for that entry and is logged; a list never fails because of them.
 */
export async function pluginTurnToolRows(host: IHost, sessionId?: string | null): Promise<readonly PluggedToolRow[]> {
  const query: TurnToolsQuery = sessionId === undefined || sessionId === null ? { projectRoot: null } : { sessionId };
  const plugins = host.kernel.snapshot().plugins;
  const rows: PluggedToolRow[] = [];
  for (const { id, entry, owner } of host.kernel.root.turnTools.list()) {
    if (entry.list === undefined || owner === undefined || !mayOffer(plugins.find((plugin) => plugin.id === owner), true)) {
      continue;
    }
    try {
      rows.push(...(await entry.list(query)).map((row) => ({ plugin: owner, row })));
    } catch (error) {
      process.stderr.write(`plugin:${owner} turn tools "${id}" list failed: ${error instanceof Error ? error.message : String(error)}\n`);
    }
  }
  return rows;
}

/** `skills.list`: the skills mounted now, with how many tools each refers to (in the session, when one is given). */
export async function listSkills(host: IHost, input: { readonly caller: AiCaller; readonly sessionId?: string | null }): Promise<{ readonly items: readonly SkillListed[] }> {
  const rows = host.kernel.root.skills.list();
  const references = referencesOf(host, rows, await referenceScopeOf(host, input));
  const links = linksOf(await scriptToolsOf(host, input.sessionId, input.caller), await pluginTurnToolRows(host, input.sessionId));
  return {
    items: rows.map(({ id, entry, owner }) => {
      const origin = originOf(host, id, entry, owner);
      const found = references.get(id) as ISkillReferences;
      return {
        name: id,
        description: entry.description ?? "",
        loading: loadingOf(entry),
        plugin: owner ?? null,
        inputs: Object.entries(entry.inputs ?? {}).map(([name, description]) => ({ name, description })),
        origin,
        editable: origin === SkillOrigin.User,
        referenceCount: found.tools.length + found.mcp_servers.length,
        brokenCount: countBroken(found),
        ...skillTokens(id, entry),
        ...(links.get(id) ?? NO_LINKS),
      };
    }),
  };
}

export type SkillDetailed = SkillListed & {
  readonly body: string;
  readonly userInvocable: boolean;
  readonly allowedTools: readonly string[];
  readonly references: ISkillReferences;
};

/** `skills.get`: one skill in full, with what the model reads of it and what it refers to (in the session, when one is given). */
export async function getSkill(host: IHost, name: string, input: { readonly caller: AiCaller; readonly sessionId?: string | null }): Promise<SkillDetailed> {
  const scoped = await referenceScopeOf(host, input);
  const detailed = skillDetailed(host, name, scoped);
  return { ...detailed, ...(linksOf(await scriptToolsOf(host, input.sessionId, input.caller), await pluginTurnToolRows(host, input.sessionId)).get(name) ?? NO_LINKS) };
}

function skillDetailed(host: IHost, name: string, scoped: ReferenceScope): SkillDetailed {
  const row = host.kernel.root.skills.list().find((one) => one.id === name);
  if (row === undefined) {
    throw new SessionNotFound(InspectErrorCode.SkillNotFound, `no skill named '${name}' is mounted`);
  }
  const { entry, owner } = row;
  const origin = originOf(host, name, entry, owner);
  const references = referencesOf(host, [row], scoped).get(name) as ISkillReferences;
  return {
    name,
    description: entry.description ?? "",
    loading: loadingOf(entry),
    plugin: owner ?? null,
    inputs: Object.entries(entry.inputs ?? {}).map(([inputName, description]) => ({ name: inputName, description })),
    origin,
    editable: origin === SkillOrigin.User,
    referenceCount: references.tools.length + references.mcp_servers.length,
    brokenCount: countBroken(references),
    ...skillTokens(name, entry),
    ...NO_LINKS,
    body: entry.render(),
    userInvocable: entry.userInvocable !== false,
    allowedTools: [...(entry.allowedTools ?? [])],
    references,
  };
}

// ── the history of the person's own skills ──────────────────────────────────────────────────────────────────────────

/**
 * The content hash of a skill: of its SKILL.md and the text files beside it, as the history stores it (after the secret scrub), and nothing else (not the
 * absolute folder, not the load hash). What `skills.put` answers as `content_hash` and takes as `expected_revision`.
 */
export const skillContentHash = (skillMd: string, files: Readonly<Record<string, string>>): string => scrubbedContentHash({ skillMd, files });

/** The hash the registration gives a recorded (already scrubbed) skill content: the same fields as `skillContentHash`. */
export function skillHashOf(content: Readonly<Record<string, unknown>> | null): string {
  return content === null ? scrubbedContentHash(null) : defaultContentHash({ skillMd: content["skillMd"], files: content["files"] });
}

type SkillCaller = { readonly id: string };

/** The folders a write may use: where this skill lives (a user-owned skill's own folder) or where a new one goes. */
function writeTargetOf(host: IHost, name: string): { readonly root: string; readonly folder: string } {
  const files = skillFilesOf(host);
  const directory = files?.directory ?? null;
  if (files === undefined || directory === null) {
    throw new SessionRefused("invalid_input", "this host keeps no folder for the user's skills");
  }
  const row = host.kernel.root.skills.list().find((one) => one.id === name);
  if (row !== undefined) {
    const origin = originOf(host, name, row.entry, row.owner);
    if (origin !== SkillOrigin.User) {
      throw new SessionRefused("invalid_input", `'${name}' is a ${origin} skill and cannot be edited: copy it to your own skills (give it a new name) to change it`);
    }
    const folder = (row.entry as Partial<ISkillFolderEntry>).directory;
    if (folder !== undefined && basename(folder) === name) {
      return { root: dirname(folder), folder };
    }
  }
  return { root: directory, folder: join(directory, name) };
}

/** The hash the skill folder has now (the hash of null when there is none): what a revision and a restore compare. */
function liveHashOf(folder: string): string {
  const path = join(folder, "SKILL.md");
  return existsSync(path) ? skillContentHash(readFileSync(path, "utf8"), readSkillFiles(folder).files) : skillHashOf(null);
}

const reasonOf = (error: unknown): string => (error instanceof Error ? error.message : String(error));

/**
 * `skills.put`: write a user-owned skill (its `SKILL.md` and the text files beside it) through the writer `skill_write` uses; the files not named are removed.
 * A skill of another origin is refused (copy it to your own), a name off the rule is refused, a folder that does not load is put back and refused. It runs no
 * script: a dynamic `!command` in the body stays under the deployment's own `dynamicContext` policy when the skill is used. With `expectedRevision` a skill
 * that no longer hashes so is `version_conflict` and nothing is written. The write is recorded after it succeeded (best effort: the save stands when the history fails).
 */
export async function putSkill(
  host: IHost,
  input: { readonly name: string; readonly skillMd: string; readonly files?: Readonly<Record<string, string>>; readonly expectedRevision?: string; readonly note?: string; readonly caller?: SkillCaller },
): Promise<{ readonly skill: SkillDetailed; readonly contentHash: string; readonly version: number | null; readonly history?: "skipped_too_large" }> {
  if (!SKILL_NAME_RULE.test(input.name)) {
    throw new SessionRefused("invalid_input", `"${input.name}" is not a skill name: lowercase words joined by single hyphens`);
  }
  const target = writeTargetOf(host, input.name);
  if (input.expectedRevision !== undefined && liveHashOf(target.folder) !== input.expectedRevision) {
    throw new SessionConflict(AiErrorCode.VersionConflict, `'${input.name}' changed since it was read (revision ${input.expectedRevision}): read it again`);
  }
  let written: ReturnType<typeof writeSkillFolder>;
  try {
    written = writeSkillFolder(target.root, input.name, input.skillMd, input.files ?? {});
  } catch (error) {
    throw new SessionRefused("invalid_input", reasonOf(error));
  }
  skillFilesOf(host)?.refresh();
  const snapshot = skillFolderSnapshot(target.folder, written.skill);
  const recorder = versionsOf(host);
  let version: number | null = null;
  let history: "skipped_too_large" | undefined;
  if (recorder?.enabled === true) {
    try {
      const recorded = await recorder.recordFull("skill", input.name, snapshot, {
        author: input.caller?.id ?? null,
        source: "api",
        ...(input.note === undefined ? {} : { note: input.note }),
        parentVersion: recorder.latestOf("skill", input.name),
      });
      version = recorded.version;
      history = recorded.history;
    } catch (error) {
      console.warn(`skill history could not record '${input.name}': ${reasonOf(error)}`);
    }
  }
  return {
    skill: skillDetailed(host, input.name, { scope: {}, fingerprint: "" }),
    contentHash: skillContentHash(String(snapshot["skillMd"]), snapshot["files"] as Record<string, string>),
    version,
    ...(history === undefined ? {} : { history }),
  };
}

/**
 * The skills applier of the history (kind `skill`, key the skill name): a restore writes the recorded `SKILL.md` and files back through the same writer as
 * `skills.put` (the loader's checks run again), and runs no script. It refuses when the skill on disk is not what the latest version recorded
 * (`version_conflict`) and for a skill that is not the person's own.
 */
export function skillsApplier(host: IHost): IVersionApplier {
  return {
    async apply(key, content, context): Promise<void> {
      if (!SKILL_NAME_RULE.test(key)) {
        throw new SessionRefused(AiErrorCode.VersionKindUnsupported, `'${key}' is not the key of a skill`);
      }
      if (content === null) {
        throw new SessionRefused(AiErrorCode.VersionKindUnsupported, "a skill has no tombstone to restore");
      }
      const target = writeTargetOf(host, key);
      if (context.latestHash !== null && liveHashOf(target.folder) !== context.latestHash) {
        throw new SessionConflict(AiErrorCode.VersionConflict, `'${key}' changed on disk since its latest version: save or reload it first`);
      }
      try {
        writeSkillFolder(target.root, key, String(content["skillMd"] ?? ""), (content["files"] ?? {}) as Record<string, string>);
      } catch (error) {
        throw new SessionRefused("invalid_input", reasonOf(error));
      }
      skillFilesOf(host)?.refresh();
    },
  };
}

export type ToolDetailed = {
  readonly scope: "user" | "project" | null;
  readonly linkedSkill: string | null;
  readonly name: string;
  readonly description: string;
  readonly access: "read" | "write";
  readonly enabled: boolean;
  readonly workspace: string | null;
  readonly plugin: string | null;
  readonly inputSchema: Readonly<Record<string, unknown>>;
  readonly outputSchema: Readonly<Record<string, unknown>> | null;
  readonly server: string | null;
  readonly tokens: number;
  readonly tokensMethod: TokenCountMethod;
  /** The skills that refer to it (declared or detected), without a session's scope. */
  readonly usedBySkills: readonly string[];
  /** The ids of the tool groups it belongs to: derived and custom, sorted. */
  readonly groups: readonly string[];
};

/** An ESTIMATE of the tokens a tool's definition (name, description, input schema: what the model is sent) adds to every request, by the shared counter (`countTexts`). */
function definitionTokens(name: string, entry: { readonly description?: string; readonly inputSchema?: unknown }): number {
  return countTexts([JSON.stringify({ name, description: entry.description ?? "", inputSchema: entry.inputSchema ?? {} })])[0] ?? 0;
}

/** `tools.get`: one tool in full: the schemas of its input and, when it declares one, of its result. Never a session's working folder. */
export async function getTool(host: IHost, name: string): Promise<ToolDetailed> {
  const row = host.kernel.root.tools.list().find((one) => one.id === name);
  if (row === undefined) {
    throw new SessionNotFound(InspectErrorCode.ToolNotFound, `no tool named '${name}' is mounted`);
  }
  const { entry, owner } = row;
  const groups = (await toolGroupIds(host)).get(name) ?? [];
  return {
    name,
    description: entry.description ?? "",
    access: entry.access === "read" ? "read" : "write",
    enabled: true,
    workspace: null,
    plugin: owner ?? null,
    inputSchema: entry.inputSchema ?? {},
    outputSchema: entry.outputSchema ?? null,
    server: toolServerOf(name),
    tokens: definitionTokens(name, entry),
    tokensMethod: TokenCountMethod.Estimate,
    usedBySkills: usedBySkills(host, name),
    groups,
    scope: null,
    linkedSkill: null,
  };
}

/** The names of the skills whose references name the tool, declared or detected. */
function usedBySkills(host: IHost, tool: string): string[] {
  const rows = host.kernel.root.skills.list();
  const references = referencesOf(host, rows, { scope: {}, fingerprint: "" });
  return rows.filter(({ id }) => (references.get(id) as ISkillReferences).tools.some((one) => one.name === tool && one.source !== SkillReferenceSource.Own)).map(({ id }) => id);
}

export type ToolListed = {
  readonly name: string;
  readonly description: string;
  readonly access: "read" | "write";
  /** In this session's tool list (`agent.tools.enabled`; unset: every tool). */
  readonly enabled: boolean;
  /** The working folder of a file tool, shown only to the session's owner; null otherwise. */
  readonly workspace: string | null;
  readonly plugin: string | null;
  /** The MCP server the tool belongs to; null for any other tool. */
  readonly server: string | null;
  /** An ESTIMATE of the tokens its definition adds to every request. */
  readonly tokens: number;
  readonly tokensMethod: TokenCountMethod;
  /** The ids of the tool groups it belongs to: the derived ones (topic, MCP server) and the custom ones, sorted. */
  readonly groups: readonly string[];
  /** For a script tool: where it lives; null for any other tool. */
  readonly scope: "user" | "project" | null;
  /** For a script tool: the skill it is linked to; null otherwise. */
  readonly linkedSkill: string | null;
};

/** The group ids of every mounted tool, by tool name: derived groups of the registry plus the host-wide custom ones. */
async function toolGroupIds(host: IHost, scripts: readonly ScriptToolListing[] = [], plugged: readonly PluggedToolRow[] = []): Promise<Map<string, string[]>> {
  const custom = await host.withEnv((env) => env.uow.toolGroups.list());
  const tools = host.kernel.root.tools.list().map(({ id, entry, owner }) => ({ name: id, access: entry.access ?? "write", plugin: owner ?? null, server: toolServerOf(id) }));
  // a script tool has no MCP server: its `___` is the prefix of the script tools, not a server separator
  const turn = scripts.map((one) => ({ name: `${SCRIPT_TOOL_PREFIX}${one.name}`, access: one.access, plugin: SCRIPT_TOOLS_PLUGIN, server: null }));
  // the visible-browser tools are turn tools too (built per turn with the native controller): not in the registry, so without a row here their group (`topic:browser`) matched nothing
  const registered = new Set(tools.map(({ name }) => name));
  const browser = browserToolCatalogue().filter(({ name }) => !registered.has(name)).map(({ name, access }) => ({ name, access, plugin: null, server: null }));
  const known = new Set([...registered, ...turn.map(({ name }) => name), ...browser.map(({ name }) => name)]);
  const pluginRows = plugged.filter(({ row }) => !known.has(row.name)).map(({ plugin, row }) => ({ name: row.name, access: row.access, plugin, server: null }));
  return groupIdsByTool([...tools, ...turn, ...browser, ...pluginRows], custom);
}

const SCRIPT_TOOLS_PLUGIN = "script-tools";

/**
 * The script tools of the `script-tools` service. With a session: its project root (the user scope alone when it has none).
 * With no session (the settings screens have none): the user scope plus the project scope of every project the caller can list;
 * a project tool shadows a user tool of the same name, and the first project that has a name keeps it.
 * Not in the tool registry: they are turn tools. No service, no `list` or a failing read: none (a list never fails because of them).
 */
export async function scriptToolsOf(host: IHost, sessionId: string | null | undefined, caller?: AiCaller): Promise<readonly ScriptToolListing[]> {
  const service = host.kernel.root.get("script-tools") as IScriptToolsService | undefined;
  if (service?.list === undefined) {
    return [];
  }
  try {
    if (sessionId !== undefined && sessionId !== null) {
      return await service.list((await service.projectRootOf?.(sessionId)) ?? null);
    }
    const roots = caller === undefined ? [] : (await host.listProjects({ caller })).map((project) => project.rootPath);
    return mergeScriptTools(await Promise.all([null, ...roots].map((root) => service.list!(root))));
  } catch {
    return [];
  }
}

/** The lists of several roots as one: per name a project row beats a user row, and the earlier list beats a later one of the same scope. Sorted by name. */
export function mergeScriptTools(lists: readonly (readonly ScriptToolListing[])[]): readonly ScriptToolListing[] {
  const byName = new Map<string, ScriptToolListing>();
  for (const row of lists.flat()) {
    const known = byName.get(row.name);
    if (known === undefined || (known.scope === "user" && row.scope === "project")) {
      byName.set(row.name, row);
    }
  }
  return [...byName.values()].sort((left, right) => left.name.localeCompare(right.name));
}

/** `tools.list`: the tools mounted, and for a session whether each is enabled in it. */
export async function listTools(host: IHost, input: { readonly caller: AiCaller; readonly sessionId?: string | null }): Promise<{ readonly items: readonly ToolListed[] }> {
  const scripts = await scriptToolsOf(host, input.sessionId, input.caller);
  const plugged = await pluginTurnToolRows(host, input.sessionId);
  const groups = await toolGroupIds(host, scripts, plugged);
  return await host.withEnv(async (env) => {
    const session = input.sessionId === undefined || input.sessionId === null ? null : await loadSession(env, input.sessionId, input.caller);
    const enabled = session === null ? null : ((await sessionConfigOf(env, session)).agent?.tools?.enabled ?? null);
    const owner = session !== null && session.ownerId === input.caller.id;
    const conversationId = session === null ? null : session.id.replaceAll("-", "");
    const registered = host.kernel.root.tools.list();
    const names = new Set(registered.map(({ id }) => id));
    // the visible-browser tools are turn tools (built per turn with the native controller): the registry does not hold them, so they are listed here, never twice
    const turnTools = browserToolCatalogue().filter(({ name }) => !names.has(name)).map(({ name, description, access }) => ({
      name, description, access, enabled: enabled === null || enabled.includes(name), workspace: null, plugin: null, server: null, tokens: definitionTokens(name, { description }), tokensMethod: TokenCountMethod.Estimate, groups: groups.get(name) ?? [], scope: null, linkedSkill: null,
    }));
    // the script tools are turn tools too (built each turn from their folders): the one `tools.list` shows is the one the model is offered, a disabled one is off
    const scriptTurnTools: ToolListed[] = scripts
      .map((one) => ({ one, name: `${SCRIPT_TOOL_PREFIX}${one.name}` }))
      .filter(({ name }) => !names.has(name))
      .map(({ one, name }) => ({
        name, description: one.description, access: one.access, enabled: one.state === "active" && (enabled === null || enabled.includes(name)), workspace: null, plugin: SCRIPT_TOOLS_PLUGIN, server: null,
        tokens: definitionTokens(name, { description: one.description }), tokensMethod: TokenCountMethod.Estimate, groups: groups.get(name) ?? [], scope: one.scope, linkedSkill: one.skill,
      }));
    // the rows a plugin's turn-tools entry lists: never twice, never shadowing a core, browser or script tool
    const taken = new Set([...names, ...turnTools.map(({ name }) => name), ...scriptTurnTools.map(({ name }) => name)]);
    const pluggedTurnTools: ToolListed[] = [];
    for (const { plugin, row } of plugged) {
      if (taken.has(row.name)) {
        continue;
      }
      taken.add(row.name);
      pluggedTurnTools.push({
        name: row.name, description: row.description, access: row.access, enabled: (row.state === undefined || row.state === "active") && (enabled === null || enabled.includes(row.name)), workspace: null, plugin, server: null,
        tokens: definitionTokens(row.name, { description: row.description }), tokensMethod: TokenCountMethod.Estimate, groups: groups.get(row.name) ?? [], scope: row.scope ?? null, linkedSkill: row.skill ?? null,
      });
    }
    return {
      items: [...registered.map(({ id, entry, owner: plugin }) => ({
        name: id,
        description: entry.description ?? "",
        access: entry.access ?? "write",
        enabled: enabled === null || enabled.includes(id),
        workspace: owner && entry.workspace !== undefined ? entry.workspace({ conversationId }) : null,
        plugin: plugin ?? null,
        server: toolServerOf(id),
        tokens: definitionTokens(id, entry),
        tokensMethod: TokenCountMethod.Estimate,
        groups: groups.get(id) ?? [],
        scope: null,
        linkedSkill: null,
      })), ...turnTools, ...scriptTurnTools, ...pluggedTurnTools],
    };
  });
}

/** What a plugin row is now, as a person reads it. */
export const PluginListStatus = { Mounted: "mounted", Failed: "failed", Disabled: "disabled", Loading: "loading" } as const;
export type PluginListStatus = (typeof PluginListStatus)[keyof typeof PluginListStatus];

export type PluginListed = {
  readonly id: string;
  readonly module: string;
  /** The registries it has entries in (`tools`, `skills`, `commands` ...). */
  readonly registries: readonly string[];
  /** The version one of its entries states, when one does. */
  readonly version: string | null;
  readonly status: PluginListStatus;
  /** `builtin`, or `system_modified` when the person's override differs from what the plugins file ships. */
  readonly origin: PluginOrigin;
  /** Whether the row is switched on now. */
  readonly enabled: boolean;
  /** False for a row that provides a seam: turning it off would stop the host. */
  readonly canDisable: boolean;
  /** The data the plugin declared through `ctx.data`; left out when it declared none. */
  readonly data?: PluginListedData;
  /** The trust tier, from the source (docs/PLUGIN_CAPABILITIES.md). */
  readonly trust: PluginTrust;
  /** What the plugin declares and where each stands (default closed: only a granted one is in force). */
  readonly capabilities: readonly IPluginCapabilityRow[];
};

export type PluginListedData = {
  readonly collections: readonly { readonly name: string; readonly tier: string; readonly scopes: readonly string[]; readonly api: string }[];
  readonly files: boolean;
  readonly vectors: boolean;
};

/** The four words of the wire for the kernel's eight statuses: a swap or a wait reads as loading, a lost plugin as failed. */
function listStatus(status: PluginStatus): PluginListStatus {
  switch (status) {
    case PluginStatus.Active:
      return PluginListStatus.Mounted;
    case PluginStatus.Failed:
    case PluginStatus.Lost:
      return PluginListStatus.Failed;
    case PluginStatus.Disabled:
      return PluginListStatus.Disabled;
    case PluginStatus.Pending:
    case PluginStatus.Loading:
    case PluginStatus.Unloading:
    case PluginStatus.Swapping:
      return PluginListStatus.Loading;
    default:
      return assertNever(status, "plugin status");
  }
}

/** `plugins.list`: the plugins rows and what they are. Never their options: those may hold secrets. */
/** The `data` field of a plugin row, from the data service when it is mounted and the plugin declared a collection. */
function dataOfPlugin(host: IHost, id: string): { readonly data?: PluginListedData } {
  const service = host.kernel.root.get("data") as { declaredData?(plugin: string): PluginListedData } | undefined;
  const declared = service?.declaredData?.(id);
  return declared === undefined || declared.collections.length === 0 ? {} : { data: declared };
}

export function listPlugins(host: IHost): { readonly items: readonly PluginListed[] } {
  const snapshot = host.kernel.snapshot();
  const overrides = host.pluginOverrides.current();
  const keys = Object.keys(snapshot.registries) as RegistryKey[];
  return {
    items: snapshot.plugins.map((plugin) => {
      const registries = keys.filter((key) => snapshot.registries[key].some((row) => row.owner === plugin.id));
      const versions = registries.flatMap((key) => (host.kernel.root.get(key) as { list(): { owner?: string; entry: { version?: string } }[] } | undefined)?.list().filter((row) => row.owner === plugin.id).flatMap((row) => (row.entry.version === undefined ? [] : [row.entry.version])) ?? []);
      const shipped = host.pluginOverrides.shippedEnabled(host.kernel, plugin.id);
      return {
        id: plugin.id,
        module: plugin.module,
        registries,
        version: versions[0] ?? null,
        status: listStatus(plugin.status),
        origin: originOfRow(shipped, overrides[plugin.id]?.enabled),
        enabled: plugin.enabled,
        canDisable: !providesSeam(plugin.provides),
        ...dataOfPlugin(host, plugin.id),
        trust: plugin.trust,
        capabilities: host.pluginGrants.rowsOf(plugin.id),
      };
    }),
  };
}
