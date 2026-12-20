import { assertNever, commandNameMatchesAny } from "@agent-harness/core";
import { CommandAccess, CommandKind, CommandOrigin, CommandRequires } from "@agent-harness/kernel";
import type { CommandValues, ICommandContext, ICommandEntry, ICommandOutcome } from "@agent-harness/kernel";

import { ParsedKind, parseArgumentObject, parseArguments } from "./Arguments";
import type { ArgumentProblem } from "./Arguments";
import { expandTemplate } from "./Template";


export const CommandStanding = {
  Active: "active",
  Shadowed: "shadowed",
  Colliding: "colliding",
} as const;
export type CommandStanding = (typeof CommandStanding)[keyof typeof CommandStanding];

export interface ICommandSource {
  readonly id: string;
  readonly entry: ICommandEntry;
  readonly plugin: string | null;
}

export interface ICommandRow extends ICommandSource {
  readonly name: string;
  readonly namespace: string | null;
  readonly origin: CommandOrigin;
  readonly standing: CommandStanding;
}

const nameOf = (source: ICommandSource): string => source.entry.name ?? source.id;

const originOf = (entry: ICommandEntry): CommandOrigin => entry.origin ?? CommandOrigin.Plugin;

export function buildCatalogue(sources: readonly ICommandSource[]): ICommandRow[] {
  const winners = new Map<string, ICommandSource>();
  for (const source of sources) {
    const name = nameOf(source);
    const held = winners.get(name);
    if (held === undefined || claim(source) < claim(held)) {
      winners.set(name, source);
    }
  }
  return sources.map((source) => {
    const name = nameOf(source);
    const winner = winners.get(name)!;
    const standing =
      winner === source ? CommandStanding.Active : claim(winner) === OVERRIDE && claim(source) !== OVERRIDE ? CommandStanding.Shadowed : CommandStanding.Colliding;
    const cut = name.lastIndexOf(":");
    return { ...source, name, namespace: cut < 0 ? null : name.slice(0, cut), origin: originOf(source.entry), standing };
  });
}

const OVERRIDE = 0;

const ORIGIN_CLAIM: Readonly<Record<CommandOrigin, number>> = {
  [CommandOrigin.Builtin]: 1,
  [CommandOrigin.Plugin]: 2,
  [CommandOrigin.User]: 3,
  [CommandOrigin.Workspace]: 4,
};

function claim(source: ICommandSource): number {
  const origin = originOf(source.entry);
  return origin !== CommandOrigin.Workspace && source.entry.override === true ? OVERRIDE : ORIGIN_CLAIM[origin];
}

export interface ICommandPolicy {
  readonly enabled: readonly string[];
  readonly disabled: readonly string[];
  readonly workspace: boolean;
}

export const DEFAULT_COMMAND_POLICY: ICommandPolicy = { enabled: ["*"], disabled: [], workspace: false };

export const DisabledReason = {
  NotEnabled: "not_enabled",
  Disabled: "disabled",
  WorkspaceOff: "workspace_off",
  Colliding: "colliding",
  Shadowed: "shadowed",
  Malformed: "malformed",
} as const;
export type DisabledReason = (typeof DisabledReason)[keyof typeof DisabledReason];

export function disabledReason(row: ICommandRow, policy: ICommandPolicy): DisabledReason | null {
  const standing = row.standing;
  switch (standing) {
    case CommandStanding.Colliding:
      return DisabledReason.Colliding;
    case CommandStanding.Shadowed:
      return DisabledReason.Shadowed;
    case CommandStanding.Active:
      break;
    default:
      return assertNever(standing, "command standing");
  }
  if (commandBody(row.entry) === null) {
    return DisabledReason.Malformed;
  }
  if (row.origin === CommandOrigin.Workspace && !policy.workspace) {
    return DisabledReason.WorkspaceOff;
  }
  if (commandNameMatchesAny(policy.disabled, row.name)) {
    return DisabledReason.Disabled;
  }
  return commandNameMatchesAny(policy.enabled, row.name) ? null : DisabledReason.NotEnabled;
}

export function requiresOf(entry: ICommandEntry): CommandRequires {
  if (entry.requires !== undefined) {
    return entry.requires;
  }
  const access = entry.access;
  switch (access) {
    case CommandAccess.Read:
      return CommandRequires.View;
    case CommandAccess.Write:
      return CommandRequires.Run;
    case CommandAccess.Admin:
      return CommandRequires.Admin;
    default:
      return assertNever(access, "command access");
  }
}

export type CommandBody =
  | { readonly kind: typeof CommandKind.Prompt; readonly template: string }
  | { readonly kind: typeof CommandKind.Action; readonly handler: NonNullable<ICommandEntry["handler"]> }
  | { readonly kind: typeof CommandKind.Client; readonly clientAction: string };

export function commandBody(entry: ICommandEntry): CommandBody | null {
  const kind = entry.kind;
  switch (kind) {
    case CommandKind.Prompt:
      return entry.template === undefined ? null : { kind, template: entry.template };
    case CommandKind.Action:
      return entry.handler === undefined ? null : { kind, handler: entry.handler };
    case CommandKind.Client:
      return entry.clientAction === undefined ? null : { kind, clientAction: entry.clientAction };
    default:
      return assertNever(kind, "command kind");
  }
}

export type CommandPlan =
  | { readonly kind: typeof CommandKind.Prompt; readonly text: string; readonly argumentKeys: readonly string[] }
  | { readonly kind: typeof CommandKind.Action; readonly values: CommandValues; readonly handler: (values: CommandValues, context: ICommandContext) => ICommandOutcome | Promise<ICommandOutcome> }
  | { readonly kind: typeof CommandKind.Client; readonly clientAction: string; readonly values: CommandValues };

