import { AiErrorCode } from "@agent-harness/core";
import type { DocumentKind, VersionSource } from "@agent-harness/core";
import { Service } from "@agent-harness/kernel";
import type { Context, IVersionKind, IVersionRecordOptions, IVersionRecordResult, IVersionRegistration, IVersionsService } from "@agent-harness/kernel";
import { SessionRefused } from "@agent-harness/sessions/services";
import type { SessionEnv } from "@agent-harness/sessions/services";
import { diffVersions, getVersion, listVersions, purgeVersion, recordVersion, restoreVersion, versionKeys } from "@agent-harness/sessions/services";
import type { DiffVersionsOutput, RestoreVersionOutput, VersionDocument, VersionRef, VersionsEnv } from "@agent-harness/sessions/services";
import type { DocumentKeySummary, DocumentVersionSummary } from "@agent-harness/sessions";

import type { IHost } from "../Host";


export type VersionsBackend = { withEnv<T>(work: (env: SessionEnv) => PromiseLike<T>): Promise<T> };

export type VersionRecorded = { readonly version: number | null; readonly changed: boolean; readonly history?: "skipped_too_large" };

const slot = (kind: DocumentKind, key: string): string => `${kind}\u0000${key}`;

export class HostVersions extends Service implements IVersionsService {
  private readonly kinds = new Map<IVersionKind, IVersionRegistration>();
  private readonly latest = new Map<string, { readonly version: number; readonly deleted: boolean }>();
  private backend: VersionsBackend;
  private on: boolean;

  constructor(ctx: Context, backend: VersionsBackend, enabled: boolean) {
    super(ctx, "versions");
    this.backend = backend;
    this.on = enabled;
  }

  bind(backend: VersionsBackend, enabled: boolean): void {
    this.backend = backend;
    this.on = enabled;
    this.latest.clear();
  }

  get enabled(): boolean {
    return this.on;
  }

  register(kind: IVersionKind, registration: IVersionRegistration): void {
    this.kinds.set(kind, registration);
  }

  async run<T>(work: (env: VersionsEnv) => Promise<T>): Promise<T> {
    if (!this.on) {
      throw new SessionRefused(AiErrorCode.VersionsNotConfigured, "this host keeps no version history");
    }
    return await this.backend.withEnv(async (env) => {
      const store = (env.uow as Partial<SessionEnv["uow"]>).documentVersions;
      if (store === undefined) {
        throw new SessionRefused(AiErrorCode.VersionsNotConfigured, "this host's store keeps no version history");
      }
      return await work({ uow: env.uow, clock: env.clock, kinds: this.kinds });
    });
  }

  latestOf(kind: DocumentKind, key: string): number | null {
    const found = this.latest.get(slot(kind, key));
    return found === undefined || found.deleted ? null : found.version;
  }

  async prime(kind: DocumentKind): Promise<void> {
    if (!this.on) {
      return;
    }
    await this.run(async (env) => {
      let cursor: string | undefined;
      for (;;) {
        const keys = await versionKeys(env, { kind, limit: 200, ...(cursor === undefined ? {} : { cursor }) });
        for (const found of keys) {
          this.latest.set(slot(kind, found.key), { version: found.latestVersion, deleted: found.deleted });
        }
        if (keys.length < 200) {
          return;
        }
        cursor = keys.at(-1)!.key;
      }
    });
  }

  async recordFull(kind: DocumentKind, key: string, content: Readonly<Record<string, unknown>> | null, options: IVersionRecordOptions): Promise<VersionRecorded> {
    if (!this.on) {
      return { version: null, changed: false };
    }
    return await this.run(async (env) => {
      const written = await recordVersion(env, {
        kind,
        key,
        content,
        source: options.source as VersionSource,
        author: options.author ?? null,
        note: options.note ?? null,
        parentVersion: options.parentVersion ?? null,
        renamedFrom: options.renamedFrom ?? null,
        restoredFrom: options.restoredFrom ?? null,
      });
      const found = written.version === null && written.history === undefined ? (await versionKeys(env, { kind, prefix: key, limit: 20 })).find((one) => one.key === key) : undefined;
      const version = written.version?.version ?? found?.latestVersion ?? null;
      if (version !== null) {
        this.latest.set(slot(kind, key), { version, deleted: written.version === null ? found?.deleted === true : content === null });
      }
      return { version, changed: written.changed, ...(written.history === undefined ? {} : { history: written.history }) };
    });
  }

  async learn(env: VersionsEnv, kind: DocumentKind, key: string): Promise<void> {
    const found = (await versionKeys(env, { kind, prefix: key, limit: 20 })).find((one) => one.key === key);
    if (found !== undefined) {
      this.latest.set(slot(kind, key), { version: found.latestVersion, deleted: found.deleted });
    }
  }

  async restore(kind: IVersionKind, key: string, version: number, options: { readonly author: string | null; readonly note: string | null }): Promise<IVersionRecordResult> {
    const out = await this.run(async (env) => {
      const restored = await restoreVersion(env, { kind, key, version, author: options.author, note: options.note });
      await this.learn(env, kind, key);
      return restored;
    });
    return { version: out.version?.version ?? null, changed: out.changed, ...(out.history === undefined ? {} : { history: out.history }) };
  }

