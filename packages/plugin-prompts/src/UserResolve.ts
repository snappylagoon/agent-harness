import { assertNever, commandNameMatchesAny } from "@agent-harness/core";
import { UserPromptOrigin } from "@agent-harness/kernel";
import type { IUserPromptEntry } from "@agent-harness/kernel";

export const UserPromptStanding = {
  Active: "active",
  Shadowed: "shadowed",
  Colliding: "colliding",
} as const;
export type UserPromptStanding = (typeof UserPromptStanding)[keyof typeof UserPromptStanding];

export interface IUserPromptSource {
  readonly id: string;
  readonly entry: IUserPromptEntry;
  readonly plugin: string | null;
}

export interface IUserPromptRow extends IUserPromptSource {
  readonly name: string;
  readonly namespace: string | null;
  readonly origin: UserPromptOrigin;
  readonly standing: UserPromptStanding;
}

const nameOf = (source: IUserPromptSource): string => source.entry.name ?? source.id;
const originOf = (entry: IUserPromptEntry): UserPromptOrigin => entry.origin ?? UserPromptOrigin.Plugin;

const OVERRIDE = 0;

const ORIGIN_CLAIM: Readonly<Record<UserPromptOrigin, number>> = {
  [UserPromptOrigin.Shipped]: 1,
  [UserPromptOrigin.Plugin]: 2,
  [UserPromptOrigin.User]: 3,
  [UserPromptOrigin.Workspace]: 4,
};

function claim(source: IUserPromptSource): number {
  const origin = originOf(source.entry);
  return origin !== UserPromptOrigin.Workspace && source.entry.override === true ? OVERRIDE : ORIGIN_CLAIM[origin];
}

export function buildUserPromptCatalogue(sources: readonly IUserPromptSource[]): IUserPromptRow[] {
  const winners = new Map<string, IUserPromptSource>();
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
      winner === source ? UserPromptStanding.Active : claim(winner) === OVERRIDE && claim(source) !== OVERRIDE ? UserPromptStanding.Shadowed : UserPromptStanding.Colliding;
    const cut = name.lastIndexOf(":");
    return { ...source, name, namespace: cut < 0 ? null : name.slice(0, cut), origin: originOf(source.entry), standing };
  });
}

export interface IUserPromptPolicy {
  readonly enabled: readonly string[];
  readonly disabled: readonly string[];
  readonly workspace: boolean;
}

export const DEFAULT_USER_PROMPT_POLICY: IUserPromptPolicy = { enabled: ["*"], disabled: [], workspace: false };

export const UserPromptDisabledReason = {
  NotEnabled: "not_enabled",
  Disabled: "disabled",
  WorkspaceOff: "workspace_off",
  Colliding: "colliding",
  Shadowed: "shadowed",
  Malformed: "malformed",
} as const;
export type UserPromptDisabledReason = (typeof UserPromptDisabledReason)[keyof typeof UserPromptDisabledReason];

export function userPromptDisabledReason(row: IUserPromptRow, policy: IUserPromptPolicy): UserPromptDisabledReason | null {
  const standing = row.standing;
  switch (standing) {
    case UserPromptStanding.Colliding:
      return UserPromptDisabledReason.Colliding;
    case UserPromptStanding.Shadowed:
      return UserPromptDisabledReason.Shadowed;
    case UserPromptStanding.Active:
      break;
    default:
      return assertNever(standing, "user prompt standing");
  }
  if (row.entry.template.trim() === "") {
    return UserPromptDisabledReason.Malformed;
  }
  if (row.origin === UserPromptOrigin.Workspace && !policy.workspace) {
    return UserPromptDisabledReason.WorkspaceOff;
  }
  if (commandNameMatchesAny(policy.disabled, row.name)) {
    return UserPromptDisabledReason.Disabled;
  }
  return commandNameMatchesAny(policy.enabled, row.name) ? null : UserPromptDisabledReason.NotEnabled;
}
