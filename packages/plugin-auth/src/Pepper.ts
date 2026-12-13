import { SecretError, parseSecretRef } from "@agent-harness/sessions/secrets/SecretStore";
import type { ISecretStore } from "@agent-harness/sessions/secrets/SecretStore";

/** The server pepper: the key of the token hash, kept outside the database. */
export interface IPepper {
  readonly version: number;
  readonly value: string;
}

/** The peppers in order: the first signs new tokens, every one verifies (the window of a rotation). */
export type PepperSource = () => Promise<readonly IPepper[]>;

/** Where the pepper is when the options name none. */
export const DEFAULT_PEPPER_REF = "secret:env:AGENT_HARNESS_TOKEN_PEPPER";

/** One pepper by reference, or several by version (newest first). */
export type PepperRefs = string | readonly { readonly version: number; readonly ref: string }[];

/** A token pepper belongs to the deployment, not to a tenant. */
const DEPLOYMENT_SCOPE = { tenant: "*", callerId: null } as const;

export type PepperSourceInit = {
  readonly refs?: PepperRefs | undefined;
  /** The secrets store when one is mounted (asked at each use); without one, only `secret:env:` references resolve, from `env`. */
  readonly store?: () => ISecretStore | null;
  readonly env?: NodeJS.ProcessEnv;
};

/** The references a source reads, as `{ version, ref }` newest first. */
export function pepperRefsOf(refs: PepperRefs | undefined): readonly { readonly version: number; readonly ref: string }[] {
  if (refs === undefined) {
    return [{ version: 1, ref: DEFAULT_PEPPER_REF }];
  }
  return typeof refs === "string" ? [{ version: 1, ref: refs }] : refs;
}

async function resolveRef(ref: string, init: PepperSourceInit): Promise<string> {
  const store = init.store?.() ?? null;
  if (store !== null) {
    return (await store.tryResolve(ref, DEPLOYMENT_SCOPE)) ?? "";
  }
  const parsed = parseSecretRef(ref);
  if (parsed === null) {
    throw new SecretError("bad_secret_reference", `the token pepper reference ${ref} is not a secret reference (secret:<scheme>:<path>)`);
  }
  if (parsed.scheme !== "env") {
    throw new SecretError("secret_store_unavailable", `the token pepper reference ${ref} needs a secrets store, and none is mounted`);
  }
  return (init.env ?? process.env)[parsed.path] ?? "";
}

/**
 * The default source: each reference through the `ISecretStore` when one is mounted, else the environment variable of a
 * `secret:env:` reference directly. A reference that names nothing throws `secret_not_found` naming the reference (never a value).
 */
export function pepperSourceOf(init: PepperSourceInit = {}): PepperSource {
  return async () => {
    const peppers: IPepper[] = [];
    for (const { version, ref } of pepperRefsOf(init.refs)) {
      const value = await resolveRef(ref, init);
      if (value === "") {
        throw new SecretError("secret_not_found", `the token pepper ${ref} is not set`);
      }
      peppers.push({ version, value });
    }
    return peppers;
  };
}

/** The peppers of `source`, never empty: with none, `secret_not_found` (so the database and static authenticators refuse to start). */
export async function requirePeppers(source: PepperSource): Promise<readonly IPepper[]> {
  const peppers = await source();
  if (peppers.length === 0) {
    throw new SecretError("secret_not_found", "no token pepper is configured");
  }
  return peppers;
}
