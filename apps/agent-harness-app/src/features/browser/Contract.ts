/** Shell-only adapter boundary. Remote documents never receive this object or a channel. */
export const BrowserCommandKind = { Create: "create", Navigate: "navigate", Back: "back", Forward: "forward", Reload: "reload", Stop: "stop", Geometry: "geometry", Focus: "focus", Close: "close" } as const;
export type BrowserIdentity = { scopeKey: string; paneId: string; instanceId: string };
export type BrowserGeometry = { x: number; y: number; width: number; height: number; scale: number; revision: number; visible: boolean };
export type BrowserCommand = BrowserIdentity & (
  | { kind: "create"; url: string; apiOrigin: string; geometry: BrowserGeometry }
  | { kind: "navigate"; url: string }
  | { kind: "geometry"; geometry: BrowserGeometry }
  | { kind: "back" | "forward" | "reload" | "stop" | "focus" | "close" }
);
export const BrowserFactKind = { Snapshot: "snapshot", NewTab: "new_tab", Failed: "failed", Closed: "closed", Focused: "focused", Shortcut: "shortcut" } as const;
export type BrowserSnapshot = { url: string; title: string; canBack: boolean; canForward: boolean; phase: "loading" | "ready" | "error"; navigationId: number; error: string | null };
export type BrowserFact = BrowserIdentity & { seq: number } & (
  | { kind: "snapshot"; snapshot: BrowserSnapshot }
  | { kind: "new_tab"; url: string }
  | { kind: "failed"; error: string }
  | { kind: "closed" }
  | { kind: "focused" }
  | { kind: "shortcut"; action: "address" | "close" | "new_tab" }
);
export type BrowserAdapter = { command(command: BrowserCommand): Promise<void>; subscribe(listener: (fact: BrowserFact) => void): () => void };
export type BrowserState = { instanceId: string; seq: number } & (
  | { phase: "creating" }
  | { phase: "live"; snapshot: BrowserSnapshot }
  | { phase: "failed"; error: string }
  | { phase: "closed" }
);
/** creating -> live/failed/closed; live -> live/failed/closed; failed -> closed; close is terminal.
 * Old generations and duplicate/out-of-order facts never resurrect a disposed surface. Retry creates a new generation. */
export function browserTransition(state: BrowserState, fact: BrowserFact): BrowserState {
  if (state.instanceId !== fact.instanceId || fact.seq <= state.seq || state.phase === "closed") return state;
  const base = { instanceId: state.instanceId, seq: fact.seq };
  switch (fact.kind) {
    case BrowserFactKind.Snapshot: return state.phase === "failed" ? state : { ...base, phase: "live", snapshot: fact.snapshot };
    case BrowserFactKind.Failed: return { ...base, phase: "failed", error: fact.error };
    case BrowserFactKind.Closed: return { ...base, phase: "closed" };
    case BrowserFactKind.Focused:
    case BrowserFactKind.Shortcut:
    case BrowserFactKind.NewTab: return { ...state, seq: fact.seq };
  }
}
