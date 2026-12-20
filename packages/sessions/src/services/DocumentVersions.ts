
import { createHash } from "node:crypto";
import { AUTOMATION_DOCUMENT_KIND } from "@agent-harness/core";

import { AiErrorCode, diffDocuments, scrubText, VERSION_LIMITS, VERSION_RETENTION } from "@agent-harness/core";
import type { DocumentDiff, DocumentKind, VersionSource } from "@agent-harness/core";
import { SessionConflict, SessionNotFound, SessionRefused } from "../Errors";
import type { DocumentVersion, DocumentVersionSummary, DocumentKeySummary } from "../records";
import { newDocumentVersion } from "../records";
import type { ISessionUnitOfWork } from "../repositories/UnitOfWork";


export type VersionKindHandlers = {
  readonly applier: {
    readonly tombstones?: boolean;
    apply(
      key: string,
      content: Readonly<Record<string, unknown>> | null,
      ctx: {
        readonly author: string | null;
        readonly note: string | null;
        readonly restoredFrom: number;
        readonly latestVersion: number | null;
        readonly latestHash: string | null;
      },
    ): Promise<void>;
  };
  readonly scrub?: (content: Readonly<Record<string, unknown>>) => { readonly content: Record<string, unknown>; readonly redacted: boolean };
  readonly hashOf?: (content: Readonly<Record<string, unknown>> | null) => string;
};

export type VersionKinds = { get(kind: DocumentKind): VersionKindHandlers | undefined };

export type VersionsEnv = {
  readonly uow: Pick<ISessionUnitOfWork, "documentVersions"> | null;
  readonly clock: { now(): Date };
  readonly kinds?: VersionKinds | null;
  readonly retention?: { readonly keep: number; readonly maxAgeDays: number };
};

function storeOf(env: VersionsEnv): ISessionUnitOfWork["documentVersions"] {
  if (env.uow === null) {
    throw new SessionRefused(AiErrorCode.VersionsNotConfigured, "this host keeps no version history");
  }
  return env.uow.documentVersions;
}


type Json = Record<string, unknown>;

const BLOB_KEY = "$blob";
const sha256 = (text: string): string => createHash("sha256").update(text).digest("hex");
const bytesOf = (text: string): number => Buffer.byteLength(text, "utf8");

function canonical(value: unknown): string {
  if (Array.isArray(value)) {
    return `[${value.map(canonical).join(",")}]`;
  }
  if (value !== null && typeof value === "object") {
    const entries = Object.entries(value as Json)
      .filter(([, v]) => v !== undefined)
      .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
    return `{${entries.map(([k, v]) => `${JSON.stringify(k)}:${canonical(v)}`).join(",")}}`;
  }
  return JSON.stringify(value) ?? "null";
}

export const defaultContentHash = (content: Readonly<Json> | null): string => sha256(canonical(content));

function mapStrings(value: unknown, fn: (text: string) => unknown): unknown {
  if (typeof value === "string") {
    return fn(value);
  }
  if (Array.isArray(value)) {
    return value.map((item) => mapStrings(item, fn));
  }
  if (value !== null && typeof value === "object") {
    const out: Json = {};
    for (const [k, v] of Object.entries(value as Json)) {
      if (v !== undefined) {
        out[k] = mapStrings(v, fn);
      }
    }
    return out;
  }
  return value;
}

function defaultScrub(content: Readonly<Json>): { content: Json; redacted: boolean } {
  let redacted = false;
  const out = mapStrings(content, (text) => {
    const scrubbed = scrubText(text);
    redacted ||= scrubbed.redacted;
    return scrubbed.text;
  }) as Json;
  return { content: out, redacted };
}

function totalBytes(content: unknown): number {
  let total = 0;
  mapStrings(content, (text) => {
    total += bytesOf(text);
    return text;
  });
  return total;
}

