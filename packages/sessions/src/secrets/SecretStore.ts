/**
 * The secrets port (docs/specs/AUTH_AND_SECRETS_PLAN.md, Part B): how a row, a spec or a setting names a secret, and how the
 * value is found at the moment of use.
 *
 * - **A secret is named, never embedded.** A reference is the string `secret:<scheme>:<path>`: `secret:env:OPENAI_API_KEY`,
 *   `secret:file:/run/secrets/key`, `secret:db:openai` (the encrypted store), `secret:keychain:service/account`. A field typed as
 *   a secret in a plugin or provider row holds a reference; a plain value is refused unless a development flag allows it.
 * - **Resolve late, forget early.** `resolve` reads the value for one use; callers do not keep it, cache it across tenants or
 *   store it in a record.
 * - **Providers per scheme.** A provider handles one scheme (`env`, `file`, `db`, `keychain`, ...); the store asks the one whose
 *   scheme matches. A value that has been resolved is registered with the redactor so it never reaches a log, trace, feed,
 *   error message or tool result.
 */

/** A parsed `secret:<scheme>:<path>` reference. `raw` is the string as written (what a config file shows and `doctor` prints). */
export interface ISecretRef {
  readonly raw: string;
  /** `env`, `file`, `db`, `keychain`, ... (lower case). */
  readonly scheme: string;
  /** What follows the scheme: a variable name, a path, a secret name, `service/account`. Never empty. */
  readonly path: string;
}

const REFERENCE = /^secret:([a-z][a-z0-9_-]*):(.+)$/;

/** The parsed reference, or null when the value is not one (so a caller can tell a reference from a plain value). */
export function parseSecretRef(value: string): ISecretRef | null {
  const match = REFERENCE.exec(value.trim());
  if (match === null) {
    return null;
  }
  const scheme = match[1] as string;
  const path = (match[2] as string).trim();
  return path === "" ? null : { raw: value.trim(), scheme, path };
}

/** Whether a string is written as a secret reference. */
export function isSecretRef(value: string): boolean {
  return parseSecretRef(value) !== null;
}

/** Whose secret a call needs: the tenant's, and when it is a person's own key, the caller's. */
export interface ISecretScope {
  readonly tenant: string;
  /** The caller's id, or null for a service, a background loop or a deployment-level use. */
  readonly callerId?: string | null;
}

/** One scheme's resolver. Returns null when the reference names nothing (not an error: the store reports `secret_not_found`). */
export interface ISecretProvider {
  readonly scheme: string;
  resolve(ref: ISecretRef, scope: ISecretScope): Promise<string | null>;
}

export interface ISecretStore {
  /** The value a reference names in this scope; throws `SecretError` (`secret_not_found`, `bad_reference`, `store_unavailable`). */
  resolve(ref: string | ISecretRef, scope: ISecretScope): Promise<string>;
  /** Like `resolve` but null when the reference names nothing. A malformed reference or an unavailable store still throws. */
  tryResolve(ref: string | ISecretRef, scope: ISecretScope): Promise<string | null>;
  /** The schemes this store can resolve (what `doctor` lists). */
  schemes(): readonly string[];
}

/** Scrubs secret values from text. Every value a store resolves is registered; the screen, the feed, the trace, hook payloads, errors and tool results pass text through `scrub`. */
export interface ISecretRedactor {
  /** Remember a resolved value under its reference name. A value too short or too plain to be a secret is refused (returns false). */
  register(name: string, value: string): boolean;
  /** `text` with every registered value replaced by `[secret:<name>]`. */
  scrub(text: string): string;
}

export type SecretErrorCode = "secret_not_found" | "secret_store_unavailable" | "bad_secret_reference" | "plaintext_secret_refused";

/** A failure of the secrets seam, with a stable code (the same strings as `AiErrorCode`). The message never contains a value. */
export class SecretError extends Error {
  constructor(
    readonly code: SecretErrorCode,
    message: string,
  ) {
    super(message);
    this.name = "SecretError";
  }
}
