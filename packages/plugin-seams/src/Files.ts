import { z } from "zod";

import { Service, definePlugin } from "@agent-harness/kernel";
import type { Context, IFilesService } from "@agent-harness/kernel";
import { envOnlyStore, liveRedactor, liveSecrets, secretRef } from "@agent-harness/plugin-secrets";

import { isSecretRef, parseSecretRef } from "@agent-harness/sessions/secrets/SecretStore";
import type { ISecretRedactor, ISecretStore } from "@agent-harness/sessions/secrets/SecretStore";

import { liveTenant } from "./Tenant";
import { LocalFileStore, MemoryFileStore, S3FileStore, type IFileStore } from "@agent-harness/sessions/FileStores";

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

export type FilesPluginOptions = FilesOptions | IFileStore | { readonly store: IFileStore } | { readonly source: () => IFileStore };

function isSourced(options: FilesPluginOptions): options is { readonly source: () => IFileStore } {
  return typeof (options as { source?: unknown }).source === "function";
}

function isStore(options: FilesPluginOptions): options is IFileStore {
  return typeof (options as Partial<IFileStore>).put === "function";
}

function isWrapped(options: FilesPluginOptions): options is { readonly store: IFileStore } {
  return !isStore(options) && "store" in options && isStore((options as { store: FilesPluginOptions }).store);
}

export type FilesSecrets = {
  readonly store: () => ISecretStore;
  readonly redactor: () => ISecretRedactor | null;
  readonly tenant: () => string;
};

function credentialOf(value: string | undefined, envName: string | undefined): string | undefined {
  return value ?? (envName === undefined ? undefined : `secret:env:${envName}`);
}

function emptyEnvNamed(env: NodeJS.ProcessEnv, credential: string | undefined): string[] {
  const ref = credential === undefined ? null : parseSecretRef(credential);
  return ref?.scheme === "env" && (env[ref.path] ?? "") === "" ? [ref.path] : [];
}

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

export class FilesService extends Service implements IFilesService {
  readonly store: IFileStore;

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

export function liveFiles(ctx: Context): IFileStore | null {
  return (ctx.get("files") as FilesService | undefined)?.store ?? null;
}

export default definePlugin<FilesPluginOptions>({
  name: "files",
  capabilities: [],
  apply(ctx, options) {
    new FilesService(ctx, options);
  },
});
