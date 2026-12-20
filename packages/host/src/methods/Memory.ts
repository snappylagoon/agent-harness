/**
 * The host's memory methods (G7): search by the full `MemoryQuery`, a session's facts (list, get, edit, remove, import,
 * members, read). The tenant-admin group is in `MemoryAdmin.ts`.
 *
 * Each is a thin function over the host's unit of work. The host fills what a client must never name: the `tenant`, the
 * reader's `ownerId`, and the audience of a search. The admin group needs administrator access to the tenant; the services
 * check it (`requireTenantAdmin`, `canAdminTenant`) from the caller the host was given, never from a flag of the client.
 */

import type { AiCaller } from "@agent-harness/core";
import { SessionRefused } from "@agent-harness/sessions/services";
import { canViewSession } from "./SessionAccess";
import { MemoryQuerySchema } from "@agent-harness/sessions/services";
import type { MemoryEmbedding, MemoryScope, MemorySearchResult } from "@agent-harness/sessions/services";
import type { SessionEnv } from "@agent-harness/sessions/services";
import { readSessionMemory } from "@agent-harness/sessions/services";
import type { ReadSessionMemoryInput, ReadSessionMemoryOutput } from "@agent-harness/sessions/services";
import {
  editSessionMemory,
  getSessionMemory,
  importSessionMemories,
  listSessionMemory,
  removeSessionMemory,
  searchSessionMemory,
  sessionMemoryMembers,
} from "@agent-harness/sessions/services";
import type {
  EditSessionMemoryInput,
  EditSessionMemoryOutput,
  GetSessionMemoryInput,
  GetSessionMemoryOutput,
  ImportSessionMemoriesInput,
  ImportSessionMemoriesOutput,
  ListSessionMemoryInput,
  ListSessionMemoryOutput,
  RemoveSessionMemoryInput,
  RemoveSessionMemoryOutput,
  SessionMemoryMembersInput,
  SessionMemoryMembersOutput,
} from "@agent-harness/sessions/services";

/** What these functions need of the host: its tenant, its embedding and its unit of work. */
export type MemoryHost = {
  readonly tenant: string;
  embedding(): MemoryEmbedding | null;
  withReadEnv<T>(work: (env: SessionEnv) => PromiseLike<T>): Promise<T>;
  withEnv<T>(work: (env: SessionEnv) => PromiseLike<T>): Promise<T>;
};

/**
 * A memory search by the fields of a `MemoryQuery` (camelCase) and `minRelevance`. The audience is fixed to the caller; the
 * tenant and the embedding are the host's. `sessionId` is the session the caller works in: its own facts are found whatever
 * the scope, but only once the caller may view that session (else ignored).
 */
export type HostMemorySearch = {
  readonly caller: AiCaller;
  readonly sessionId?: string | null;
  readonly text?: string | null;
  readonly mode?: "hybrid" | "semantic" | "keyword" | "grep" | "glob" | null;
  readonly keywords?: readonly string[];
  readonly keywordsMode?: "any" | "all";
  readonly pattern?: string | null;
  readonly glob?: string | null;
  readonly scope?: Partial<{ [K in keyof MemoryScope]: readonly string[] | null }>;
  readonly kinds?: readonly string[] | null;
  readonly since?: Date | null;
  readonly includeSuperseded?: boolean;
  readonly tags?: readonly string[];
  readonly tagsMode?: "any" | "all";
  readonly limit?: number;
  /** A number, or `"auto"` (the defaults of the `memory` (op `search`) tool); left out: no floor. */
  readonly minRelevance?: number | "auto" | null;
};
export type MemorySearched = MemorySearchResult;

export type ReadMemoryInput = Omit<ReadSessionMemoryInput, "tenant" | "ownerId" | "scope">;

function defined<T extends object>(value: T): Partial<T> {
  return Object.fromEntries(Object.entries(value).filter(([, member]) => member !== undefined)) as Partial<T>;
}

/** A caller's session id is the search's own session only once the caller may view it in this tenant; else ignored. */
async function viewableSessionId(host: MemoryHost, env: SessionEnv, caller: AiCaller, sessionId: string | null): Promise<string | null> {
  if (sessionId === null) {
    return null;
  }
  const found = await env.uow.sessions.get(sessionId);
  return found !== null && (await canViewSession(host, env, caller, found)) ? found.id : null;
}

export async function searchMemory(host: MemoryHost, input: HostMemorySearch): Promise<MemorySearched> {
  const parsed = MemoryQuerySchema.safeParse(
    defined({
      scope: input.scope === undefined ? undefined : defined(input.scope),
      match: defined({
        text: input.text,
        mode: input.mode,
        keywords: input.keywords,
        keywordsMode: input.keywordsMode,
        pattern: input.pattern,
        glob: input.glob,
      }),
      kinds: input.kinds,
      since: input.since,
      includeSuperseded: input.includeSuperseded,
      tags: input.tags,
      tagsMode: input.tagsMode,
      limit: input.limit,
    }),
  );
  if (!parsed.success) {
    throw new SessionRefused("invalid_input", parsed.error.issues.map((issue) => `${issue.path.join(".")}: ${issue.message}`).join("; "));
  }
  const query = parsed.data;
  return await host.withReadEnv(async (env) =>
    searchSessionMemory(env, {
      tenant: host.tenant,
      caller: input.caller,
      audience: { ownerId: input.caller.id, privileged: false },
      query,
      ownSessionId: await viewableSessionId(host, env, input.caller, input.sessionId ?? null),
      embedding: host.embedding(),
      ...(input.minRelevance === undefined ? {} : { minRelevance: input.minRelevance }),
    }),
  );
}

export async function listMemory(host: MemoryHost, input: ListSessionMemoryInput): Promise<ListSessionMemoryOutput> {
  return await host.withEnv((env) => listSessionMemory(env, input));
}

export async function getMemory(host: MemoryHost, input: GetSessionMemoryInput): Promise<GetSessionMemoryOutput> {
  return await host.withEnv((env) => getSessionMemory(env, input));
}

export async function editMemory(host: MemoryHost, input: EditSessionMemoryInput): Promise<EditSessionMemoryOutput> {
  return await host.withEnv((env) => editSessionMemory(env, input));
}

export async function removeMemory(host: MemoryHost, input: RemoveSessionMemoryInput): Promise<RemoveSessionMemoryOutput> {
  return await host.withEnv((env) => removeSessionMemory(env, input));
}

/** The read of a fact under the search's rules: the host sets the reader to the caller and leaves the scope open. */
export async function readMemory(host: MemoryHost, input: ReadMemoryInput): Promise<ReadSessionMemoryOutput> {
  return await host.withEnv((env) =>
    readSessionMemory(env, { caller: input.caller, memoryId: input.memoryId, tenant: host.tenant, ownerId: input.caller.id }),
  );
}

export async function memoryMembers(host: MemoryHost, input: SessionMemoryMembersInput): Promise<SessionMemoryMembersOutput> {
  return await host.withEnv((env) => sessionMemoryMembers(env, input));
}

export async function importMemories(host: MemoryHost, input: ImportSessionMemoriesInput): Promise<ImportSessionMemoriesOutput> {
  return await host.withEnv((env) => importSessionMemories(env, input));
}
