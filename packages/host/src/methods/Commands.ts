
import { AiErrorCode, CommandErrorCode, InspectErrorCode, SCRIPT_TOOL_PREFIX, SKILL_TURN_TOOLS, SkillReferenceSource, DEFAULT_TOKEN_COUNT_METHOD, type TokenCountMethod, assertNever, countTexts } from "@agent-harness/core";
import type { AiCaller } from "@agent-harness/core";
import { SkillOrigin } from "@agent-harness/core/SkillOrigin";
import { CommandKind, CommandRequires, PluginCategory, PluginStatus, legacyPluginSource, loadPluginManifest, manifestFolderOf, pluginKind } from "@agent-harness/kernel";
import type { PluginKind } from "@agent-harness/kernel";
import type { CommandValues, ICommandArgument, ISkillEntry, IVersionApplier, PluginTrust, RegistryKey, TurnToolRow, TurnToolsQuery } from "@agent-harness/kernel";
import type { IPluginCapabilityRow } from "../PluginGrants";
import { nativeHalfOf } from "./NativeHalf";
import type { PluginNativeHalf } from "./NativeHalf";
import type * as CommandContract from "@agent-harness/plugin-commands";
import type { CommandStanding, ICommandPolicy, ICommandRow, ICommandSource, Resolution } from "@agent-harness/plugin-commands";
import { aiSkillInvoke, skillSummary } from "@agent-harness/agent";
import { aiSkillRender } from "@agent-harness/agent/skills";
import type { AiSkill } from "@agent-harness/agent";
import type { IReferenceServer, IRegistryTool, ISkillReferenceScope, ISkillReferences } from "@agent-harness/plugin-skills";
import type { ISkillFolderEntry, SkillsFiles } from "@agent-harness/plugin-skills/Directory";
import type { PluginOrigin } from "@agent-harness/protocol/wire";
import type { ICommandGate, Session } from "@agent-harness/sessions";
import { SessionConflict, SessionForbidden, SessionNotFound, SessionRefused, effectiveCommandSettings, SessionAction, loadSession, sessionAccess, sessionConfigOf, toolServerOf } from "@agent-harness/sessions/services";
import type { SessionEnv } from "@agent-harness/sessions/services";
import { defaultContentHash, scrubbedContentHash } from "@agent-harness/sessions/services";
import { createHash } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import { basename, dirname, isAbsolute, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import type { IHost } from "../Host";
import { mayOffer } from "../PluginTurnTools";
import type { HostCommands } from "../HostCommands";
import type { HostSkills } from "../HostSkills";
import { scanProjectContext } from "../ProjectContext";
import type { DiscoveredFolderSkill } from "../ProjectContext";
import { sessionWorkspace } from "../Workspace";
import { originOfRow, providesSeam } from "./PluginOverrides";
import { groupIdsByTool } from "./ToolGroupResolve";
import { resolveUserPromptForTurn } from "./UserPrompts";
import { versionsOf } from "./Versions";

export const COMMANDS_SOURCE = "commands";

export type CommandHolds = (requires: CommandRequires) => boolean;

const allowAll: CommandHolds = () => true;

type CommandState = {
  readonly catalogue: readonly ICommandRow[];
  readonly policy: ICommandPolicy;
  readonly permits: (requires: CommandRequires) => boolean;
};

async function stateFor(host: IHost, env: SessionEnv, session: Session | null, caller: AiCaller, holds: CommandHolds): Promise<CommandState> {
  const root = host.kernel.root;
  const settings = session === null ? host.commands.defaultPolicy : await effectiveCommandSettings(env, session);
  const registered: ICommandSource[] = root.commands.list().map(({ id, entry, owner }) => ({ id, entry, plugin: owner ?? null }));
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
    catalogue: host.commands.buildCatalogue(registered),
    policy: { enabled: settings.enabled, disabled: settings.disabled },
    permits: (requires) => holds(requires) && may(requires),
  };
}

export type ListCommandsInput = { readonly caller: AiCaller; readonly sessionId?: string | null; readonly holds?: CommandHolds };

export type CommandListed = {
  readonly id: string;
  readonly name: string;
  readonly namespace: string | null;
  readonly description: string;
  readonly kind: CommandKind;
  readonly arguments: readonly ICommandArgument[];
  readonly argumentHint: string;
  readonly plugin: string | null;
  readonly origin: string;
  readonly enabled: boolean;
  readonly disabledReason: string | null;
  readonly allowed: boolean;
  readonly requires: CommandRequires;
  readonly access: string;
  readonly confirm: boolean;
  readonly standing: CommandStanding;
  readonly clientAction: string | null;
};