function isBlobRef(value: unknown): value is { [BLOB_KEY]: string } {
  return value !== null && typeof value === "object" && !Array.isArray(value) && Object.keys(value).length === 1 && typeof (value as Json)[BLOB_KEY] === "string";
}

function blobHashes(value: unknown, into: Set<string> = new Set()): Set<string> {
  if (isBlobRef(value)) {
    into.add(value[BLOB_KEY]);
  } else if (Array.isArray(value)) {
    value.forEach((item) => blobHashes(item, into));
  } else if (value !== null && typeof value === "object") {
    Object.values(value as Json).forEach((item) => blobHashes(item, into));
  }
  return into;
}

function inflate(value: unknown, blobs: Readonly<Record<string, string>>): unknown {
  if (isBlobRef(value)) {
    return blobs[value[BLOB_KEY]] ?? "";
  }
  if (Array.isArray(value)) {
    return value.map((item) => inflate(item, blobs));
  }
  if (value !== null && typeof value === "object") {
    return Object.fromEntries(Object.entries(value as Json).map(([k, v]) => [k, inflate(v, blobs)]));
  }
  return value;
}

async function inflated(env: VersionsEnv, content: Json | null): Promise<Json | null> {
  if (content === null) {
    return null;
  }
  const hashes = [...blobHashes(content)];
  const blobs = hashes.length === 0 ? {} : await storeOf(env).getBlobs(hashes);
  return inflate(content, blobs) as Json;
}


export type RecordVersionInput = {
  readonly kind: DocumentKind;
  readonly key: string;
  readonly content: Readonly<Json> | null;
  readonly author?: string | null;
  readonly source: VersionSource;
  readonly note?: string | null;
  readonly parentVersion?: number | null;
  readonly renamedFrom?: string | null;
  readonly restoredFrom?: number | null;
};

export type RecordVersionOutput = {
  readonly version: DocumentVersionSummary | null;
  readonly changed: boolean;
  readonly history?: "skipped_too_large";
};

function summaryOf(v: DocumentVersion): DocumentVersionSummary {
  const { content: _content, ...summary } = v;
  return summary;
}

export async function recordVersion(env: VersionsEnv, input: RecordVersionInput): Promise<RecordVersionOutput> {
  requireConfigKind(input.kind);
  const repo = storeOf(env);
  const handlers = env.kinds?.get(input.kind);
  let content: Json | null = null;
  let redacted = false;
  const inlinedCap = input.kind === "skill" ? VERSION_LIMITS.skillBytes : VERSION_LIMITS.contentBytes;
  if (input.content !== null && totalBytes(input.content) > inlinedCap) {
    return { version: null, changed: false, history: "skipped_too_large" };
  }
  if (input.content !== null) {
    const scrubbed = (handlers?.scrub ?? defaultScrub)(input.content);
    content = scrubbed.content;
    redacted = scrubbed.redacted;
  }
  const contentHash = (handlers?.hashOf ?? defaultContentHash)(content);
  const blobs: Record<string, string> = {};
  const stored = content === null ? null : (mapStrings(content, (text) => {
    if (bytesOf(text) < VERSION_LIMITS.blobThresholdBytes) {
      return text;
    }
    const hash = sha256(text);
    blobs[hash] = text;
    return { [BLOB_KEY]: hash };
  }) as Json);
  if (stored !== null && bytesOf(JSON.stringify(stored)) > VERSION_LIMITS.contentBytes) {
    return { version: null, changed: false, history: "skipped_too_large" };
  }
  const row = newDocumentVersion({
    kind: input.kind,
    key: input.key,
    contentHash,
    source: input.source,
    content: stored,
    redacted,
    author: input.author ?? null,
    note: input.note === undefined || input.note === null ? null : input.note.slice(0, VERSION_LIMITS.noteChars),
    parentVersion: input.parentVersion ?? null,
    restoredFrom: input.restoredFrom ?? null,
    renamedFrom: input.renamedFrom ?? null,
  });
  const appended = await repo.append(row, blobs);
  if (appended === null) {
    return { version: null, changed: false };
  }
  try {
    await pruneVersions(env, { kind: input.kind, key: input.key });
  } catch {
  }
  return { version: summaryOf(appended), changed: true };
}


