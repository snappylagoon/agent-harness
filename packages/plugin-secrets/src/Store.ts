import { AiErrorCode } from "@agent-harness/core";
import { SecretError, parseSecretRef } from "@agent-harness/sessions/secrets/SecretStore";
import type { ISecretProvider, ISecretRedactor, ISecretRef, ISecretScope, ISecretStore } from "@agent-harness/sessions/secrets/SecretStore";

import { EnvSecretProvider, FileSecretProvider } from "./Providers";
import { SecretRedactor } from "./Redactor";

export type SecretStoreOptions = {
  /** The providers to start with (default none: `addProvider` adds them). */
  readonly providers?: readonly ISecretProvider[];
  /** Where every resolved value is registered (default: a new `SecretRedactor`, exposed as `store.redactor`). */
  readonly redactor?: ISecretRedactor;
};

/** The name a value is registered under, and printed as in `[secret:<name>]`: the reference without its `secret:` prefix (`env:OPENAI_API_KEY`). */
export function redactionName(ref: ISecretRef): string {
  return `${ref.scheme}:${ref.path}`;
}

/**
 * The secret store: a registry of providers by scheme (`ISecretStore`). `resolve` parses the reference, asks the provider of its
 * scheme, registers what it found with the redactor, and returns it. Nothing is cached: a value is read at each use.
 *
 * **Adding a provider.** `addProvider(provider)` registers one `ISecretProvider` (a `scheme` and `resolve(ref, scope)`), for
 * example the encrypted `db` scheme another plugin supplies. A scheme has one provider: adding a second for the same scheme is
 * refused unless `replace` is true. A provider returns the value, or null when the reference names nothing; it throws only for a
 * failure (a `SecretError` with a stable code). It must never put a value in an error message.
 */
export class SecretStore implements ISecretStore {
  readonly redactor: ISecretRedactor;

  private readonly providers = new Map<string, ISecretProvider>();

  constructor(options: SecretStoreOptions = {}) {
    this.redactor = options.redactor ?? new SecretRedactor();
    for (const provider of options.providers ?? []) {
      this.addProvider(provider);
    }
  }

  addProvider(provider: ISecretProvider, options: { readonly replace?: boolean } = {}): this {
    if (this.providers.has(provider.scheme) && options.replace !== true) {
      throw new Error(`the secret store already has a provider for the scheme '${provider.scheme}'`);
    }
    this.providers.set(provider.scheme, provider);
    return this;
  }

  schemes(): readonly string[] {
    return [...this.providers.keys()];
  }

  async tryResolve(ref: string | ISecretRef, scope: ISecretScope): Promise<string | null> {
    const parsed = typeof ref === "string" ? parseSecretRef(ref) : ref;
    if (parsed === null) {
      // the text is not echoed: it may be the secret itself, put where a reference belongs
      throw new SecretError(AiErrorCode.BadSecretReference, "not a secret reference: write secret:<scheme>:<path>, for example secret:env:NAME");
    }
    const provider = this.providers.get(parsed.scheme);
    if (provider === undefined) {
      throw new SecretError(AiErrorCode.SecretStoreUnavailable, `${parsed.raw}: no provider for the scheme '${parsed.scheme}' (has: ${this.schemes().join(", ") || "none"})`);
    }
    let value: string | null;
    try {
      value = await provider.resolve(parsed, scope);
    } catch (error) {
      if (error instanceof SecretError) {
        throw error;
      }
      throw new SecretError(AiErrorCode.SecretStoreUnavailable, `${parsed.raw}: the '${parsed.scheme}' provider failed`);
    }
    if (value !== null) {
      this.redactor.register(redactionName(parsed), value);
    }
    return value;
  }

  async resolve(ref: string | ISecretRef, scope: ISecretScope): Promise<string> {
    const value = await this.tryResolve(ref, scope);
    if (value === null) {
      throw new SecretError(AiErrorCode.SecretNotFound, `${typeof ref === "string" ? (parseSecretRef(ref)?.raw ?? "the reference") : ref.raw}: no such secret`);
    }
    return value;
  }
}

/** The built-in providers a `secrets` row may name. */
export const BUILTIN_PROVIDERS = ["env", "file"] as const;
export type BuiltinProvider = (typeof BUILTIN_PROVIDERS)[number];

export type CreateSecretStoreOptions = {
  readonly providers?: readonly BuiltinProvider[];
  readonly env?: Readonly<Record<string, string | undefined>>;
  readonly redactor?: ISecretRedactor;
};

/** A store with the named built-in providers (default both), reading `env` (default `process.env`). */
export function createSecretStore(options: CreateSecretStoreOptions = {}): SecretStore {
  const names = options.providers ?? BUILTIN_PROVIDERS;
  const providers = names.map((name) => (name === "env" ? new EnvSecretProvider(options.env) : new FileSecretProvider()));
  return new SecretStore({ providers, ...(options.redactor === undefined ? {} : { redactor: options.redactor }) });
}
