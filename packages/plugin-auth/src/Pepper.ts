import { SecretError, parseSecretRef } from "@agent-harness/sessions/secrets/SecretStore";
import type { ISecretStore } from "@agent-harness/sessions/secrets/SecretStore";

export interface IPepper {
  readonly version: number;
  readonly value: string;
}

export type PepperSource = () => Promise<readonly IPepper[]>;

export const DEFAULT_PEPPER_REF = "secret:env:AGENT_HARNESS_TOKEN_PEPPER";

export type PepperRefs = string | readonly { readonly version: number; readonly ref: string }[];

const DEPLOYMENT_SCOPE = { tenant: "*", callerId: null } as const;

export type PepperSourceInit = {
  readonly refs?: PepperRefs | undefined;
  readonly store?: () => ISecretStore | null;
  readonly env?: NodeJS.ProcessEnv;
};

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

export async function requirePeppers(source: PepperSource): Promise<readonly IPepper[]> {
  const peppers = await source();
  if (peppers.length === 0) {
    throw new SecretError("secret_not_found", "no token pepper is configured");
  }
  return peppers;
}
