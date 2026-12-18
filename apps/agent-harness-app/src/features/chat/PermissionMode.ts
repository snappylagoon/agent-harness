// The permission mode of the composer: how a person answers every approval of a session (a tool, a folder, an MCP server) with one choice.
//
//   ask         a read runs; anything that changes something asks first (the engine's `manual` mode)
//   auto_decide a small model call assesses each request: it lets a safe one through and asks about the rest (the engine's `auto` mode)
//   full_access nothing asks (the engine's `bypass_permissions` mode), the file tools in every folder and MCP servers included
//
// The choice is the session's own `agent.permissions` (`mode` and `allow`), so the engine, the CLI and every client see it. The last choice is also kept
// by the app, so a new session starts with it and the folder form offers the access that goes with it.
//
// The engine's wire values are unchanged: `manual`, `auto`, `bypass_permissions`, and its `allow` rules (`file_write`, `bash:inside_folder`, ...) still work
// for a session that holds them (an older client, the CLI, a settings file). The app no longer offers or writes the retired "Accept edits" mode.

import { HandIcon, ShieldAlertIcon, ShieldCheckIcon } from "lucide-react";
import type { ComponentType } from "react";

export const PermissionChoice = { Ask: "ask", AutoDecide: "auto_decide", FullAccess: "full_access" } as const;
export type PermissionChoice = (typeof PermissionChoice)[keyof typeof PermissionChoice];

export interface PermissionModeEntry {
  readonly id: PermissionChoice;
  readonly label: string;
  readonly tooltip: string;
  readonly icon: ComponentType<{ className?: string }>;
}

/** The one table of the modes, in menu order: the menu, the trigger and the tests read their names, tooltips and icons here. */
export const PERMISSION_MODES: readonly PermissionModeEntry[] = [
  { id: PermissionChoice.Ask, label: "Always ask", tooltip: "Actions that change something ask before running", icon: HandIcon },
  { id: PermissionChoice.AutoDecide, label: "Auto decide", tooltip: "A model checks and assesses actions that change something. Safe ones run, the rest ask you", icon: ShieldCheckIcon },
  { id: PermissionChoice.FullAccess, label: "Full access", tooltip: "All actions run without asking", icon: ShieldAlertIcon },
];

/** The mode in effect when nothing is stored: the strictest. The menu marks it as the default. */
export const DEFAULT_PERMISSION: PermissionChoice = PermissionChoice.Ask;

export const PERMISSION_ORDER: readonly PermissionChoice[] = PERMISSION_MODES.map((mode) => mode.id);

export const permissionModeOf = (choice: PermissionChoice): PermissionModeEntry => PERMISSION_MODES.find((mode) => mode.id === choice) ?? (PERMISSION_MODES[0] as PermissionModeEntry);

type Mode = "manual" | "auto" | "bypass_permissions";

/** The `agent.permissions` a choice writes: both keys always, so a later choice replaces the earlier one's allow list. */
export function permissionsOf(choice: PermissionChoice): { readonly mode: Mode; readonly allow: readonly string[] } {
  switch (choice) {
    case PermissionChoice.AutoDecide:
      return { mode: "auto", allow: [] };
    case PermissionChoice.FullAccess:
      return { mode: "bypass_permissions", allow: [] };
    default:
      return { mode: "manual", allow: [] };
  }
}

/** The settings layer a choice makes: what `sessions.settings.update` merges over the session's own. */
export const configOf = (choice: PermissionChoice): { readonly agent: { readonly permissions: ReturnType<typeof permissionsOf> } } => ({ agent: { permissions: permissionsOf(choice) } });

const record = (value: unknown): Record<string, unknown> | null => (value !== null && typeof value === "object" && !Array.isArray(value) ? (value as Record<string, unknown>) : null);

/** The choice an effective settings document stands for (an unset or unknown mode is the strictest, `ask`; a session saved under the retired "Accept edits", `manual` with edit-tool allow rules, reads as `ask` too). */
export function choiceOfConfig(effective: unknown): PermissionChoice {
  const permissions = record(record(record(effective)?.["agent"])?.["permissions"]);
  const mode = permissions?.["mode"];
  if (mode === "bypass_permissions" || mode === "autonomous" || permissions?.["autonomous"] === true) {
    return PermissionChoice.FullAccess;
  }
  return mode === "auto" ? PermissionChoice.AutoDecide : PermissionChoice.Ask;
}

// ---- the app's remembered choice

const KEY = "agent-harness.permission-mode";
const KNOWN: ReadonlySet<string> = new Set(PERMISSION_ORDER);

/**
 * What an older app stored, read as today's mode. `accept_edits` becomes `ask`, the safer neighbour (it let file edits run unasked; nothing is widened
 * silently). `approve_for_me` is the model-assessed mode, now `auto_decide`.
 */
export const LEGACY_CHOICE: Readonly<Record<string, PermissionChoice>> = { accept_edits: PermissionChoice.Ask, approve_for_me: PermissionChoice.AutoDecide };

/** A stored value as a mode: a current id as itself, an old one through `LEGACY_CHOICE`, anything else the default, `ask`. */
export const migrateChoice = (stored: string | null): PermissionChoice => {
  if (stored === null) {
    return PermissionChoice.Ask;
  }
  return KNOWN.has(stored) ? (stored as PermissionChoice) : (LEGACY_CHOICE[stored] ?? PermissionChoice.Ask);
};

/** Where the choice is kept: the page's `localStorage`, or another store (a test's). */
export type ChoiceStore = Pick<Storage, "getItem" | "setItem">;

/** The last choice, migrated from an older app's value, `ask` when none was made or the store cannot be read (a private window, blocked site data). */
export function loadPermissionChoice(store?: ChoiceStore): PermissionChoice {
  try {
    // read inside the try: a blocked store throws when it is looked up, not only when it is used
    return migrateChoice((store ?? globalThis.localStorage).getItem(KEY));
  } catch {
    return PermissionChoice.Ask;
  }
}

export function savePermissionChoice(choice: PermissionChoice, store?: ChoiceStore): void {
  try {
    (store ?? globalThis.localStorage).setItem(KEY, choice);
  } catch {
    // not kept: the next session starts with `ask`
  }
}

/** The access a folder is offered with in the add form: `full` when the person works in full access, else `ask`. */
export const folderAccessFor = (choice: PermissionChoice): "ask" | "full" => (choice === PermissionChoice.FullAccess ? "full" : "ask");