export type VersionRef = number | "latest";

export type ListVersionsInput = { readonly kind: DocumentKind; readonly key: string; readonly limit?: number; readonly cursor?: number };

export async function listVersions(env: VersionsEnv, input: ListVersionsInput): Promise<readonly DocumentVersionSummary[]> {
  requireConfigKind(input.kind);
  const limit = Math.min(Math.max(input.limit ?? 50, 1), 200);
  return storeOf(env).list(input.kind, input.key, { limit, ...(input.cursor === undefined ? {} : { cursor: input.cursor }) });
}

export type VersionDocument = DocumentVersionSummary & { readonly content: Json | null };

async function rowOf(env: VersionsEnv, kind: DocumentKind, key: string, ref: VersionRef): Promise<DocumentVersion> {
  const repo = storeOf(env);
  const found = ref === "latest" ? await repo.latest(kind, key) : await repo.get(kind, key, ref);
  if (found === null) {
    throw new SessionNotFound(AiErrorCode.VersionNotFound, `${kind} '${key}' has no version ${ref}`);
  }
  return found;
}

export async function getVersion(env: VersionsEnv, input: { readonly kind: DocumentKind; readonly key: string; readonly version: VersionRef }): Promise<VersionDocument> {
  requireConfigKind(input.kind);
  const row = await rowOf(env, input.kind, input.key, input.version);
  return { ...summaryOf(row), content: await inflated(env, row.content) };
}

export type DiffVersionsInput = {
  readonly kind: DocumentKind;
  readonly key: string;
  readonly from?: VersionRef | "builtin";
  readonly to?: VersionRef | "builtin";
};

export type DiffVersionsOutput = DocumentDiff & { readonly from: number | "builtin"; readonly to: number | "builtin" };

export async function diffVersions(env: VersionsEnv, input: DiffVersionsInput): Promise<DiffVersionsOutput> {
  requireConfigKind(input.kind);
  const side = async (ref: VersionRef | "builtin"): Promise<{ label: number | "builtin"; content: Json | null }> => {
    if (ref === "builtin") {
      if (input.kind !== "prompt") {
        throw new SessionNotFound(AiErrorCode.VersionNotFound, `only a prompt has a built-in version, not a ${input.kind}`);
      }
      return { label: "builtin", content: null };
    }
    const doc = await getVersion(env, { kind: input.kind, key: input.key, version: ref });
    return { label: doc.version, content: doc.content };
  };
  const to = await side(input.to ?? "latest");
  const fromRef = input.from ?? (to.label === "builtin" || to.label <= 1 ? (input.kind === "prompt" ? "builtin" : null) : to.label - 1);
  if (fromRef === null) {
    throw new SessionNotFound(AiErrorCode.VersionNotFound, `${input.kind} '${input.key}' has no version before ${String(to.label)}`);
  }
  const from = await side(fromRef);
  return { from: from.label, to: to.label, ...diffDocuments(from.content, to.content) };
}


export type RestoreVersionInput = {
  readonly kind: DocumentKind;
  readonly key: string;
  readonly version: number;
  readonly expectedVersion?: number;
  readonly author?: string | null;
  readonly note?: string | null;
};

export type RestoreVersionOutput = {
  readonly restoredFrom: number;
  readonly version: DocumentVersionSummary | null;
  readonly changed: boolean;
  readonly history?: "skipped_too_large";
};

