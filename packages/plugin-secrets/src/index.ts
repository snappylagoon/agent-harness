import { z } from "zod";

import { Service, definePlugin } from "@agent-harness/kernel";
import type { Context, ISecretsService } from "@agent-harness/kernel";

import type { ISecretRedactor, ISecretStore } from "@agent-harness/sessions/secrets/SecretStore";

import { BUILTIN_PROVIDERS, createSecretStore } from "./Store";
import type { SecretStore } from "./Store";

export { EnvSecretProvider, FileSecretProvider, MAX_SECRET_FILE_BYTES } from "./Providers";
export { MIN_DIGITS_ONLY_LENGTH, MIN_SECRET_LENGTH, SecretRedactor, weakness } from "./Redactor";
export { countFound, scrubPatterns } from "./Patterns";
export type { PatternKind, PatternScrub } from "./Patterns";
export { BUILTIN_PROVIDERS, SecretStore, createSecretStore, redactionName } from "./Store";
export type { BuiltinProvider, CreateSecretStoreOptions, SecretStoreOptions } from "./Store";
export { envOnlyStore, plaintextRefusedMessage, resolveSecretField, secretRef } from "./Fields";
export type { ResolveFieldOptions, SecretRefOptions } from "./Fields";
export { scanRows } from "./Scan";
export type { FoundPlaintext, FoundReference, ScannedRow } from "./Scan";

/**
 * What a `secrets` row says: which providers resolve references, and where `secret:env:` reads.
 *
 *     - id: secrets
 *       module: "@agent-harness/plugin-secrets"
 *       options: { providers: [env, file] }
 *
 * `providers` defaults to both. `env` is a map for `secret:env:` to read instead of the process environment (a test). `allowPlaintext`
 * lets a secret-typed field hold a plain value (development only; `doctor` warns when it is on).
 */
export const SecretsOptionsSchema = z.strictObject({
  providers: z.array(z.enum(BUILTIN_PROVIDERS)).optional(),
  env: z.record(z.string(), z.string()).optional(),
  allowPlaintext: z.boolean().optional(),
});
export type SecretsOptions = z.input<typeof SecretsOptionsSchema>;

/**
 * What the plugin takes: a row's options, or (from the host's `secrets` option) a store that is already built, bare or as
 * `{ store, allowPlaintext? }`. A store is an instance of a class and cannot travel as a row's options, so the host wraps it.
 */
export type SecretsPluginOptions = SecretsOptions | ISecretStore | { readonly store: ISecretStore; readonly allowPlaintext?: boolean } | { readonly source: () => ISecretStore; readonly allowPlaintext?: boolean };

/** A function that returns the store: the form that survives the plugin loader of the compiled app (it copies option values, so an instance loses its methods). */
function isSourced(options: unknown): options is { readonly source: () => ISecretStore; readonly allowPlaintext?: boolean } {
  return typeof (options as { source?: unknown }).source === "function";
}

function isStore(options: unknown): options is ISecretStore {
  if (typeof options !== "object" || options === null) {
    return false;
  }
  const candidate = options as Partial<ISecretStore>;
  return typeof candidate.resolve === "function" && typeof candidate.schemes === "function";
}

function isWrapped(options: unknown): options is { readonly store: ISecretStore; readonly allowPlaintext?: boolean } {
  return !isStore(options) && isStore((options as { store?: unknown }).store);
}

/** The redactor a store carries (`SecretStore.redactor`), or null for a store that has none. */
function redactorOf(store: ISecretStore): ISecretRedactor | null {
  const given = (store as Partial<SecretStore>).redactor;
  return typeof given?.scrub === "function" ? given : null;
}

/** The `secrets` seam: the store that resolves references, and the redactor every resolved value is registered with. */
export class SecretsService extends Service implements ISecretsService {
  readonly store: ISecretStore;

  /** Scrubs the values this store resolved; null for a store built elsewhere that carries none. */
  readonly redactor: ISecretRedactor | null;

  /** Whether a secret-typed field may hold a plain value (development). */
  readonly allowPlaintext: boolean;

  constructor(ctx: Context, options: SecretsPluginOptions) {
    super(ctx, "secrets");
    if (isStore(options)) {
      this.store = options;
      this.allowPlaintext = false;
    } else if (isSourced(options)) {
      this.store = options.source();
      this.allowPlaintext = options.allowPlaintext === true;
    } else if (isWrapped(options)) {
      this.store = options.store;
      this.allowPlaintext = options.allowPlaintext === true;
    } else {
      const given = SecretsOptionsSchema.parse(options);
      this.store = createSecretStore({
        ...(given.providers === undefined ? {} : { providers: given.providers }),
        ...(given.env === undefined ? {} : { env: given.env }),
      });
      this.allowPlaintext = given.allowPlaintext === true;
    }
    this.redactor = redactorOf(this.store);
  }

  /** The schemes the store resolves now (a provider added later shows). */
  get schemes(): readonly string[] {
    return this.store.schemes();
  }
}

/** The secret store as it is now, or null while no `secrets` plugin is mounted. */
export function liveSecrets(ctx: Context): ISecretStore | null {
  return (ctx.get("secrets") as SecretsService | undefined)?.store ?? null;
}

/** The redactor as it is now, or null while no `secrets` plugin is mounted (or its store carries none). */
export function liveRedactor(ctx: Context): ISecretRedactor | null {
  return (ctx.get("secrets") as SecretsService | undefined)?.redactor ?? null;
}

/** Whether plaintext secrets are allowed now (false while no `secrets` plugin is mounted). */
export function liveAllowsPlaintext(ctx: Context): boolean {
  return (ctx.get("secrets") as SecretsService | undefined)?.allowPlaintext === true;
}

/** Plugin `secrets`: provides the `secrets` seam over the `env` and `file` providers, or a store the program built. */
export default definePlugin<SecretsPluginOptions>({
  name: "secrets",
  capabilities: [],
  apply(ctx, options) {
    new SecretsService(ctx, options);
  },
});
