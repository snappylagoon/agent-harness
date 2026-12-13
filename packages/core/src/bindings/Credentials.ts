/**
 * How a binding gets the secret a provider's `credentialRef` names. A `credentialRef` is a name, never a secret: a host passes
 * the resolver of its secrets store (`plugin-providers` wires the `secrets` service); a process with none resolves
 * `secret:env:NAME` from the environment and nothing else.
 */

import { AiCallErrorKind } from "../Errors";
import type { AiCallError } from "../Errors";
import { AiErrorCode } from "../ErrorCodes";
import { aiCallError } from "../generation/Result";

/** The value a reference names; throws when it names nothing (an error with a `code`, as the secrets store throws it). */
export type SecretResolver = (ref: string) => Promise<string>;

const ENV_REFERENCE = /^secret:env:(.+)$/;

/** `secret:env:NAME` from the process environment: what a process with no secrets store can resolve. */
export const envSecretResolver: SecretResolver = async (ref) => {
  const match = ENV_REFERENCE.exec(ref.trim());
  const value = match === null ? undefined : process.env[(match[1] as string).trim()];
  if (value === undefined || value === "") {
    throw Object.assign(new Error(`the secret reference ${ref} names nothing here`), { code: AiErrorCode.SecretNotFound });
  }
  return value;
};

/** Where a binding reads its key: a fixed value (a test), or the provider's reference resolved at each use (resolve late, forget early). */
export type ApiKeySource = string | (() => Promise<string | undefined>);

/** The key source of a provider row: its `credentialRef` through `resolve`; none when the row names no credential. */
export function keySourceOf(credentialRef: string | undefined, resolve: SecretResolver = envSecretResolver): ApiKeySource | undefined {
  return credentialRef === undefined || credentialRef === "" ? undefined : () => resolve(credentialRef);
}

/** The key now, or the request error that says why there is none. A message never holds a value. */
export async function readKey(source: ApiKeySource | undefined, required: boolean, provider: string): Promise<string | undefined | AiCallError> {
  if (source === undefined) {
    return required
      ? aiCallError({ kind: AiCallErrorKind.Request, code: AiErrorCode.AuthNotConfigured, message: `provider '${provider}' needs a credential_ref, and has none`, retryable: false })
      : undefined;
  }
  if (typeof source === "string") {
    return source;
  }
  try {
    return await source();
  } catch (error) {
    const code = (error as { code?: unknown }).code;
    return aiCallError({
      kind: AiCallErrorKind.Request,
      code: typeof code === "string" ? code : AiErrorCode.SecretStoreUnavailable,
      message: `provider '${provider}': ${error instanceof Error ? error.message : String(error)}`,
      retryable: false,
    });
  }
}