export async function listCommands(host: IHost, input: ListCommandsInput): Promise<{ readonly items: readonly CommandListed[] }> {
  return await host.withEnv(async (env) => {
    const session = input.sessionId === undefined || input.sessionId === null ? null : await loadSession(env, input.sessionId, input.caller);
    const state = await stateFor(host, env, session, input.caller, input.holds ?? allowAll);
    return {
      items: state.catalogue.map((row) => {
        const off = host.commands.disabledReason(row, state.policy);
        const requires = host.commands.requiresOf(row.entry);
        return {
          id: row.id,
          name: row.name,
          namespace: row.namespace,
          description: row.entry.description,
          kind: row.entry.kind,
          arguments: row.entry.arguments ?? [],
          argumentHint: host.commands.argumentHint(row.entry),
          plugin: row.plugin,
          origin: row.origin,
          enabled: off === null,
          disabledReason: off,
          allowed: state.permits(requires),
          requires,
          access: row.entry.access,
          confirm: row.entry.confirm === true,
          standing: row.standing,
          clientAction: row.entry.clientAction ?? null,
        };
      }),
    };
  });
}


export type RunCommandInput = {
  readonly caller: AiCaller;
  readonly sessionId?: string | null;
  readonly command: string;
  readonly arguments?: string | Readonly<Record<string, unknown>>;
  readonly confirmed?: boolean;
  readonly holds?: CommandHolds;
};

export type CommandRunOutput =
  | { readonly kind: typeof CommandKind.Action; readonly command: string; readonly ok: boolean; readonly message: string; readonly effects: readonly string[] }
  | { readonly kind: typeof CommandKind.Client; readonly command: string; readonly clientAction: string; readonly arguments: CommandValues };

const slashless = (name: string): string => (name.startsWith("/") ? name.slice(1) : name);

type ResolutionOf<K extends CommandContract.ResolutionKind> = Extract<Resolution, { readonly kind: K }>;

function refusalOf(resolution: Exclude<Resolution, ResolutionOf<typeof CommandContract.ResolutionKind.Resolved>>, commands: HostCommands): SessionRefused | SessionForbidden | SessionNotFound {
  const kinds = commands.resolutionKind;
  switch (resolution.kind) {
    case kinds.Unknown:
      return new SessionNotFound(CommandErrorCode.NotFound, `no command /${resolution.name}${resolution.suggestions.length === 0 ? "" : `: did you mean ${resolution.suggestions.map((one) => `/${one}`).join(", ")}?`}`, {
        command: resolution.name,
        suggestions: resolution.suggestions,
      });
    case kinds.Disabled:
      return new SessionRefused(CommandErrorCode.Disabled, `/${resolution.command.name} is off in this session (${resolution.why})`, { command: resolution.command.name, reason: resolution.why });
    case kinds.Forbidden:
      return new SessionForbidden(CommandErrorCode.Forbidden, `you may not run /${resolution.command.name}: it needs the right to ${resolution.requires} this session`, { command: resolution.command.name, requires: resolution.requires });
    case kinds.InvalidArguments:
      return new SessionRefused(CommandErrorCode.InvalidArguments, `/${resolution.command.name}: ${resolution.problems.map(commands.describeProblem).join("; ")}`, {
        command: resolution.command.name,
        hint: commands.argumentHint(resolution.command.entry),
        problems: resolution.problems.map((problem) => ({ kind: problem.kind, message: commands.describeProblem(problem) })),
      });
    case kinds.NeedsConfirmation:
      return new SessionRefused(CommandErrorCode.NeedsConfirmation, `/${resolution.command.name} asks for confirmation: run it again with confirmed set`, { command: resolution.command.name });
    default:
      return assertNever(resolution, "command resolution");
  }
}

