import { z } from "zod";

import type { Context, IFileExtractor, ISecretRedactor, ISecretStore } from "@agent-harness/plugin-sdk";

/** Cross-plugin implementations are supplied by the host composition root. */
export interface SeamBindings {
  readonly defaultExtractors: () => IFileExtractor[];
  readonly envOnlyStore: (env?: Readonly<Record<string, string | undefined>>) => ISecretStore;
  readonly liveSecrets: (ctx: Context) => ISecretStore | null;
  readonly liveRedactor: (ctx: Context) => ISecretRedactor | null;
  readonly secretRef: (field: string, options?: { readonly allowPlaintext?: boolean }) => z.ZodString;
}

let configured: Readonly<SeamBindings> | undefined;

/** Configure before parsing credential options or constructing default extractors. */
export function configureSeamBindings(bindings: SeamBindings): void {
  for (const key of ["defaultExtractors", "envOnlyStore", "liveSecrets", "liveRedactor", "secretRef"] as const) {
    if (typeof bindings[key] !== "function") {
      throw new TypeError(`configureSeamBindings requires ${key}`);
    }
  }
  configured = Object.freeze({ ...bindings });
}

function bindings(): Readonly<SeamBindings> {
  if (configured === undefined) {
    throw new Error("seams host bindings are not configured; call configureSeamBindings before using secrets or default extractors");
  }
  return configured;
}

export function defaultExtractors(): IFileExtractor[] {
  return bindings().defaultExtractors();
}

export function envOnlyStore(env?: Readonly<Record<string, string | undefined>>): ISecretStore {
  return bindings().envOnlyStore(env);
}

export function liveSecrets(ctx: Context): ISecretStore | null {
  return bindings().liveSecrets(ctx);
}

export function liveRedactor(ctx: Context): ISecretRedactor | null {
  return bindings().liveRedactor(ctx);
}

/** Defer lookup until parsing: importing the package must not require host wiring. */
export function secretRef(field: string, options?: { readonly allowPlaintext?: boolean }): z.ZodLazy<z.ZodString> {
  return z.lazy(() => bindings().secretRef(field, options));
}
