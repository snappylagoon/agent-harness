import { z } from "zod";

import { Service, definePlugin } from "@agent-harness/kernel";
import type { Context, IFilesService } from "@agent-harness/kernel";
import { envOnlyStore, liveRedactor, liveSecrets, secretRef } from "@agent-harness/plugin-secrets";

import { isSecretRef, parseSecretRef } from "@agent-harness/sessions/secrets/SecretStore";
import type { ISecretRedactor, ISecretStore } from "@agent-harness/sessions/secrets/SecretStore";

import { liveTenant } from "./Tenant";
import { LocalFileStore, MemoryFileStore, S3FileStore, type IFileStore } from "@agent-harness/sessions/FileStores";

/**
 * What a `files` row says: where the bytes of attachments live. One of three kinds (`kind`):
 *
 *     - id: files
 *       module: "@agent-harness/plugin-seams/Files"
 *       options: { kind: local, directory: ./data/files }
 *
 *     options: { kind: s3, bucket: my-bucket, endpoint: "https://minio.internal:9000", region: eu-west-1,
 *                accessKeyIdEnv: FILES_S3_KEY, secretAccessKeyEnv: FILES_S3_SECRET, prefix: attachments/ }
 *
 *     options: { kind: memory }
 *
 * A credential is given as a value or a secret reference (`accessKeyId`, `secretAccessKey`: `secret:env:NAME`, `secret:file:/path`), or as
 * the NAME of an environment variable (`accessKeyIdEnv`, `secretAccessKeyEnv`: an alias of `secret:env:NAME`), which keeps the secret
 * out of the plugins file; the value wins when both are given. A plain value still works in v1 (`doctor` warns). A reference is
 * resolved through the `secrets` seam when the store is first used (with no seam, `secret:env:` alone). With no credential, the S3
 * client's own sources apply (its environment, the instance role).
 */
export const FilesOptionsSchema = z.discriminatedUnion("kind", [
  z.strictObject({ kind: z.literal("local"), directory: z.string().min(1) }),
  z.strictObject({
    kind: z.literal("s3"),
    bucket: z.string().min(1),
    endpoint: z.string().min(1).optional(),
    region: z.string().min(1).optional(),
    accessKeyId: secretRef("accessKeyId", { allowPlaintext: true }).optional(),
    secretAccessKey: secretRef("secretAccessKey", { allowPlaintext: true }).optional(),
    accessKeyIdEnv: z.string().min(1).optional(),
    secretAccessKeyEnv: z.string().min(1).optional(),
    prefix: z.string().optional(),
  }),
  z.strictObject({ kind: z.literal("memory") }),
]);
export type FilesOptions = z.input<typeof FilesOptionsSchema>;

/**
 * What the plugin takes: a row's options, or (from the host's `files` option) a store that is already built, bare or as `{ store }`.
 * A store that is an instance of a class cannot travel as a row's options (the kernel takes plain records), so the host wraps it in `{ store }`.
 */
export type FilesPluginOptions = FilesOptions | IFileStore | { readonly store: IFileStore } | { readonly source: () => IFileStore };

/** A function that returns the store: the form that survives the plugin loader of the compiled app (it copies option values, so an instance loses its methods). */
function isSourced(options: FilesPluginOptions): options is { readonly source: () => IFileStore } {
  return typeof (options as { source?: unknown }).source === "function";
}

function isStore(options: FilesPluginOptions): options is IFileStore {
  return typeof (options as Partial<IFileStore>).put === "function";
}

function isWrapped(options: FilesPluginOptions): options is { readonly store: IFileStore } {
  return !isStore(options) && "store" in options && isStore((options as { store: FilesPluginOptions }).store);
}

/** What reads the secrets at use: the store (the `secrets` seam, else `secret:env:` alone), the redactor, and whose scope. */
export type FilesSecrets = {
  readonly store: () => ISecretStore;
  readonly redactor: () => ISecretRedactor | null;
  readonly tenant: () => string;
};

/** A credential as one value: what is given, else the `*Env` name as the reference `secret:env:NAME`. */
function credentialOf(value: string | undefined, envName: string | undefined): string | undefined {
  return value ?? (envName === undefined ? undefined : `secret:env:${envName}`);
}