export const ResolutionKind = {
  Resolved: "resolved",
  Unknown: "unknown",
  Disabled: "disabled",
  Forbidden: "forbidden",
  InvalidArguments: "invalid_arguments",
  NeedsConfirmation: "needs_confirmation",
} as const;
export type ResolutionKind = (typeof ResolutionKind)[keyof typeof ResolutionKind];

export type Resolution =
  | { readonly kind: typeof ResolutionKind.Resolved; readonly command: ICommandRow; readonly plan: CommandPlan }
  | { readonly kind: typeof ResolutionKind.Unknown; readonly name: string; readonly suggestions: readonly string[] }
  | { readonly kind: typeof ResolutionKind.Disabled; readonly command: ICommandRow; readonly why: DisabledReason }
  | { readonly kind: typeof ResolutionKind.Forbidden; readonly command: ICommandRow; readonly requires: CommandRequires }
  | { readonly kind: typeof ResolutionKind.InvalidArguments; readonly command: ICommandRow; readonly problems: readonly ArgumentProblem[] }
  | { readonly kind: typeof ResolutionKind.NeedsConfirmation; readonly command: ICommandRow };

export interface IResolveInput {
  readonly name: string;
  readonly arguments: string | Readonly<Record<string, unknown>>;
  readonly catalogue: readonly ICommandRow[];
  readonly policy: ICommandPolicy;
  readonly permits: (requires: CommandRequires) => boolean;
  readonly confirmed: boolean;
  readonly sessionId?: string;
}

const SUGGESTIONS = 5;

function distance(a: string, b: string): number {
  let row = Array.from({ length: b.length + 1 }, (_, i) => i);
  for (let i = 1; i <= a.length; i += 1) {
    const next = [i];
    for (let j = 1; j <= b.length; j += 1) {
      next.push(Math.min((next[j - 1] ?? 0) + 1, (row[j] ?? 0) + 1, (row[j - 1] ?? 0) + (a[i - 1] === b[j - 1] ? 0 : 1)));
    }
    row = next;
  }
  return row[b.length] ?? 0;
}

export function suggestNames(name: string, catalogue: readonly ICommandRow[]): string[] {
  const typed = name.toLowerCase();
  return catalogue
    .filter((row) => row.standing === CommandStanding.Active)
    .map((row) => {
      const short = row.name.slice(row.name.lastIndexOf(":") + 1);
      const near = Math.min(distance(typed, row.name), distance(typed, short));
      const like = row.name.startsWith(typed) || short.startsWith(typed) || (typed.length >= 3 && row.name.includes(typed));
      return { name: row.name, score: like ? 0 : near, close: like || near <= 2 };
    })
    .filter((one) => one.close)
    .sort((a, b) => a.score - b.score || a.name.localeCompare(b.name))
    .slice(0, SUGGESTIONS)
    .map((one) => one.name);
}

function lookup(name: string, catalogue: readonly ICommandRow[]): ICommandRow | undefined {
  const named = catalogue.filter((row) => row.name === name);
  return named.find((row) => row.standing === CommandStanding.Active) ?? named[0];
}

function planOf(row: ICommandRow, body: CommandBody, parsed: { readonly values: CommandValues; readonly raw: string; readonly words: readonly string[] }, sessionId: string | undefined): CommandPlan {
  switch (body.kind) {
    case CommandKind.Prompt:
      return {
        kind: CommandKind.Prompt,
        text: row.entry.expand !== undefined ? row.entry.expand({ raw: parsed.raw, ...(sessionId === undefined ? {} : { sessionId }) }) : expandTemplate(body.template, { raw: parsed.raw, words: parsed.words, values: parsed.values, declared: (row.entry.arguments ?? []).map((one) => one.name) }),
        argumentKeys: Object.keys(parsed.values),
      };
    case CommandKind.Action:
      return { kind: CommandKind.Action, values: parsed.values, handler: body.handler };
    case CommandKind.Client:
      return { kind: CommandKind.Client, clientAction: body.clientAction, values: parsed.values };
    default:
      return assertNever(body, "command body");
  }
}

export function resolveCommand(input: IResolveInput): Resolution {
  const row = lookup(input.name, input.catalogue);
  if (row === undefined) {
    return { kind: ResolutionKind.Unknown, name: input.name, suggestions: suggestNames(input.name, input.catalogue) };
  }
  const off = disabledReason(row, input.policy);
  if (off !== null) {
    return { kind: ResolutionKind.Disabled, command: row, why: off };
  }
  const requires = requiresOf(row.entry);
  if (!input.permits(requires)) {
    return { kind: ResolutionKind.Forbidden, command: row, requires };
  }
  const parsed = typeof input.arguments === "string" ? parseArguments(row.entry, input.arguments) : parseArgumentObject(row.entry, input.arguments);
  switch (parsed.kind) {
    case ParsedKind.Invalid:
      return { kind: ResolutionKind.InvalidArguments, command: row, problems: parsed.problems };
    case ParsedKind.Parsed:
      break;
    default:
      return assertNever(parsed, "parsed arguments");
  }
  if (row.entry.confirm === true && !input.confirmed) {
    return { kind: ResolutionKind.NeedsConfirmation, command: row };
  }
  const body = commandBody(row.entry);
  if (body === null) {
    return { kind: ResolutionKind.Disabled, command: row, why: DisabledReason.Malformed };
  }
  return { kind: ResolutionKind.Resolved, command: row, plan: planOf(row, body, parsed, input.sessionId) };
}
