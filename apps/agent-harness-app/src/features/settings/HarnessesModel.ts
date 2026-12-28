import type { AgentClient } from "@agent-harness/client-sdk";
import { HarnessAvailability } from "@agent-harness/core/Harnesses";

export type HarnessWire = Awaited<ReturnType<AgentClient["harnesses"]["status"]>>["harnesses"][number];

export const HarnessTone = { Good: "good", Warning: "warning", Danger: "danger", Neutral: "neutral" } as const;
export type HarnessTone = (typeof HarnessTone)[keyof typeof HarnessTone];

export const HarnessActionKind = { Install: "install", SignIn: "sign_in", None: "none" } as const;
export type HarnessActionKind = (typeof HarnessActionKind)[keyof typeof HarnessActionKind];

export type HarnessAction =
  | { readonly kind: typeof HarnessActionKind.Install; readonly hint: string; readonly command: string; readonly canRun: boolean; readonly docsUrl: string }
  | { readonly kind: typeof HarnessActionKind.SignIn; readonly command: string; readonly canRun: boolean }
  | { readonly kind: typeof HarnessActionKind.None };

export const UNKNOWN_HARNESS_STATE = "unknown" as const;

type RowBase = {
  readonly harnessId: string;
  readonly name: string;
  readonly version: string | null;
  readonly minimumVersion: string;
  readonly docsUrl: string;
  readonly label: string;
  readonly tone: HarnessTone;
  readonly action: HarnessAction;
};

export type HarnessRow =
  | (RowBase & { readonly state: typeof HarnessAvailability.Missing })
  | (RowBase & { readonly state: typeof HarnessAvailability.Outdated })
  | (RowBase & { readonly state: typeof HarnessAvailability.SignedOut })
  | (RowBase & { readonly state: typeof HarnessAvailability.Ready })
  | (RowBase & { readonly state: typeof HarnessAvailability.UnsupportedVersion })
  | (RowBase & { readonly state: typeof UNKNOWN_HARNESS_STATE; readonly wireState: string });

const NONE: HarnessAction = { kind: HarnessActionKind.None };

export function actionOf(row: Pick<HarnessWire, "canInstall" | "canSignIn" | "installHint" | "loginCommand" | "docsUrl"> & { readonly installCommand?: string }): HarnessAction {
  if (row.canInstall) {
    const command = row.installCommand ?? "";
    return { kind: HarnessActionKind.Install, hint: row.installHint, command, canRun: command !== "", docsUrl: row.docsUrl };
  }
  if (row.canSignIn) return { kind: HarnessActionKind.SignIn, command: row.loginCommand, canRun: row.loginCommand !== "" };
  return NONE;
}

const BADGES: Readonly<Record<string, { readonly label: string; readonly tone: HarnessTone }>> = {
  [HarnessAvailability.Missing]: { label: "Not installed", tone: HarnessTone.Warning },
  [HarnessAvailability.Outdated]: { label: "Update needed", tone: HarnessTone.Warning },
  [HarnessAvailability.SignedOut]: { label: "Signed out", tone: HarnessTone.Warning },
  [HarnessAvailability.Ready]: { label: "Ready", tone: HarnessTone.Good },
  [HarnessAvailability.UnsupportedVersion]: { label: "Version not supported", tone: HarnessTone.Danger },
};

export function harnessRow(wire: HarnessWire): HarnessRow {
  const base = { harnessId: wire.harnessId, name: wire.name, version: wire.version, minimumVersion: wire.minimumVersion, docsUrl: wire.docsUrl, action: actionOf(wire) };
  const badge = BADGES[wire.state];
  if (badge === undefined) {
    return { ...base, state: UNKNOWN_HARNESS_STATE, wireState: String(wire.state), label: "Unknown state", tone: HarnessTone.Neutral, action: NONE };
  }
  return { ...base, ...badge, state: wire.state } as HarnessRow;
}

export const harnessRows = (wires: readonly HarnessWire[]): readonly HarnessRow[] => wires.map(harnessRow);

export const versionText = (row: Pick<HarnessRow, "version" | "minimumVersion">): string => (row.version === null ? `needs ${row.minimumVersion} or newer` : row.version);

