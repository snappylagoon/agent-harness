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

export const SecretsOptionsSchema = z.strictObject({
  providers: z.array(z.enum(BUILTIN_PROVIDERS)).optional(),
  env: z.record(z.string(), z.string()).optional(),
  allowPlaintext: z.boolean().optional(),
});
export type SecretsOptions = z.input<typeof SecretsOptionsSchema>;

export type SecretsPluginOptions = SecretsOptions | ISecretStore | { readonly store: ISecretStore; readonly allowPlaintext?: boolean } | { readonly source: () => ISecretStore; readonly allowPlaintext?: boolean };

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

function redactorOf(store: ISecretStore): ISecretRedactor | null {
  const given = (store as Partial<SecretStore>).redactor;
  return typeof given?.scrub === "function" ? given : null;
}

export class SecretsService extends Service implements ISecretsService {
  readonly store: ISecretStore;

  readonly redactor: ISecretRedactor | null;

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

  get schemes(): readonly string[] {
    return this.store.schemes();
  }
}

export function liveSecrets(ctx: Context): ISecretStore | null {
  return (ctx.get("secrets") as SecretsService | undefined)?.store ?? null;
}

export function liveRedactor(ctx: Context): ISecretRedactor | null {
  return (ctx.get("secrets") as SecretsService | undefined)?.redactor ?? null;
}

export function liveAllowsPlaintext(ctx: Context): boolean {
  return (ctx.get("secrets") as SecretsService | undefined)?.allowPlaintext === true;
}

export default definePlugin<SecretsPluginOptions>({
  name: "secrets",
  capabilities: [],
  apply(ctx, options) {
    new SecretsService(ctx, options);
  },
});
