import type { MethodResult } from "@agent-harness/client-sdk";
import { AiErrorCode } from "@agent-harness/core/ErrorCodes";
import { matchesSearch } from "./Collection";

// The pure part of Browse in the Community plugins sub-tab (docs/specs/2026-12-18-core-community-plugins-plan.md, 5.3 to 5.5): the gate, the state of a card
// and the buttons it shows, and the dialog that installs, updates or adds a plugin. The host owns the state of a plugin (`plugins.catalogue.list` gives the
// state and the `actions` it allows); the app never keeps its own flags. A button is in the table for the state AND in the host's `actions`.

export type CatalogueEntry = MethodResult<"plugins.catalogue.list">["items"][number];

/** The community gate. `restricted` is the default: no community plugin mounts and nothing installs. */
export const CommunityGate = { Restricted: "restricted", Allowed: "allowed" } as const;
export type CommunityGate = (typeof CommunityGate)[keyof typeof CommunityGate];

/** The state of a plugin in the catalogue: the wire values of the host. */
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

/** A button of a card: the wire values of the host's `actions`. */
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

/** What each state may show, in the order shown. The host's `actions` cut this table; a button that is not in both is not shown. */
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

/** The state in plain words, for the badge of a card. */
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

/** What the gate stops while it is `restricted`. Disable and Remove still work: a person can always turn things off. */
const NEEDS_GATE: ReadonlySet<CardButton> = new Set([CardButton.Install, CardButton.Approve, CardButton.Enable, CardButton.Update, CardButton.Retry]);

export const GATE_REASON = "Turn on community plugins first.";

export type CardAction = { readonly button: CardButton; readonly label: string; readonly disabledReason: string | null };

/** The buttons of a card, in the table's order: those the state allows that the host also lists. A restricted gate switches off the ones that need it, with the reason. */
export function cardActions(entry: Pick<CatalogueEntry, "state" | "actions">, gate: CommunityGate): CardAction[] {
  return CARD_BUTTONS[entry.state]
    .filter((button) => entry.actions.includes(button))
    .map((button) => ({ button, label: CARD_BUTTON_LABELS[button], disabledReason: gate === CommunityGate.Restricted && NEEDS_GATE.has(button) ? GATE_REASON : null }));
}

const entryTexts = (entry: CatalogueEntry): readonly string[] => [entry.id, entry.title, entry.author, entry.description, entry.category];

/** The catalogue cut by the search (every word, any order, any case), in the host's order. */
export const browseEntries = (items: readonly CatalogueEntry[], search: string): CatalogueEntry[] => items.filter((entry) => matchesSearch(search, ...entryTexts(entry)));

/** A capability that stays refused until worker isolation exists (plan 5.5): native code, files and the network. */
export const isIsolatedCapability = (capability: string): boolean => ["native", "fs", "network"].includes(capability.split(":")[0] ?? "");

export const ISOLATION_WORDS = "It stays refused until the app runs community code in a separate worker.";

/** `github:owner/repo` as a link a person can open; anything else is left out. */
export function repoLink(repo: string): string | null {
  const match = /^github:([\w.-]+\/[\w.-]+)$/.exec(repo);
  return match === null ? (repo.startsWith("https://") ? repo : null) : `https://github.com/${match[1]}`;
}

// ── the dialog that installs, updates or adds a plugin ──────────────────────────────────────────────────────────────────

/** What the dialog works on: a catalogue entry to install, an installed one to update, or a GitHub URL. */
export const FlowKind = { Install: "install", Update: "update", Url: "url" } as const;
export type FlowKind = (typeof FlowKind)[keyof typeof FlowKind];
export type FlowTarget = { readonly kind: typeof FlowKind.Install; readonly id: string } | { readonly kind: typeof FlowKind.Update; readonly id: string } | { readonly kind: typeof FlowKind.Url; readonly url: string };

/** What the person approves: the same in the inspect answer and in `needsTrust`. */
export type Approval = {
  readonly version: string;
  readonly repo: string;
  readonly sha256: string;
  readonly capabilities: readonly string[];
  readonly hashChanged: boolean;
  readonly capabilitiesChanged: boolean;
};

/**
 * The phases of the dialog. A URL goes through `warning` first (the second warning: nobody reviewed it). A catalogue entry starts in `inspecting`.
 *
 *   idle --open(entry)--> inspecting --inspected--> needs_trust --approve--> installing --installed--> done
 *   idle --open(url)----> warning --confirm--> inspecting                                  \--failed--> failed
 *   inspecting --failed--> failed;  inspecting --installed (nothing to approve)--> done;  warning|needs_trust --cancel--> idle
 *   done|failed --close--> idle
 */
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

/** The commands of the person and the answers of the host. Each answer carries the `request` of the step it answers: an answer for an older step is stale. */
export type FlowEvent =
  | { readonly type: "open"; readonly target: FlowTarget; readonly request: number }
  | { readonly type: "confirm_warning"; readonly request: number }
  | { readonly type: "inspected"; readonly request: number; readonly approval: Approval }
  | { readonly type: "approve"; readonly request: number }
  | { readonly type: "installed"; readonly request: number; readonly message: string }
  | { readonly type: "failed"; readonly request: number; readonly message: string }
  | { readonly type: "close" };

export const IDLE_FLOW: FlowState = { phase: FlowPhase.Idle };

/** The one place the dialog changes phase. An event the phase does not take, or an answer of another request, leaves the state as it is. */
export function flowReducer(state: FlowState, event: FlowEvent): FlowState {
  switch (event.type) {
    case "open":
      return state.phase === FlowPhase.Idle ? { phase: event.target.kind === FlowKind.Url ? FlowPhase.Warning : FlowPhase.Inspecting, target: event.target, request: event.request } : state;
    case "close":
      // a running step cannot be closed: its answer still comes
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

/** The dialog is open in every phase but idle. */
export const flowOpen = (state: FlowState): boolean => state.phase !== FlowPhase.Idle;

/** The words of an error: the gate refusal gets the plain text the Browse view uses everywhere. */
export const communityProblem = (code: string | undefined, message: string): string => (code === AiErrorCode.CommunityRestricted ? GATE_REASON : message);
