/** Shell-only adapter boundary. Remote documents never receive this object or a channel. */
export const BrowserCommandKind = { Create: "create", Navigate: "navigate", Back: "back", Forward: "forward", Reload: "reload", Stop: "stop", Geometry: "geometry", Focus: "focus", FocusShell:"focus_shell",Keys:"keys",ResolveDownload:"resolve_download",ResolvePermission:"resolve_permission",CancelRequest:"cancel_request",CancelDownload:"cancel_download", Close: "close" } as const;
export type BrowserIdentity = { scopeKey: string; paneId: string; instanceId: string };
export type BrowserClip = { x:number; y:number; width:number; height:number; radii:readonly (readonly [number,number])[] };
export type BrowserGeometry = { x: number; y: number; width: number; height: number; scale: number; revision: number; visible: boolean; clip?:BrowserClip };
export type BrowserAction =
  | { kind: "create"; url: string; apiOrigin: string; geometry: BrowserGeometry; shellKeys?:readonly string[]; automationActionId?:string }
  | {kind:"keys";shellKeys:readonly string[]}
  | { kind: "navigate"; url: string }
  | { kind: "geometry"; geometry: BrowserGeometry }
  | { kind: "resolve_download"; requestId: string; path: string | null }
  | { kind: "resolve_permission"; requestId: string; allow: boolean }
  | { kind: "cancel_request"; requestId: string }
  | { kind: "cancel_download"; requestId: string }
  | { kind: "back" | "forward" | "reload" | "stop" | "focus" | "focus_shell" | "close" }
;
export type BrowserCommand = BrowserIdentity & BrowserAction;
export const BrowserFactKind = { Snapshot: "snapshot", NewTab: "new_tab", Failed: "failed", Closed: "closed", Focused: "focused", Blurred:"blurred",Shortcut: "shortcut", Prompt: "prompt", RequestClosed: "request_closed", Download: "download", Notice: "notice",ShellKey:"shell_key" } as const;
export type BrowserPrompt = { requestId: string; url: string } & ({ kind: "download"; filename: string } | { kind: "permission"; permission: string });
export type BrowserSnapshot = { url: string; title: string; favicon?: string | null; canBack: boolean; canForward: boolean; navigationId: number } & ({ phase: "loading" | "ready"; error: null } | { phase: "error"; error: string });
export type BrowserFact = BrowserIdentity & { seq: number } & (
  | { kind: "snapshot"; snapshot: BrowserSnapshot }
  | { kind: "new_tab"; url: string }
  | { kind: "failed"; error: string }
  | { kind: "closed" }
  | { kind: "focused" }
  | { kind:"blurred" }
  | { kind: "shortcut"; action: "address" | "close" | "new_tab" | "palette" | "sidebar" }
  | { kind: "prompt"; prompt: BrowserPrompt }
  | { kind: "request_closed"; requestId: string }
  | { kind: "download"; requestId: string; phase: "running" | "completed" | "interrupted" }
  | { kind: "notice"; message: string }
  | {kind:"shell_key";key:string;ctrlKey:boolean;altKey:boolean;shiftKey:boolean;metaKey:false}
);
export type BrowserAdapter = { command(command: BrowserCommand): Promise<void>; subscribe(listener: (fact: BrowserFact) => void): () => void; saveDownload?(identity: BrowserIdentity, requestId: string, filename: string): Promise<void>; automation?: import("./Automation").BrowserAutomationPort };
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
    case BrowserFactKind.Blurred:
    case BrowserFactKind.Prompt:
    case BrowserFactKind.RequestClosed:
    case BrowserFactKind.Download:
    case BrowserFactKind.Notice:
    case BrowserFactKind.ShellKey:
    case BrowserFactKind.Shortcut:
    case BrowserFactKind.NewTab: return { ...state, seq: fact.seq };
  }
}
