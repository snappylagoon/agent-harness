import { z } from "zod";

import { AiErrorCode } from "@agent-harness/core";
import { SecretError, isSecretRef } from "@agent-harness/sessions/secrets/SecretStore";
import type { ISecretRedactor, ISecretScope, ISecretStore } from "@agent-harness/sessions/secrets/SecretStore";

import { SecretStore } from "./Store";
import { EnvSecretProvider } from "./Providers";

export function plaintextRefusedMessage(field: string): string {
  return `${AiErrorCode.PlaintextSecretRefused}: the field '${field}' holds a plain value, not a secret reference; write secret:env:NAME (or secret:file:/path), or set allowPlaintextSecrets for development`;
}

export type SecretRefOptions = {
  readonly allowPlaintext?: boolean;
};

export function secretRef(field: string, options: SecretRefOptions = {}): z.ZodString {
  const allowed = options.allowPlaintext === true;
  return z
    .string()
    .min(1)
    .refine((value) => allowed || isSecretRef(value), { message: plaintextRefusedMessage(field) });
}

export function envOnlyStore(env: Readonly<Record<string, string | undefined>> = process.env): SecretStore {
  return new SecretStore({ providers: [new EnvSecretProvider(env)] });
}

export type ResolveFieldOptions = {
  readonly field: string;
  readonly scope: ISecretScope;
  readonly allowPlaintext?: boolean;
  readonly redactor?: ISecretRedactor | null;
};

export async function resolveSecretField(store: ISecretStore, value: string | undefined, options: ResolveFieldOptions): Promise<string | undefined> {
  if (value === undefined) {
    return undefined;
  }
  if (isSecretRef(value)) {
    return await store.resolve(value, options.scope);
  }
  if (options.allowPlaintext !== true) {
    throw new SecretError(AiErrorCode.PlaintextSecretRefused, plaintextRefusedMessage(options.field));
  }
  options.redactor?.register(`plaintext:${options.field}`, value);
  return value;
}
