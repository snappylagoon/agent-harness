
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

export type MemoryHost = {
  readonly tenant: string;
  embedding(): MemoryEmbedding | null;
  withReadEnv<T>(work: (env: SessionEnv) => PromiseLike<T>): Promise<T>;
  withEnv<T>(work: (env: SessionEnv) => PromiseLike<T>): Promise<T>;
};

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
  readonly minRelevance?: number | "auto" | null;
};
export type MemorySearched = MemorySearchResult;

export type ReadMemoryInput = Omit<ReadSessionMemoryInput, "tenant" | "ownerId" | "scope">;

function defined<T extends object>(value: T): Partial<T> {
  return Object.fromEntries(Object.entries(value).filter(([, member]) => member !== undefined)) as Partial<T>;
}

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
