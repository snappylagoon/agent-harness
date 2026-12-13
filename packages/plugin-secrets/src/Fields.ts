import { z } from "zod";

import { AiErrorCode } from "@agent-harness/core";
import { SecretError, isSecretRef } from "@agent-harness/sessions/secrets/SecretStore";
import type { ISecretRedactor, ISecretScope, ISecretStore } from "@agent-harness/sessions/secrets/SecretStore";

import { SecretStore } from "./Store";
import { EnvSecretProvider } from "./Providers";

/** The message of a plain value in a field that holds a secret. It names the field and never the value. */
export function plaintextRefusedMessage(field: string): string {
  return `${AiErrorCode.PlaintextSecretRefused}: the field '${field}' holds a plain value, not a secret reference; write secret:env:NAME (or secret:file:/path), or set allowPlaintextSecrets for development`;
}

export type SecretRefOptions = {
  /** A host that allows plaintext secrets (development): any string passes. Default false: only a `secret:<scheme>:<path>` reference passes. */
  readonly allowPlaintext?: boolean;
};

/**
 * The zod schema of a config field that holds a secret. It accepts a secret reference; any other string is refused with
 * `plaintext_secret_refused` naming `field`, unless the host allows plaintext. The value is never in the message.
 *
 *     z.strictObject({ apiKey: secretRef("apiKey"), region: z.string() })
 */
export function secretRef(field: string, options: SecretRefOptions = {}): z.ZodString {
  const allowed = options.allowPlaintext === true;
  return z
    .string()
    .min(1)
    .refine((value) => allowed || isSecretRef(value), { message: plaintextRefusedMessage(field) });
}

/** The store that resolves `secret:env:` alone, for a program with no `secrets` seam (the entries doc: absent, environment references only). */
export function envOnlyStore(env: Readonly<Record<string, string | undefined>> = process.env): SecretStore {
  return new SecretStore({ providers: [new EnvSecretProvider(env)] });
}

export type ResolveFieldOptions = {
  /** The field's name, for the refusal. */
  readonly field: string;
  readonly scope: ISecretScope;
  readonly allowPlaintext?: boolean;
  /** Registers an allowed plaintext value, so it is scrubbed as a resolved one is. */
  readonly redactor?: ISecretRedactor | null;
};

/**
 * The value of a field typed as a secret: a reference is resolved through `store`; a plain value is returned only when plaintext
 * is allowed (and registered with `redactor`), else refused with `plaintext_secret_refused`. A reference that names nothing is
 * `secret_not_found`. Undefined stays undefined.
 */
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
