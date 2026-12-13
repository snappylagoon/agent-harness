/**
 * Session type CRUD: `createSessionType`, `getSessionType`, `listSessionTypes`, `updateSessionType`,
 * `deleteSessionType`.
 *
 * A type is configuration (chat, goal, scheduled, evaluation), not a person's data, so none of these is scoped to an
 * owner: **who may administer types is the controller's to decide** (the platform's permissions), and `caller` is who
 * asked, for the record. A type's settings versions are `SessionTypeSettings`'.
 */

import type { AiCaller } from "@agent-harness/core/Caller";
import { SessionConflict, SessionNotFound } from "../Errors";
import { newSessionType } from "../records";
import type { SessionType } from "../records";
import { requireInput, requireNonEmpty } from "./Support";
import type { SessionEnv } from "./Support";

const CODE_PATTERN = /^[a-z][a-z0-9_-]*$/;
const CODE_MAX = 32;

async function load(env: SessionEnv, code: string): Promise<SessionType> {
  const found = await env.uow.sessionTypes.get(code);
  if (found === null) {
    throw new SessionNotFound("session_type_not_found", `no session type '${code}'`);
  }
  return found;
}

export type CreateSessionTypeInput = {
  readonly caller: AiCaller;
  /** The key a session names: `chat`, `agent-run-eval`. Lower case, at most 32 characters. */
  readonly code: string;
  readonly name: string;
  readonly description?: string | null;
  /** The tenant it is made for; null: shared. */
  readonly ownerTenant?: string | null;
};

export type CreateSessionTypeOutput = { readonly sessionType: SessionType };

export async function createSessionType(env: SessionEnv, input: CreateSessionTypeInput): Promise<CreateSessionTypeOutput> {
  requireInput(CODE_PATTERN.test(input.code) && input.code.length <= CODE_MAX, `code must match ${CODE_PATTERN.source} and be at most ${CODE_MAX} characters`);
  requireInput(input.name.length > 0, "name must not be empty");
  requireNonEmpty("ownerTenant", input.ownerTenant);
  if ((await env.uow.sessionTypes.get(input.code)) !== null) {
    throw new SessionConflict("session_type_exists", `session type '${input.code}' already exists`);
  }
  const created = newSessionType({
    code: input.code,
    name: input.name,
    description: input.description ?? null,
    ownerTenant: input.ownerTenant ?? null,
  });
  await env.uow.sessionTypes.add(created);
  return { sessionType: created };
}

export type GetSessionTypeInput = { readonly caller: AiCaller; readonly code: string };

export type GetSessionTypeOutput = { readonly sessionType: SessionType };

export async function getSessionType(env: SessionEnv, input: GetSessionTypeInput): Promise<GetSessionTypeOutput> {
  return { sessionType: await load(env, input.code) };
}

export type ListSessionTypesInput = { readonly caller: AiCaller; readonly activeOnly?: boolean };

export type ListSessionTypesOutput = { readonly items: readonly SessionType[] };

export async function listSessionTypes(env: SessionEnv, input: ListSessionTypesInput): Promise<ListSessionTypesOutput> {
  return { items: await env.uow.sessionTypes.list({ activeOnly: input.activeOnly ?? false }) };
}

/**
 * Only what is set changes. `active: false` retires a type: it stays, its sessions keep working, and no new one can be
 * created of it. The `code` is the key and never changes.
 */
export type UpdateSessionTypeInput = {
  readonly caller: AiCaller;
  readonly code: string;
  readonly name?: string | null;
  /** `null` clears it; left out keeps it. */
  readonly description?: string | null;
  readonly active?: boolean | null;
};

export type UpdateSessionTypeOutput = { readonly sessionType: SessionType };

export async function updateSessionType(env: SessionEnv, input: UpdateSessionTypeInput): Promise<UpdateSessionTypeOutput> {
  requireInput(input.name === undefined || input.name === null || input.name.length > 0, "name must not be empty");
  const kind = await load(env, input.code);
  if (input.name !== undefined && input.name !== null) {
    kind.name = input.name;
  }
  if (input.description !== undefined) {
    kind.description = input.description;
  }
  if (input.active !== undefined && input.active !== null) {
    kind.active = input.active;
  }
  await env.uow.sessionTypes.save(kind);
  return { sessionType: kind };
}

export type DeleteSessionTypeInput = { readonly caller: AiCaller; readonly code: string };

export type DeleteSessionTypeOutput = { readonly deleted: boolean };

/** The type and its settings versions, while no session is of it. A type in use is retired (`active: false`), not deleted. */
export async function deleteSessionType(env: SessionEnv, input: DeleteSessionTypeInput): Promise<DeleteSessionTypeOutput> {
  await load(env, input.code);
  if ((await env.uow.sessions.countOfType(input.code)) > 0) {
    throw new SessionConflict("session_type_in_use", "sessions are of this type: retire it instead of deleting it");
  }
  await env.uow.sessionTypes.delete(input.code);
  return { deleted: true };
}
