import type { AiCaller } from "@agent-harness/core";
import type { Context } from "@agent-harness/kernel";
import type { SessionEnv } from "@agent-harness/sessions/services";

/** Text with secret look-alikes scrubbed, and how many of each kind were found. */
export type HostScrubbedText = {
  readonly text: string;
  readonly found: Readonly<Partial<Record<string, number>>>;
};

/** The host's master-key source: the same key material the secrets plugin accepts. */
export type HostSecretMasterKey = () => Promise<string | Uint8Array | null | undefined>;

/**
 * Narrow host-owned capability over the secrets plugin: the live seam reads,
 * text scrubbing, and the tenant-scoped secret writes the host performs inside
 * an opened session unit. The composition root wires the concrete plugin, so
 * consumers never import it and every read follows the mounted seam identity.
 */
export type HostSecrets = {
  /** The mounted secret store, read lazily from the kernel context on every call. */
  readonly store: (ctx: Context) => SessionEnv["secrets"];
  /** The mounted secret redactor, read lazily from the kernel context on every call. */
  readonly redactor: (ctx: Context) => SessionEnv["redactor"];
  /** Scrub secret look-alikes from host text (tool results, Council prompts, project context). */
  readonly scrub: (text: string) => HostScrubbedText;
  /** How many look-alike secrets a scrub found. */
  readonly countFound: (found: HostScrubbedText["found"]) => number;
  /** Write a tenant-scoped secret through the opened session unit (same transaction). */
  readonly setTenantSecret: (
    env: Pick<SessionEnv, "uow" | "clock" | "access">,
    input: {
      readonly actor: AiCaller;
      readonly name: string;
      readonly value: string;
      readonly tenant: string;
      readonly masterKey: HostSecretMasterKey;
    },
  ) => Promise<void>;
  /** Delete a tenant-scoped secret through the opened session unit. */
  readonly deleteTenantSecret: (
    env: Pick<SessionEnv, "uow" | "clock" | "access">,
    input: {
      readonly actor: AiCaller;
      readonly name: string;
      readonly tenant: string;
    },
  ) => Promise<void>;
};
