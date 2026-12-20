import type { MethodResult } from "@agent-harness/client-sdk";
import { AiErrorCode } from "@agent-harness/core/ErrorCodes";
import { matchesSearch } from "./Collection";


export type CatalogueEntry = MethodResult<"plugins.catalogue.list">["items"][number];

export const CommunityGate = { Restricted: "restricted", Allowed: "allowed" } as const;
export type CommunityGate = (typeof CommunityGate)[keyof typeof CommunityGate];

export const CardState = {
  Available: "available",
  Downloading: "downloading",
  AwaitingApproval: "awaiting_approval",
  InstalledDisabled: "installed_disabled",
  Enabled: "enabled",
  UpdateAvailable: "update_available",
  Removing: "removing",
  Failed: "failed",
} as const;
export type CardState = (typeof CardState)[keyof typeof CardState];

export const CardButton = { Install: "install", Approve: "approve", Decline: "decline", Enable: "enable", Disable: "disable", Update: "update", Remove: "remove", Retry: "retry" } as const;
export type CardButton = (typeof CardButton)[keyof typeof CardButton];

export const CARD_BUTTON_LABELS: Readonly<Record<CardButton, string>> = {
  install: "Install",
  approve: "Approve",
  decline: "Decline",
  enable: "Enable",
  disable: "Disable",
  update: "Update",
  remove: "Remove",
  retry: "Retry",
};

export const CARD_BUTTONS: Readonly<Record<CardState, readonly CardButton[]>> = {
  available: [CardButton.Install],
  downloading: [],
  awaiting_approval: [CardButton.Approve, CardButton.Decline],
  installed_disabled: [CardButton.Enable, CardButton.Remove],
  enabled: [CardButton.Disable, CardButton.Remove],
  update_available: [CardButton.Update, CardButton.Enable, CardButton.Disable, CardButton.Remove],
  removing: [],
  failed: [CardButton.Retry, CardButton.Remove],
};

export const CARD_STATE_WORDS: Readonly<Record<CardState, string>> = {
  available: "Not installed",
  downloading: "Downloading",
  awaiting_approval: "Waiting for your approval",
  installed_disabled: "Installed, off",
  enabled: "On",
  update_available: "Update ready",
  removing: "Removing",
  failed: "Failed",
};

const NEEDS_GATE: ReadonlySet<CardButton> = new Set([CardButton.Install, CardButton.Approve, CardButton.Enable, CardButton.Update, CardButton.Retry]);

export const GATE_REASON = "Turn on community plugins first.";

export type CardAction = { readonly button: CardButton; readonly label: string; readonly disabledReason: string | null };

export function cardActions(entry: Pick<CatalogueEntry, "state" | "actions">, gate: CommunityGate): CardAction[] {
  return CARD_BUTTONS[entry.state]
    .filter((button) => entry.actions.includes(button))
    .map((button) => ({ button, label: CARD_BUTTON_LABELS[button], disabledReason: gate === CommunityGate.Restricted && NEEDS_GATE.has(button) ? GATE_REASON : null }));
}

const entryTexts = (entry: CatalogueEntry): readonly string[] => [entry.id, entry.title, entry.author, entry.description, entry.category];

export const browseEntries = (items: readonly CatalogueEntry[], search: string): CatalogueEntry[] => items.filter((entry) => matchesSearch(search, ...entryTexts(entry)));

export const isIsolatedCapability = (capability: string): boolean => ["native", "fs", "network"].includes(capability.split(":")[0] ?? "");

export const ISOLATION_WORDS = "It stays refused until the app runs community code in a separate worker.";

export function repoLink(repo: string): string | null {
  const match = /^github:([\w.-]+\/[\w.-]+)$/.exec(repo);
  return match === null ? (repo.startsWith("https://") ? repo : null) : `https://github.com/${match[1]}`;
}