export const SIGNS_IN_ON_FIRST_RUN = "Signs in on first run";

export function actionText(action: HarnessAction): string | null {
  switch (action.kind) {
    case HarnessActionKind.Install: return action.hint;
    case HarnessActionKind.SignIn: return action.canRun ? action.command : SIGNS_IN_ON_FIRST_RUN;
    default: return null;
  }
}

export const SignInPhase = { Idle: "idle", Opening: "opening", Waiting: "waiting", Finished: "finished", Failed: "failed" } as const;
export type SignInPhase = (typeof SignInPhase)[keyof typeof SignInPhase];

export type SignInState =
  | { readonly phase: typeof SignInPhase.Idle }
  | { readonly phase: typeof SignInPhase.Opening }
  | { readonly phase: typeof SignInPhase.Waiting; readonly terminalId: string }
  | { readonly phase: typeof SignInPhase.Finished; readonly terminalId: string }
  | { readonly phase: typeof SignInPhase.Failed; readonly message: string };

export const SignInEventKind = { Click: "click", Opened: "opened", Failed: "failed", Exited: "exited", AvailabilityChanged: "availability_changed", Dismissed: "dismissed" } as const;
export type SignInEventKind = (typeof SignInEventKind)[keyof typeof SignInEventKind];

export type SignInEvent =
  | { readonly kind: typeof SignInEventKind.Click }
  | { readonly kind: typeof SignInEventKind.Opened; readonly terminalId: string }
  | { readonly kind: typeof SignInEventKind.Failed; readonly message: string }
  | { readonly kind: typeof SignInEventKind.Exited }
  | { readonly kind: typeof SignInEventKind.AvailabilityChanged }
  | { readonly kind: typeof SignInEventKind.Dismissed };

export const SIGN_IN_IDLE: SignInState = { phase: SignInPhase.Idle };

export const canStartTerminal = (state: SignInState): boolean => state.phase === SignInPhase.Idle || state.phase === SignInPhase.Finished || state.phase === SignInPhase.Failed;

export function signInReducer(state: SignInState, event: SignInEvent): SignInState {
  switch (event.kind) {
    case SignInEventKind.Click:
      return canStartTerminal(state) ? { phase: SignInPhase.Opening } : state;
    case SignInEventKind.Exited:
      return state.phase === SignInPhase.Waiting ? { phase: SignInPhase.Finished, terminalId: state.terminalId } : state;
    case SignInEventKind.Opened:
      return state.phase === SignInPhase.Opening ? { phase: SignInPhase.Waiting, terminalId: event.terminalId } : state;
    case SignInEventKind.Failed:
      return state.phase === SignInPhase.Opening ? { phase: SignInPhase.Failed, message: event.message } : state;
    case SignInEventKind.AvailabilityChanged:
      return state.phase === SignInPhase.Opening || state.phase === SignInPhase.Waiting || state.phase === SignInPhase.Finished ? SIGN_IN_IDLE : state;
    case SignInEventKind.Dismissed:
      return state.phase === SignInPhase.Waiting || state.phase === SignInPhase.Finished || state.phase === SignInPhase.Failed ? SIGN_IN_IDLE : state;
  }
}

export function signInButton(state: SignInState): { readonly label: string; readonly disabled: boolean } {
  switch (state.phase) {
    case SignInPhase.Opening: return { label: "Opening...", disabled: true };
    case SignInPhase.Waiting: return { label: "Waiting for sign in...", disabled: true };
    case SignInPhase.Failed: return { label: "Try again", disabled: false };
    default: return { label: "Sign in", disabled: false };
  }
}

export function installButton(state: SignInState, update = false): { readonly label: string; readonly disabled: boolean } {
  switch (state.phase) {
    case SignInPhase.Opening: return { label: "Opening...", disabled: true };
    case SignInPhase.Waiting: return { label: update ? "Updating..." : "Installing...", disabled: true };
    case SignInPhase.Failed: return { label: "Try again", disabled: false };
    default: return { label: update ? "Update" : "Install", disabled: false };
  }
}
