export const ComputerShellFactKind = { TakeoverDetected: "takeover_detected", ElevatedWindowFocused: "elevated_window_focused", StopAll: "stop_all" } as const;
export type ComputerShellFactKind = (typeof ComputerShellFactKind)[keyof typeof ComputerShellFactKind];
export const ComputerShellCommandKind = { ReleaseAll: "release_all", Resume: "resume" } as const;

const FACT_KINDS: readonly string[] = Object.values(ComputerShellFactKind);

export function parseShellFact(value: unknown): ComputerShellFactKind | null {
  if (typeof value !== "object" || value === null) return null;
  const kind = (value as { kind?: unknown }).kind;
  return typeof kind === "string" && FACT_KINDS.includes(kind) ? (kind as ComputerShellFactKind) : null;
}

export interface ComputerShellPort {
  onFact(listener: (kind: ComputerShellFactKind) => void): () => void;
  releaseAll(): Promise<void>;
  resume(): Promise<void>;
}
