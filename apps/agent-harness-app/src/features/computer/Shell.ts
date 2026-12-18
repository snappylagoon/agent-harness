/** The native shell's facts and commands for the person's controls. The words match src-tauri/src/computer/takeover.rs (the one home on the native side). */
export const ComputerShellFactKind = { TakeoverDetected: "takeover_detected", ElevatedWindowFocused: "elevated_window_focused", StopAll: "stop_all" } as const;
export type ComputerShellFactKind = (typeof ComputerShellFactKind)[keyof typeof ComputerShellFactKind];
export const ComputerShellCommandKind = { ReleaseAll: "release_all", Resume: "resume" } as const;

const FACT_KINDS: readonly string[] = Object.values(ComputerShellFactKind);

/** The kind of a fact from the channel, or null for anything else (`connected`, junk): those are not the person's controls. */
export function parseShellFact(value: unknown): ComputerShellFactKind | null {
  if (typeof value !== "object" || value === null) return null;
  const kind = (value as { kind?: unknown }).kind;
  return typeof kind === "string" && FACT_KINDS.includes(kind) ? (kind as ComputerShellFactKind) : null;
}

/** What the person's controls ask of the shell. */
export interface ComputerShellPort {
  /** Listen to the facts; the answer stops listening. */
  onFact(listener: (kind: ComputerShellFactKind) => void): () => void;
  /** Release every held key and button now. */
  releaseAll(): Promise<void>;
  /** The person gave the window back: the takeover detector arms again. */
  resume(): Promise<void>;
}