/** The environment variables a credential names (as `secret:env:NAME`) that are empty. */
function emptyEnvNamed(env: NodeJS.ProcessEnv, credential: string | undefined): string[] {
  const ref = credential === undefined ? null : parseSecretRef(credential);
  return ref?.scheme === "env" && (env[ref.path] ?? "") === "" ? [ref.path] : [];
}

/** The credentials as the S3 store reads them at first use: a reference is resolved (one that names nothing is left out, as an empty variable was), a value is taken as it is and registered with the redactor. */
function lateCredentials(given: { accessKeyId: string | undefined; secretAccessKey: string | undefined }, secrets: FilesSecrets): () => Promise<{ accessKeyId?: string; secretAccessKey?: string }> {
  const read = async (credential: string | undefined, name: string): Promise<string | undefined> => {
    if (credential === undefined) {
      return undefined;
    }
    if (!isSecretRef(credential)) {
      secrets.redactor()?.register(`plaintext:${name}`, credential);
      return credential;
    }
    return (await secrets.store().tryResolve(credential, { tenant: secrets.tenant(), callerId: null })) ?? undefined;
  };
  return async () => {
    const accessKeyId = await read(given.accessKeyId, "accessKeyId");
    const secretAccessKey = await read(given.secretAccessKey, "secretAccessKey");
    return { ...(accessKeyId === undefined ? {} : { accessKeyId }), ...(secretAccessKey === undefined ? {} : { secretAccessKey }) };
  };
}

/** The store `options` describe, and the environment variables it names that are not set (a credential that did not resolve). */
export function buildFileStore(
  options: FilesPluginOptions,
  env: NodeJS.ProcessEnv = process.env,
  secrets: FilesSecrets = { store: () => envOnlyStore(env), redactor: () => null, tenant: () => "default" },
): { readonly store: IFileStore; readonly missingEnv: readonly string[] } {
  if (isSourced(options)) {
    return { store: options.source(), missingEnv: [] };
  }
  if (isStore(options)) {
    return { store: options, missingEnv: [] };
  }
  if (isWrapped(options)) {
    return { store: options.store, missingEnv: [] };
  }
  const given = FilesOptionsSchema.parse(options);
  switch (given.kind) {
    case "local":
      return { store: new LocalFileStore({ directory: given.directory }), missingEnv: [] };
    case "memory":
      return { store: new MemoryFileStore(), missingEnv: [] };
    case "s3": {
      const accessKeyId = credentialOf(given.accessKeyId, given.accessKeyIdEnv);
      const secretAccessKey = credentialOf(given.secretAccessKey, given.secretAccessKeyEnv);
      const missingEnv = [...emptyEnvNamed(env, accessKeyId), ...emptyEnvNamed(env, secretAccessKey)];
      const store = new S3FileStore({
        bucket: given.bucket,
        ...(given.endpoint === undefined ? {} : { endpoint: given.endpoint }),
        ...(given.region === undefined ? {} : { region: given.region }),
        ...(accessKeyId === undefined && secretAccessKey === undefined ? {} : { credentials: lateCredentials({ accessKeyId, secretAccessKey }, secrets) }),
        ...(given.prefix === undefined ? {} : { prefix: given.prefix }),
      });
      return { store, missingEnv };
    }
  }
}

/** The `files` seam: the file store attachments are kept in. */
export class FilesService extends Service implements IFilesService {
  readonly store: IFileStore;

  /** Environment variables the options name for a credential and that are empty (no network call is made to find out). */
  readonly missingEnv: readonly string[];

  constructor(ctx: Context, options: FilesPluginOptions) {
    super(ctx, "files");
    const built = buildFileStore(options, process.env, {
      store: () => liveSecrets(ctx) ?? envOnlyStore(),
      redactor: () => liveRedactor(ctx),
      tenant: () => liveTenant(ctx)(),
    });
    this.store = built.store;
    this.missingEnv = built.missingEnv;
  }

  get kind(): string {
    return this.store.kind;
  }
}

/** The file store as it is now, or null (no attachments) while no `files` plugin is mounted. */
export function liveFiles(ctx: Context): IFileStore | null {
  return (ctx.get("files") as FilesService | undefined)?.store ?? null;
}

/** Plugin `files`: provides the `files` seam over a local folder, an S3 compatible bucket, or memory. */
export default definePlugin<FilesPluginOptions>({
  name: "files",
  capabilities: [],
  apply(ctx, options) {
    new FilesService(ctx, options);
  },
});