  async record(kind: IVersionKind, key: string, content: Readonly<Record<string, unknown>> | null, options: IVersionRecordOptions): Promise<IVersionRecordResult> {
    const out = await this.recordFull(kind, key, content, options);
    return { version: out.changed ? out.version : null, changed: out.changed, ...(out.history === undefined ? {} : { history: out.history }) };
  }
}

export const versionsOf = (host: IHost): HostVersions | null => {
  const found = host.kernel.root.get("versions");
  return found instanceof HostVersions ? found : null;
};

function providerOf(host: IHost): HostVersions {
  const found = versionsOf(host);
  if (found === null) {
    throw new SessionRefused(AiErrorCode.VersionsNotConfigured, "this host keeps no version history");
  }
  return found;
}


const PAGE_DEFAULT = 50;
const PAGE_MAX = 199;
const pageSize = (limit: number | undefined): number => Math.min(Math.max(limit ?? PAGE_DEFAULT, 1), PAGE_MAX);

function refOf(text: string): VersionRef {
  if (text === "latest") {
    return text;
  }
  const number = Number(text);
  if (!Number.isInteger(number) || number < 1) {
    throw new SessionRefused("invalid_input", `'${text}' is not a version: give a number or latest`);
  }
  return number;
}

const compareRefOf = (text: string): VersionRef | "builtin" => (text === "builtin" ? text : refOf(text));

const numberOf = (text: string): number => {
  const ref = refOf(text);
  if (ref === "latest") {
    throw new SessionRefused("invalid_input", "give a version number, not `latest`");
  }
  return ref;
};

export type VersionKeysPage = { readonly items: readonly DocumentKeySummary[]; readonly nextCursor: string | null };
export type VersionListPage = { readonly items: readonly DocumentVersionSummary[]; readonly nextCursor: string | null };

export async function versionKeysOf(host: IHost, input: { readonly kind: DocumentKind; readonly prefix?: string; readonly cursor?: string; readonly limit?: number }): Promise<VersionKeysPage> {
  const size = pageSize(input.limit);
  const rows = await providerOf(host).run((env) => versionKeys(env, { kind: input.kind, limit: size + 1, ...(input.prefix === undefined ? {} : { prefix: input.prefix }), ...(input.cursor === undefined ? {} : { cursor: input.cursor }) }));
  const items = rows.slice(0, size);
  return { items, nextCursor: rows.length > size ? (items.at(-1)?.key ?? null) : null };
}

export async function listVersionsOf(host: IHost, input: { readonly kind: DocumentKind; readonly key: string; readonly cursor?: string; readonly limit?: number }): Promise<VersionListPage> {
  const size = pageSize(input.limit);
  const rows = await providerOf(host).run((env) => listVersions(env, { kind: input.kind, key: input.key, limit: size + 1, ...(input.cursor === undefined ? {} : { cursor: numberOf(input.cursor) }) }));
  const items = rows.slice(0, size);
  return { items, nextCursor: rows.length > size && items.length > 0 ? String(items.at(-1)!.version) : null };
}

export async function getVersionOf(host: IHost, input: { readonly kind: DocumentKind; readonly key: string; readonly version: string }): Promise<VersionDocument> {
  const version = refOf(input.version);
  return await providerOf(host).run((env) => getVersion(env, { kind: input.kind, key: input.key, version }));
}

export async function diffVersionsOf(host: IHost, input: { readonly kind: DocumentKind; readonly key: string; readonly from?: string; readonly to?: string }): Promise<DiffVersionsOutput> {
  const from = input.from === undefined ? undefined : compareRefOf(input.from);
  const to = input.to === undefined ? undefined : compareRefOf(input.to);
  return await providerOf(host).run((env) => diffVersions(env, { kind: input.kind, key: input.key, ...(from === undefined ? {} : { from }), ...(to === undefined ? {} : { to }) }));
}

export type RestoreVersionHostInput = {
  readonly kind: DocumentKind;
  readonly key: string;
  readonly version: string;
  readonly expectedVersion?: number;
  readonly note?: string;
  readonly caller?: { readonly id: string };
};

export async function restoreVersionOf(host: IHost, input: RestoreVersionHostInput): Promise<RestoreVersionOutput> {
  const provider = providerOf(host);
  const version = refOf(input.version);
  const out = await provider.run(async (env) => {
    const target = version === "latest" ? (await getVersion(env, { kind: input.kind, key: input.key, version: "latest" })).version : version;
    const restored = await restoreVersion(env, {
      kind: input.kind,
      key: input.key,
      version: target,
      ...(input.expectedVersion === undefined ? {} : { expectedVersion: input.expectedVersion }),
      author: input.caller?.id ?? null,
      note: input.note ?? null,
    });
    await provider.learn(env, input.kind, input.key);
    return restored;
  });
  return out;
}

export async function purgeVersionOf(host: IHost, input: { readonly kind: DocumentKind; readonly key: string; readonly version: string }): Promise<{ readonly purged: boolean }> {
  const version = numberOf(input.version);
  return await providerOf(host).run((env) => purgeVersion(env, { kind: input.kind, key: input.key, version }));
}