export const FlowKind = { Install: "install", Update: "update", Url: "url" } as const;
export type FlowKind = (typeof FlowKind)[keyof typeof FlowKind];
export type FlowTarget = { readonly kind: typeof FlowKind.Install; readonly id: string } | { readonly kind: typeof FlowKind.Update; readonly id: string } | { readonly kind: typeof FlowKind.Url; readonly url: string };

export type Approval = {
  readonly version: string;
  readonly repo: string;
  readonly sha256: string;
  readonly capabilities: readonly string[];
  readonly hashChanged: boolean;
  readonly capabilitiesChanged: boolean;
};

export const FlowPhase = { Idle: "idle", Warning: "warning", Inspecting: "inspecting", NeedsTrust: "needs_trust", Installing: "installing", Done: "done", Failed: "failed" } as const;
export type FlowPhase = (typeof FlowPhase)[keyof typeof FlowPhase];

export type FlowState =
  | { readonly phase: typeof FlowPhase.Idle }
  | { readonly phase: typeof FlowPhase.Warning; readonly target: FlowTarget; readonly request: number }
  | { readonly phase: typeof FlowPhase.Inspecting; readonly target: FlowTarget; readonly request: number }
  | { readonly phase: typeof FlowPhase.NeedsTrust; readonly target: FlowTarget; readonly request: number; readonly approval: Approval }
  | { readonly phase: typeof FlowPhase.Installing; readonly target: FlowTarget; readonly request: number; readonly approval: Approval }
  | { readonly phase: typeof FlowPhase.Done; readonly target: FlowTarget; readonly request: number; readonly message: string }
  | { readonly phase: typeof FlowPhase.Failed; readonly target: FlowTarget; readonly request: number; readonly message: string };

export type FlowEvent =
  | { readonly type: "open"; readonly target: FlowTarget; readonly request: number }
  | { readonly type: "confirm_warning"; readonly request: number }
  | { readonly type: "inspected"; readonly request: number; readonly approval: Approval }
  | { readonly type: "approve"; readonly request: number }
  | { readonly type: "installed"; readonly request: number; readonly message: string }
  | { readonly type: "failed"; readonly request: number; readonly message: string }
  | { readonly type: "close" };

export const IDLE_FLOW: FlowState = { phase: FlowPhase.Idle };

export function flowReducer(state: FlowState, event: FlowEvent): FlowState {
  switch (event.type) {
    case "open":
      return state.phase === FlowPhase.Idle ? { phase: event.target.kind === FlowKind.Url ? FlowPhase.Warning : FlowPhase.Inspecting, target: event.target, request: event.request } : state;
    case "close":
      return state.phase === FlowPhase.Inspecting || state.phase === FlowPhase.Installing ? state : IDLE_FLOW;
    case "confirm_warning":
      return state.phase === FlowPhase.Warning && state.request === event.request ? { phase: FlowPhase.Inspecting, target: state.target, request: state.request } : state;
    case "inspected":
      return state.phase === FlowPhase.Inspecting && state.request === event.request ? { phase: FlowPhase.NeedsTrust, target: state.target, request: state.request, approval: event.approval } : state;
    case "approve":
      return state.phase === FlowPhase.NeedsTrust && state.request === event.request ? { phase: FlowPhase.Installing, target: state.target, request: state.request, approval: state.approval } : state;
    case "installed":
      return (state.phase === FlowPhase.Installing || state.phase === FlowPhase.Inspecting) && state.request === event.request ? { phase: FlowPhase.Done, target: state.target, request: state.request, message: event.message } : state;
    case "failed":
      return (state.phase === FlowPhase.Installing || state.phase === FlowPhase.Inspecting) && state.request === event.request ? { phase: FlowPhase.Failed, target: state.target, request: state.request, message: event.message } : state;
  }
}

export const flowOpen = (state: FlowState): boolean => state.phase !== FlowPhase.Idle;

export const communityProblem = (code: string | undefined, message: string): string => (code === AiErrorCode.CommunityRestricted ? GATE_REASON : message);
