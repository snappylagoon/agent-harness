import { AiErrorCode } from "@agent-harness/core";
import { SecretError, parseSecretRef } from "@agent-harness/sessions/secrets/SecretStore";
import type { ISecretProvider, ISecretRedactor, ISecretRef, ISecretScope, ISecretStore } from "@agent-harness/sessions/secrets/SecretStore";

import { EnvSecretProvider, FileSecretProvider } from "./Providers";
import { SecretRedactor } from "./Redactor";

export type SecretStoreOptions = {
  readonly providers?: readonly ISecretProvider[];
  readonly redactor?: ISecretRedactor;
};

export function redactionName(ref: ISecretRef): string {
  return `${ref.scheme}:${ref.path}`;
}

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

export const BUILTIN_PROVIDERS = ["env", "file"] as const;
export type BuiltinProvider = (typeof BUILTIN_PROVIDERS)[number];

export type CreateSecretStoreOptions = {
  readonly providers?: readonly BuiltinProvider[];
  readonly env?: Readonly<Record<string, string | undefined>>;
  readonly redactor?: ISecretRedactor;
};

export function createSecretStore(options: CreateSecretStoreOptions = {}): SecretStore {
  const names = options.providers ?? BUILTIN_PROVIDERS;
  const providers = names.map((name) => (name === "env" ? new EnvSecretProvider(options.env) : new FileSecretProvider()));
  return new SecretStore({ providers, ...(options.redactor === undefined ? {} : { redactor: options.redactor }) });
}
