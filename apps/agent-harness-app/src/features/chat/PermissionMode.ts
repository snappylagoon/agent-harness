// The permission mode of the composer: how a person answers every approval of a session (a tool, a folder, an MCP server) with one choice.
//
//   ask            a read runs; anything that changes something asks first (the engine's `manual` mode)
//   accept_edits   writing, editing and moving files in the session folder run unasked, by the file tools and by commands alike; everything else asks
//   approve_for_me a small model call decides each request: it lets a safe one through and asks about the rest (the engine's `auto` mode)
//   full_access    nothing asks (the engine's `bypass_permissions` mode), the file tools in every folder and MCP servers included
//
// The choice is the session's own `agent.permissions` (`mode` and `allow`), so the engine, the CLI and every client see it. The last choice is also kept
// by the app, so a new session starts with it and the folder form offers the access that goes with it.

export const PermissionChoice = { Ask: "ask", AcceptEdits: "accept_edits", ApproveForMe: "approve_for_me", FullAccess: "full_access" } as const;
export type PermissionChoice = (typeof PermissionChoice)[keyof typeof PermissionChoice];

export const PERMISSION_ORDER: readonly PermissionChoice[] = [PermissionChoice.Ask, PermissionChoice.AcceptEdits, PermissionChoice.ApproveForMe, PermissionChoice.FullAccess];

export const PERMISSION_LABEL: Readonly<Record<PermissionChoice, string>> = {
  ask: "Ask for approval",
  accept_edits: "Accept edits",
  approve_for_me: "Approve for me",
  full_access: "Full access",
};

export const PERMISSION_ABOUT: Readonly<Record<PermissionChoice, string>> = {
  ask: "A tool that changes something asks first.",
  accept_edits: "Files are written, edited and moved in the session folder without asking, including by commands. Everything else asks.",
  approve_for_me: "A model checks each request: a safe one runs, the rest ask you.",
  full_access: "Nothing asks. The agent can change anything it can reach.",
};

/** The file tools "Accept edits" lets through (they only ever reach the session's folder and the folders a person gave). */
export const EDIT_TOOLS: readonly string[] = ["write_file", "edit_file", "move_file"];

/** The allow entry that lets a command whose every write stays in the session folder run unasked. Its engine home is `BASH_INSIDE_FOLDER` in `packages/agent/src/tools/ShellWrites.ts` (the app does not import the agent package). */
export const BASH_INSIDE_FOLDER = "bash:inside_folder";

type Mode = "manual" | "auto" | "bypass_permissions";

/** The `agent.permissions` a choice writes: both keys always, so a later choice replaces the earlier one's allow list. */
export function permissionsOf(choice: PermissionChoice): { readonly mode: Mode; readonly allow: readonly string[] } {
  switch (choice) {
    case PermissionChoice.AcceptEdits:
      return { mode: "manual", allow: [...EDIT_TOOLS, BASH_INSIDE_FOLDER] };
    case PermissionChoice.ApproveForMe:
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

/** The choice an effective settings document stands for (an unset or unknown mode is the strictest, `ask`). */
export function choiceOfConfig(effective: unknown): PermissionChoice {
  const permissions = record(record(record(effective)?.["agent"])?.["permissions"]);
  const mode = permissions?.["mode"];
  if (mode === "bypass_permissions" || mode === "autonomous" || permissions?.["autonomous"] === true) {
    return PermissionChoice.FullAccess;
  }
  if (mode === "auto") {
    return PermissionChoice.ApproveForMe;
  }
  // the edit tools alone count too: a session saved before the bash token still reads as Accept edits
  const allow = permissions?.["allow"];
  return Array.isArray(allow) && EDIT_TOOLS.every((name) => allow.includes(name)) ? PermissionChoice.AcceptEdits : PermissionChoice.Ask;
}

// ---- the app's remembered choice

const KEY = "agent-harness.permission-mode";
const KNOWN: ReadonlySet<string> = new Set(PERMISSION_ORDER);

/** Where the choice is kept: the page's `localStorage`, or another store (a test's). */
export type ChoiceStore = Pick<Storage, "getItem" | "setItem">;

/** The last choice, `ask` when none was made or the store cannot be read (a private window, blocked site data). */
export function loadPermissionChoice(store?: ChoiceStore): PermissionChoice {
  try {
    // read inside the try: a blocked store throws when it is looked up, not only when it is used
    const stored = (store ?? globalThis.localStorage).getItem(KEY);
    return stored !== null && KNOWN.has(stored) ? (stored as PermissionChoice) : PermissionChoice.Ask;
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