async function perform(host: IHost, input: RunCommandInput & { readonly sessionId: string }, resolution: ResolutionOf<typeof CommandContract.ResolutionKind.Resolved>): Promise<CommandRunOutput> {
  const { command, plan } = resolution;
  host.kernel.root.provenance.record({ kind: "command", registry: "commands" satisfies RegistryKey, id: command.id, ref: input.sessionId });
  switch (plan.kind) {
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

const sessionRequired = (name: string): SessionRefused => new SessionRefused(CommandErrorCode.Forbidden, `Open a chat before running /${name}.`, { command: name, requires_session: true });

export async function runCommand(host: IHost, input: RunCommandInput): Promise<CommandRunOutput> {
  const resolution = await host.withEnv(async (env) => {
    const session = input.sessionId == null ? null : await loadSession(env, input.sessionId, input.caller);
    const state = await stateFor(host, env, session, input.caller, input.holds ?? allowAll);
    return host.commands.resolve({ name: slashless(input.command), arguments: input.arguments ?? "", confirmed: input.confirmed === true, ...state });
  });
  if (input.sessionId == null && resolution.kind === host.commands.resolutionKind.NeedsConfirmation && resolution.command.entry.kind !== CommandKind.Client) throw sessionRequired(resolution.command.name);
  switch (resolution.kind) {
    case host.commands.resolutionKind.Resolved:
      if (input.sessionId == null) {
        if (resolution.plan.kind !== CommandKind.Client) {
          throw sessionRequired(resolution.command.name);
        }
        return { kind: CommandKind.Client, command: resolution.command.name, clientAction: resolution.plan.clientAction, arguments: resolution.plan.values };
      }
      return await perform(host, { ...input, sessionId: input.sessionId }, resolution);
    case host.commands.resolutionKind.Unknown:
    case host.commands.resolutionKind.Disabled:
    case host.commands.resolutionKind.Forbidden:
    case host.commands.resolutionKind.InvalidArguments:
    case host.commands.resolutionKind.NeedsConfirmation:
      throw refusalOf(resolution, host.commands);
    default:
      return assertNever(resolution, "command resolution");
  }
}


function folderSkillEntry(found: DiscoveredFolderSkill): ISkillFolderEntry {
  const { skill, origin } = found;
  const inputs = Object.fromEntries(skill.parameters.map((parameter) => [parameter.name, parameter.description]));
  return {
    description: skill.description,
    inputs,
    skill,
    directory: skill.directory,
    ...(origin === SkillOrigin.User ? {} : { origin: origin as ISkillFolderEntry["origin"] }),
    render: (given) => aiSkillRender(skill, given ?? {}),
    invoke: (invocation) => aiSkillInvoke(skill, invocation),
    userInvocable: skill.userInvocable,
    version: skill.name,
    ...(skill.allowedTools === null ? {} : { allowedTools: skill.allowedTools }),
  };
}

type SessionSkillRow = { readonly id: string; readonly entry: ISkillEntry; readonly owner?: string | undefined; readonly folderOrigin?: SkillOrigin };

function sessionSkillRows(host: IHost, sessionId?: string | null): readonly SessionSkillRow[] {
  const mounted: readonly SessionSkillRow[] = host.kernel.root.skills.list();
  if (sessionId === undefined || sessionId === null) {
    return mounted;
  }
  const roots = host.sessionScanRoots(sessionId);
  if (roots.length === 0) {
    return mounted;
  }
  const scanned = scanProjectContext({ roots }, host.skills).skills;
  if (scanned.length === 0) {
    return mounted;
  }
  const byName = new Map<string, SessionSkillRow>(mounted.map((row) => [row.id, row]));
  for (const item of scanned) {
    byName.set(item.name, { id: item.name, entry: folderSkillEntry(item), folderOrigin: item.origin });
  }
  return [...byName.values()];
}

function renderedSkill(host: IHost, name: string, mention?: { readonly arguments: string; readonly sessionId: string }): string | null {
  const entry =
    host.kernel.root.skills.get(name) ??
    (mention === undefined ? undefined : sessionSkillRows(host, mention.sessionId).find((row) => row.id === name)?.entry);
  if (entry === undefined || entry.userInvocable === false) {
    return null;
  }
  try {
    if (mention !== undefined) {
      host.kernel.root.provenance.record({ kind: "skill", registry: "skills" satisfies RegistryKey, id: name, ref: mention.sessionId });
    }
    return entry.invoke === undefined ? entry.render() : entry.invoke({ arguments: mention?.arguments ?? "", ...(mention === undefined ? {} : { sessionId: mention.sessionId }) });
  } catch {
    return null;
  }
}

export function commandGate(host: IHost): ICommandGate {
  return {
    promptBody: ({ env, session, name, arguments: raw }) => resolveUserPromptForTurn(host, env, session, name, raw),
    skillBody: (name, mention) => renderedSkill(host, name, mention),
  };
}


export { SkillOrigin };

export type SkillListed = {
  readonly name: string;
  readonly description: string;
  readonly loading: string;
  readonly plugin: string | null;
  readonly inputs: readonly { readonly name: string; readonly description: string }[];
  readonly origin: string;
  readonly editable: boolean;
  readonly referenceCount: number;
  readonly brokenCount: number;
  readonly tokens: { readonly listing: number; readonly body: number; readonly files: number };
  readonly tokensMethod: TokenCountMethod;
  readonly scope: "user" | "project" | null;
  readonly linkedTools: readonly string[];
};

const skillOf = (entry: object): Partial<ISkillFolderEntry>["skill"] => (entry as Partial<ISkillFolderEntry>).skill;

function skillTokens(name: string, entry: ISkillEntry): { readonly tokens: SkillListed["tokens"]; readonly tokensMethod: TokenCountMethod } {
  const skill = skillOf(entry);
  const listing = `- ${name}: ${skillSummary({ description: entry.description ?? "", whenToUse: skill?.whenToUse ?? null })}`;
  const files = Object.entries(skill?.files ?? {}).map(([path, text]) => `${path}\n${text}`).join("\n");
  const [listingTokens = 0, bodyTokens = 0, filesTokens = 0] = countTexts([listing, entry.render(), files]);
  return { tokens: { listing: listingTokens, body: bodyTokens, files: filesTokens }, tokensMethod: DEFAULT_TOKEN_COUNT_METHOD };
}

const INTERNAL_SKILLS_MODULE = "@agent-harness/plugin-skills/Internal";

const skillFilesOf = (host: IHost): SkillsFiles | undefined => host.kernel.root.get("skillsFiles" as never) as SkillsFiles | undefined;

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


type ReferenceCache = { revision: number; readonly entries: Map<string, ISkillReferences> };

const referenceCaches = new WeakMap<IHost, ReferenceCache>();
const MAX_CACHED_REFERENCES = 2000;

export const referenceResolutions = { count: 0 };

type ReferenceScope = { readonly scope: ISkillReferenceScope; readonly fingerprint: string };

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

function referencesOf(host: IHost, rows: readonly { readonly id: string; readonly entry: { readonly render: () => string; readonly allowedTools?: readonly string[] } }[], scoped: ReferenceScope): Map<string, ISkillReferences> {
  const tools = host.kernel.root.tools;
  let cache = referenceCaches.get(host);
  if (cache === undefined || cache.revision !== tools.revision || cache.entries.size > MAX_CACHED_REFERENCES) {
    cache = { revision: tools.revision, entries: new Map() };
    referenceCaches.set(host, cache);
  }
  const servers: IReferenceServer[] = host.kernel.root.get("mcp") === undefined ? [] : host.listMcpServers().items.map((server) => ({ id: server.id, enabled: server.enabled }));
  const registry: IRegistryTool[] = tools.list().map(({ id, owner }) => ({ name: id, server: toolServerOf(id), plugin: owner ?? null, enabled: true }));
  const context = createHash("sha1").update(JSON.stringify([servers, scoped.fingerprint])).digest("hex");
  const result = new Map<string, ISkillReferences>();
  for (const { id, entry } of rows) {
    const body = entry.render();
    const allowedTools = [...new Set([...(entry.allowedTools ?? []), ...(SKILL_TURN_TOOLS[id] ?? [])])];
    const ownTools = skillOf(entry)?.tools ?? [];
    const key = createHash("sha1").update(JSON.stringify([id, body, allowedTools, ownTools.map((tool) => tool.name), context])).digest("hex");
    let references = cache.entries.get(key);
    if (references === undefined) {
      referenceResolutions.count += 1;
      references = host.skills.resolveReferences({ allowedTools, body, tools: ownTools }, registry, servers, scoped.scope);
      cache.entries.set(key, references);
    }
    result.set(id, references);
  }
  return result;
}

type SkillLinks = { readonly scope: "user" | "project" | null; readonly linkedTools: readonly string[] };
const NO_LINKS: SkillLinks = { scope: null, linkedTools: [] };

function linksOf(plugged: readonly PluggedToolRow[]): Map<string, SkillLinks> {
  const links = new Map<string, SkillLinks>();
  const add = (skill: string, scope: "user" | "project" | null, name: string): void => {
    const known = links.get(skill);
    links.set(skill, { scope: known?.scope ?? scope, linkedTools: [...(known?.linkedTools ?? []), name] });
  };
  for (const { row } of plugged) {
    if (row.skill !== undefined && row.skill !== null) {
      add(row.skill, row.scope ?? null, row.name.startsWith(SCRIPT_TOOL_PREFIX) ? row.name.slice(SCRIPT_TOOL_PREFIX.length) : row.name);
    }
  }
  return links;
}

export type PluggedToolRow = { readonly plugin: string; readonly row: TurnToolRow };

async function turnToolsQueryOf(host: IHost, sessionId: string | null | undefined, caller: AiCaller | undefined): Promise<TurnToolsQuery> {
  if (sessionId !== undefined && sessionId !== null) {
    return { sessionId };
  }
  if (caller === undefined) {
    return { projectRoot: null };
  }
  try {
    return { projectRoots: (await host.listProjects({ caller })).map((project) => project.rootPath) };
  } catch {
    return { projectRoot: null };
  }
}

export async function pluginTurnToolRows(host: IHost, sessionId?: string | null, caller?: AiCaller): Promise<readonly PluggedToolRow[]> {
  const query = await turnToolsQueryOf(host, sessionId, caller);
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

export async function listSkills(host: IHost, input: { readonly caller: AiCaller; readonly sessionId?: string | null }): Promise<{ readonly items: readonly SkillListed[] }> {
  const scoped = await referenceScopeOf(host, input);
  const rows = sessionSkillRows(host, input.sessionId);
  const references = referencesOf(host, rows, scoped);
  const links = linksOf(await pluginTurnToolRows(host, input.sessionId, input.caller));
  return {
    items: rows.map(({ id, entry, owner, folderOrigin }) => {
      const origin = folderOrigin ?? originOf(host, id, entry, owner);
      const found = references.get(id) as ISkillReferences;
      return {
        name: id,
        description: entry.description ?? "",
        loading: loadingOf(entry),
        plugin: owner ?? null,
        inputs: Object.entries(entry.inputs ?? {}).map(([name, description]) => ({ name, description })),
        origin,
        editable: folderOrigin === undefined && origin === SkillOrigin.User,
        referenceCount: found.tools.length + found.mcp_servers.length,
        brokenCount: host.skills.countBroken(found),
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
  readonly skillMd: string | null;
  readonly files: Readonly<Record<string, string>>;
  readonly references: ISkillReferences;
};

function sourceOf(entry: object, editable: boolean, skills: HostSkills): { readonly skillMd: string | null; readonly files: Record<string, string> } {
  const folder = (entry as Partial<ISkillFolderEntry>).directory;
  const path = folder === undefined ? null : join(folder, "SKILL.md");
  if (!editable || folder === undefined || path === null || !existsSync(path)) {
    return { skillMd: null, files: {} };
  }
  return { skillMd: readFileSync(path, "utf8"), files: skills.readFiles(folder).files };
}

export async function getSkill(host: IHost, name: string, input: { readonly caller: AiCaller; readonly sessionId?: string | null }): Promise<SkillDetailed> {
  const scoped = await referenceScopeOf(host, input);
  const detailed = skillDetailed(host, name, scoped, input.sessionId);
  return { ...detailed, ...(linksOf(await pluginTurnToolRows(host, input.sessionId, input.caller)).get(name) ?? NO_LINKS) };
}

function skillDetailed(host: IHost, name: string, scoped: ReferenceScope, sessionId?: string | null): SkillDetailed {
  const row = sessionSkillRows(host, sessionId).find((one) => one.id === name);
  if (row === undefined) {
    throw new SessionNotFound(InspectErrorCode.SkillNotFound, `no skill named '${name}' is mounted`);
  }
  const { entry, owner, folderOrigin } = row;
  const origin = folderOrigin ?? originOf(host, name, entry, owner);
  const references = referencesOf(host, [row], scoped).get(name) as ISkillReferences;
  return {
    name,
    description: entry.description ?? "",
    loading: loadingOf(entry),
    plugin: owner ?? null,
    inputs: Object.entries(entry.inputs ?? {}).map(([inputName, description]) => ({ name: inputName, description })),
    origin,
    editable: folderOrigin === undefined && origin === SkillOrigin.User,
    referenceCount: references.tools.length + references.mcp_servers.length,
    brokenCount: host.skills.countBroken(references),
    ...skillTokens(name, entry),
    ...NO_LINKS,
    body: entry.render(),
    userInvocable: entry.userInvocable !== false,
    allowedTools: [...(entry.allowedTools ?? [])],
    ...sourceOf(entry, folderOrigin === undefined && origin === SkillOrigin.User, host.skills),
    references,
  };
}


export const skillContentHash = (skillMd: string, files: Readonly<Record<string, string>>): string => scrubbedContentHash({ skillMd, files });

export function skillHashOf(content: Readonly<Record<string, unknown>> | null): string {
  return content === null ? scrubbedContentHash(null) : defaultContentHash({ skillMd: content["skillMd"], files: content["files"] });
}

type SkillCaller = { readonly id: string };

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

function liveHashOf(folder: string, skills: HostSkills): string {
  const path = join(folder, "SKILL.md");
  return existsSync(path) ? skillContentHash(readFileSync(path, "utf8"), skills.readFiles(folder).files) : skillHashOf(null);
}

const reasonOf = (error: unknown): string => (error instanceof Error ? error.message : String(error));

export async function putSkill(
  host: IHost,
  input: {
    readonly name: string;
    readonly skillMd: string;
    readonly files?: Readonly<Record<string, string>>;
    readonly expectedRevision?: string;
    readonly note?: string;
    readonly previousName?: string;
    readonly caller?: SkillCaller;
  },
): Promise<{ readonly skill: SkillDetailed; readonly contentHash: string; readonly version: number | null; readonly history?: "skipped_too_large" }> {
  if (!host.skills.nameRule.test(input.name)) {
    throw new SessionRefused("invalid_input", `"${input.name}" is not a skill name: lowercase words joined by single hyphens`);
  }
  if (input.previousName !== undefined && !host.skills.nameRule.test(input.previousName)) {
    throw new SessionRefused("invalid_input", `"${input.previousName}" is not a skill name: lowercase words joined by single hyphens`);
  }
  if (input.previousName !== undefined && input.previousName !== input.name) {
    return await renameSkill(host, input, input.previousName);
  }
  const target = writeTargetOf(host, input.name);
  if (input.expectedRevision !== undefined && liveHashOf(target.folder, host.skills) !== input.expectedRevision) {
    throw new SessionConflict(AiErrorCode.VersionConflict, `'${input.name}' changed since it was read (revision ${input.expectedRevision}): read it again`);
  }
  let written: ReturnType<HostSkills["writeFolder"]>;
  try {
    written = host.skills.writeFolder(target.root, input.name, input.skillMd, input.files ?? {});
  } catch (error) {
    throw new SessionRefused("invalid_input", reasonOf(error));
  }
  skillFilesOf(host)?.refresh();
  const snapshot = host.skills.snapshot(target.folder, written.skill);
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

async function renameSkill(
  host: IHost,
  input: {
    readonly name: string;
    readonly skillMd: string;
    readonly files?: Readonly<Record<string, string>>;
    readonly expectedRevision?: string;
    readonly note?: string;
    readonly caller?: SkillCaller;
  },
  previousName: string,
): Promise<{ readonly skill: SkillDetailed; readonly contentHash: string; readonly version: number | null; readonly history?: "skipped_too_large" }> {
  const source = writeTargetOf(host, previousName);
  if (!existsSync(join(source.folder, "SKILL.md"))) {
    throw new SessionNotFound(InspectErrorCode.SkillNotFound, `no skill named '${previousName}' is mounted`);
  }
  if (host.kernel.root.skills.list().some((one) => one.id === input.name) || existsSync(join(source.root, input.name))) {
    throw new SessionRefused("invalid_input", `a skill named '${input.name}' already exists: choose another name`);
  }
  if (input.expectedRevision !== undefined && liveHashOf(source.folder, host.skills) !== input.expectedRevision) {
    throw new SessionConflict(AiErrorCode.VersionConflict, `'${previousName}' changed since it was read (revision ${input.expectedRevision}): read it again`);
  }
  let oldSnapshot: Record<string, unknown>;
  try {
    oldSnapshot = host.skills.snapshot(source.folder, host.skills.readFolder(source.folder).skill);
  } catch (error) {
    throw new SessionRefused("invalid_input", `'${previousName}' cannot be read: ${reasonOf(error)}`);
  }
  let written: ReturnType<HostSkills["renameFolder"]>;
  try {
    written = host.skills.renameFolder(source.root, previousName, input.name, input.skillMd, input.files ?? {});
  } catch (error) {
    throw new SessionRefused("invalid_input", reasonOf(error));
  }
  skillFilesOf(host)?.refresh();
  const targetFolder = join(source.root, input.name);
  const snapshot = host.skills.snapshot(targetFolder, written.skill);
  const recorder = versionsOf(host);
  const author = input.caller?.id ?? null;
  let version: number | null = null;
  let history: "skipped_too_large" | undefined;
  if (recorder?.enabled === true) {
    try {
      await recorder.recordFull("skill", previousName, oldSnapshot, { author: null, source: "system" });
      await recorder.recordFull("skill", previousName, null, { author, source: "api" });
    } catch (error) {
      console.warn(`skill history could not record the rename of '${previousName}': ${reasonOf(error)}`);
    }
    try {
      const recorded = await recorder.recordFull("skill", input.name, snapshot, {
        author,
        source: "api",
        ...(input.note === undefined ? {} : { note: input.note }),
        parentVersion: null,
        renamedFrom: previousName,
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

export function skillsApplier(host: IHost): IVersionApplier {
  return {
    async apply(key, content, context): Promise<void> {
      if (!host.skills.nameRule.test(key)) {
        throw new SessionRefused(AiErrorCode.VersionKindUnsupported, `'${key}' is not the key of a skill`);
      }
      if (content === null) {
        throw new SessionRefused(AiErrorCode.VersionKindUnsupported, "a skill has no tombstone to restore");
      }
      const target = writeTargetOf(host, key);
      if (context.latestHash !== null && liveHashOf(target.folder, host.skills) !== context.latestHash) {
        throw new SessionConflict(AiErrorCode.VersionConflict, `'${key}' changed on disk since its latest version: save or reload it first`);
      }
      try {
        host.skills.writeFolder(target.root, key, String(content["skillMd"] ?? ""), (content["files"] ?? {}) as Record<string, string>);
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
  readonly usedBySkills: readonly string[];
  readonly groups: readonly string[];
};

function definitionTokens(name: string, entry: { readonly description?: string; readonly inputSchema?: unknown }): number {
  return countTexts([JSON.stringify({ name, description: entry.description ?? "", inputSchema: entry.inputSchema ?? {} })])[0] ?? 0;
}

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
    tokensMethod: DEFAULT_TOKEN_COUNT_METHOD,
    usedBySkills: usedBySkills(host, name),
    groups,
    scope: null,
    linkedSkill: null,
  };
}

function usedBySkills(host: IHost, tool: string): string[] {
  const rows = host.kernel.root.skills.list();
  const references = referencesOf(host, rows, { scope: {}, fingerprint: "" });
  return rows.filter(({ id }) => (references.get(id) as ISkillReferences).tools.some((one) => one.name === tool && one.source !== SkillReferenceSource.Own)).map(({ id }) => id);
}

export type ToolListed = {
  readonly name: string;
  readonly description: string;
  readonly access: "read" | "write";
  readonly enabled: boolean;
  readonly workspace: string | null;
  readonly plugin: string | null;
  readonly server: string | null;
  readonly tokens: number;
  readonly tokensMethod: TokenCountMethod;
  readonly groups: readonly string[];
  readonly scope: "user" | "project" | null;
  readonly linkedSkill: string | null;
};

async function toolGroupIds(host: IHost, plugged: readonly PluggedToolRow[] = []): Promise<Map<string, string[]>> {
  const custom = await host.withEnv((env) => env.uow.toolGroups.list());
  const tools = host.kernel.root.tools.list().map(({ id, entry, owner }) => ({ name: id, access: entry.access ?? "write", plugin: owner ?? null, server: toolServerOf(id) }));
  const known = new Set(tools.map(({ name }) => name));
  const pluginRows = plugged.filter(({ row }) => !known.has(row.name)).map(({ plugin, row }) => ({ name: row.name, access: row.access, plugin, server: null }));
  return groupIdsByTool([...tools, ...pluginRows], custom);
}

export async function listTools(host: IHost, input: { readonly caller: AiCaller; readonly sessionId?: string | null }): Promise<{ readonly items: readonly ToolListed[] }> {
  const plugged = await pluginTurnToolRows(host, input.sessionId, input.caller);
  const groups = await toolGroupIds(host, plugged);
  return await host.withEnv(async (env) => {
    const session = input.sessionId === undefined || input.sessionId === null ? null : await loadSession(env, input.sessionId, input.caller);
    const enabled = session === null ? null : ((await sessionConfigOf(env, session)).agent?.tools?.enabled ?? null);
    const owner = session !== null && session.ownerId === input.caller.id;
    const conversationId = session === null ? null : session.id.replaceAll("-", "");
    const registered = host.kernel.root.tools.list();
    const names = new Set(registered.map(({ id }) => id));
    const taken = new Set(names);
    const pluggedTurnTools: ToolListed[] = [];
    for (const { plugin, row } of plugged) {
      if (taken.has(row.name)) {
        continue;
      }
      taken.add(row.name);
      pluggedTurnTools.push({
        name: row.name, description: row.description, access: row.access, enabled: (row.state === undefined || row.state === "active") && (enabled === null || enabled.includes(row.name)), workspace: null, plugin, server: null,
        tokens: definitionTokens(row.name, { description: row.description }), tokensMethod: DEFAULT_TOKEN_COUNT_METHOD, groups: groups.get(row.name) ?? [], scope: row.scope ?? null, linkedSkill: row.skill ?? null,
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
        tokensMethod: DEFAULT_TOKEN_COUNT_METHOD,
        groups: groups.get(id) ?? [],
        scope: null,
        linkedSkill: null,
      })), ...pluggedTurnTools],
    };
  });
}

export const PluginListStatus = { Mounted: "mounted", Failed: "failed", Disabled: "disabled", Loading: "loading" } as const;
export type PluginListStatus = (typeof PluginListStatus)[keyof typeof PluginListStatus];

/** Where a plugin comes from: independent metadata, each part null when unknown. */
export type PluginProvenance = {
  readonly author: string | null;
  readonly repo: string | null;
  readonly version: string | null;
};

export type PluginListed = PluginProvenance & {
  readonly id: string;
  readonly module: string;
  readonly title: string;
  readonly description: string;
  readonly category: PluginCategory;
  readonly experimental: boolean;
  readonly kind: PluginKind;
  readonly registries: readonly string[];
  readonly status: PluginListStatus;
  readonly origin: PluginOrigin;
  readonly enabled: boolean;
  readonly canDisable: boolean;
  readonly data?: PluginListedData;
  readonly trust: PluginTrust;
  readonly capabilities: readonly IPluginCapabilityRow[];
  readonly native?: PluginNativeHalf;
};

export type PluginListedData = {
  readonly collections: readonly { readonly name: string; readonly tier: string; readonly scopes: readonly string[]; readonly api: string }[];
  readonly files: boolean;
  readonly vectors: boolean;
};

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
    case PluginStatus.Draining:
    case PluginStatus.Unloading:
    case PluginStatus.Swapping:
      return PluginListStatus.Loading;
    default:
      return assertNever(status, "plugin status");
  }
}

function dataOfPlugin(host: IHost, id: string): { readonly data?: PluginListedData } {
  const service = host.kernel.root.get("data") as { declaredData?(plugin: string): PluginListedData } | undefined;
  const declared = service?.declaredData?.(id);
  return declared === undefined || declared.collections.length === 0 ? {} : { data: declared };
}

type ManifestFacts = Pick<PluginListed, "title" | "description" | "category" | "author" | "repo" | "experimental">;

const manifestCache = new Map<string, ManifestFacts>();

function manifestFactsOf(id: string, module: string): ManifestFacts {
  const cached = manifestCache.get(module);
  if (cached !== undefined) {
    return cached;
  }
  const fallback: ManifestFacts = { title: id, description: "", category: PluginCategory.Other, author: null, repo: null, experimental: false };
  let facts = fallback;
  try {
    if (!module.startsWith("cordis:")) {
      const resolved = module.startsWith("file:") ? fileURLToPath(module) : isAbsolute(module) || module.startsWith(".") ? resolve(module) : Bun.resolveSync(module, process.cwd());
      const path = legacyPluginSource(resolved, process.cwd()) ?? resolved;
      const folder = manifestFolderOf(path);
      const loaded = folder === undefined ? undefined : loadPluginManifest(folder);
      if (loaded?.ok === true) {
        const { manifest } = loaded;
        facts = { title: manifest.title, description: manifest.description, category: manifest.category, author: manifest.author ?? null, repo: manifest.repo ?? null, experimental: manifest.experimental };
      }
    }
  } catch {
    facts = fallback;
  }
  manifestCache.set(module, facts);
  return facts;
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
      const capabilities = host.pluginGrants.rowsOf(plugin.id);
      const native = nativeHalfOf(capabilities, { browserBound: host.browserAutomationRelay.authority().controller !== null, computerBound: host.computerAutomationRelay.authority().controller !== null, windows: process.platform === "win32" });
      return {
        id: plugin.id,
        module: plugin.module,
        ...manifestFactsOf(plugin.id, plugin.module),
        kind: pluginKind(plugin.trust),
        registries,
        version: versions[0] ?? null,
        status: listStatus(plugin.status),
        origin: originOfRow(shipped, overrides[plugin.id]?.enabled),
        enabled: plugin.enabled,
        canDisable: !providesSeam(plugin.provides),
        ...dataOfPlugin(host, plugin.id),
        trust: plugin.trust,
        capabilities,
        ...(native === undefined ? {} : { native }),
      };
    }),
  };
}
