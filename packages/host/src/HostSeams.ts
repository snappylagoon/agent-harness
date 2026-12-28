import type { Context } from "@agent-harness/kernel";
import type { MemoryEmbedding, SessionEnv } from "@agent-harness/sessions/services";

/**
 * Narrow host-facing contract over the seam runtime services. Host modules ask
 * this contract for the currently mounted seam (access, embedding, files,
 * extractors, screen, trace) instead of importing the concrete seam plugin
 * package. Each accessor reads the service from the kernel context when it is
 * called, so a lazily mounted, reloaded or packaged seam is picked up without
 * restarting the host.
 */
export type HostSeams = {
  readonly access: (ctx: Context) => SessionEnv["access"];
  readonly embedding: (ctx: Context) => () => MemoryEmbedding | null;
  readonly extractors: (ctx: Context) => SessionEnv["extractors"];
  readonly files: (ctx: Context) => SessionEnv["files"];
  readonly screen: (ctx: Context) => SessionEnv["screen"];
  readonly trace: (ctx: Context) => SessionEnv["trace"];
};
