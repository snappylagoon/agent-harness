/** The page projects native custody; only the external owner starts/stops engines or owns their stdin. */
export { ManagedSidecarManager as SidecarManager, ManagedDesktopPhase as SidecarPhase } from "./Managed";
export type SidecarStatus =
  | { readonly phase: "idle" }
  | { readonly phase: "starting"; readonly step: "spawn" | "listening" | "health" }
  | { readonly phase: "ready"; readonly url: string }
  | { readonly phase: "restarting" }
  | { readonly phase: "stopping" }
  | { readonly phase: "stopped" }
  | { readonly phase: "failed"; readonly reason: string; readonly log: readonly string[] };