export async function restoreVersion(env: VersionsEnv, input: RestoreVersionInput): Promise<RestoreVersionOutput> {
  requireConfigKind(input.kind);
  const repo = storeOf(env);
  const handlers = env.kinds?.get(input.kind);
  if (handlers === undefined) {
    throw new SessionRefused(AiErrorCode.VersionKindUnsupported, `${input.kind} history cannot be restored on this host`);
  }
  const target = await rowOf(env, input.kind, input.key, input.version);
  if (target.purged) {
    throw new SessionNotFound(AiErrorCode.VersionNotFound, `${input.kind} '${input.key}' version ${input.version} was purged`);
  }
  if (target.redacted) {
    throw new SessionRefused(AiErrorCode.VersionKindUnsupported, `version ${input.version} holds a redacted value: re-enter it instead of restoring`);
  }
  if (target.content === null && handlers.applier.tombstones !== true) {
    throw new SessionRefused(AiErrorCode.VersionKindUnsupported, `${input.kind} cannot restore a deleted version`);
  }
  const latest = await repo.latest(input.kind, input.key);
  if (input.expectedVersion !== undefined && input.expectedVersion !== (latest?.version ?? 0)) {
    throw new SessionConflict(AiErrorCode.VersionConflict, `${input.kind} '${input.key}' is at version ${latest?.version ?? 0}, not ${input.expectedVersion}`);
  }
  if (latest !== null && latest.version === target.version) {
    return { restoredFrom: target.version, version: summaryOf(latest), changed: false };
  }
  await handlers.applier.apply(input.key, await inflated(env, target.content), {
    author: input.author ?? null,
    note: input.note ?? null,
    restoredFrom: target.version,
    latestVersion: latest?.version ?? null,
    latestHash: latest?.contentHash ?? null,
  });
  const recorded = await recordVersion(env, {
    kind: input.kind,
    key: input.key,
    content: await inflated(env, target.content),
    author: input.author ?? null,
    source: "restore",
    note: input.note ?? null,
    parentVersion: latest?.version ?? null,
    restoredFrom: target.version,
  });
  return { restoredFrom: target.version, ...recorded };
}


export async function purgeVersion(env: VersionsEnv, input: { readonly kind: DocumentKind; readonly key: string; readonly version: number }): Promise<{ readonly purged: boolean }> {
  requireConfigKind(input.kind);
  const repo = storeOf(env);
  const row = await rowOf(env, input.kind, input.key, input.version);
  const latest = await repo.latest(input.kind, input.key);
  if (latest !== null && latest.version === row.version) {
    throw new SessionConflict(AiErrorCode.VersionConflict, "the latest version cannot be purged: save a new one first");
  }
  return { purged: await repo.purgeContent(input.kind, input.key, input.version) };
}

export async function pruneVersions(env: VersionsEnv, input: { readonly kind?: DocumentKind; readonly key?: string } = {}): Promise<{ readonly versions: number; readonly blobs: number }> {
  const retention = env.retention ?? VERSION_RETENTION;
  return storeOf(env).prune({
    keep: retention.keep,
    maxAgeMs: retention.maxAgeDays * 86_400_000,
    now: env.clock.now(),
    ...(input.kind !== undefined && input.key !== undefined ? { kind: input.kind, key: input.key } : {}),
  });
}

export type VersionKeysInput = { readonly kind: DocumentKind; readonly prefix?: string; readonly limit?: number; readonly cursor?: string };

export async function versionKeys(env: VersionsEnv, input: VersionKeysInput): Promise<readonly DocumentKeySummary[]> {
  requireConfigKind(input.kind);
  return storeOf(env).keys(input.kind, {
    limit: Math.min(Math.max(input.limit ?? 50, 1), 200),
    ...(input.prefix === undefined ? {} : { prefix: input.prefix }),
    ...(input.cursor === undefined ? {} : { cursor: input.cursor }),
  });
}

export const scrubbedContentHash = (content: Readonly<Json> | null): string => defaultContentHash(content === null ? null : defaultScrub(content).content);

function requireConfigKind(kind: DocumentKind): void {
  if (kind === AUTOMATION_DOCUMENT_KIND) throw new SessionRefused(AiErrorCode.VersionKindUnsupported, "automation source requires session catalogue access");
}
