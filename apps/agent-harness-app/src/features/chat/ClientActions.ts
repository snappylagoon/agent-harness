import { notifyInfo } from "../../lib/Toast";
import { NEW_SESSION_PATH, SESSIONS_ALL_ROUTE, SESSION_ROUTE } from "../../screens/sessions/paths";
import { MEMORY_ROUTE } from "../../screens/memory/paths";
import { TRACE_ROUTE } from "../../screens/traces/paths";
import { pathFor } from "../../router/Router";
import { isThemeChoice } from "../theme/Theme";
import type { ThemeChoice } from "../theme/Theme";
import { withQuery } from "../../lib/Hash";
import { ClientActionId, isClientActionId } from "./ActionIds";
import type { ComposerModalKind } from "./ComposerModals";

// What a `client` command asks of the app (docs/COMMANDS.md, "What a client command asks of the app"). The engine hands back an id
// (`client_action`) and the parsed arguments; the table below maps every id to one small act, written on the capabilities the screen gives
// (`ActionEnv`), so each is a line over an existing function. The ids are listed here because the app cannot import the engine's package;
// tests/app/ClientActions.test.ts fails when the engine has an id this table does not. The list of ids itself is ./ActionIds.ts: the one list, from
// which the subset a manifest may name is derived.

export { ClientActionId, MANIFEST_ACTIONS, isClientActionId, isManifestAction } from "./ActionIds";

/** The submenus of the "+" menu a command can open. */
export type PlusSub = "skills" | "commands";

/** The two screens that take a tab (and a setting key) from the address: Settings. */
export const SETTINGS_PATH = "/settings";
export const MODELS_PATH = "/models";
export const SEARCH_PATH = "/search";

/** What the screen lets a command do. Anything a screen cannot do (the landing has no queue) is left out and the act says so in a toast. */
export type ActionEnv = {
  readonly sessionId: string | null;
  /** The last turn of the shown branch, for the trace. */
  readonly lastTurnId: string | null;
  readonly go: (path: string) => void;
  readonly focusComposer: () => void;
  readonly openQueue?: () => void;
  readonly openContext?: () => void;
  readonly openSettings?: () => void;
  readonly openAttachments?: () => void;
  readonly testChatMessages?: () => void;
  readonly editLastMessage?: () => void;
  readonly attachFiles: () => void;
  readonly openPlus: (sub: PlusSub) => void;
  /** Open one of the composer's modals (`ComposerModals`) over the chat. */
  readonly openModal: (kind: ComposerModalKind) => void;
  readonly showHelp: (search: string) => void;
  readonly setTheme: (choice: ThemeChoice) => void;
  readonly nextTheme: () => void;
  readonly toggleSidebar: () => void;
  readonly version: string;
  /** The session's working folder, or null when there is none yet. */
  readonly workspace: () => Promise<string | null>;
  /** Show the folder in the file manager; false when this build cannot (then the path is shown). */
  readonly showFolder: (path: string) => Promise<boolean>;
  readonly copy: (text: string) => void;
};

/** The sub-agents menu is built by the chat screen's graph (a later phase): it registers here, and until then the command says so. */
let delegatesMenu: (() => void) | null = null;
export function registerDelegatesMenu(open: () => void): () => void {
  delegatesMenu = open;
  return () => {
    if (delegatesMenu === open) {
      delegatesMenu = null;
    }
  };
}

type Args = Readonly<Record<string, unknown>>;
type Handler = (env: ActionEnv, args: Args) => void | Promise<void>;

// Actions a plugin names (docs/specs/UI_SLOTS.md, "Actions"): `<plugin>/<name>`, kept apart from the engine's ids so `HANDLERS` stays typed
// and exhaustive. An id with no slash is an engine id; a namespaced id nobody registered is said, like an unknown engine id.
const NAMESPACED_ACTION = /^[a-z0-9_-]+\/[a-z0-9_.-]+$/;
const namespacedActions = new Map<string, Handler>();

/** Register a plugin's action under `<plugin>/<name>`. Returns the remover; a bad or taken id is refused with a warning and a remover that does nothing. */
export function registerAction(id: string, handler: Handler): () => void {
  if (!NAMESPACED_ACTION.test(id) || namespacedActions.has(id)) {
    console.warn(`Client action "${id}" refused: it is not a free <plugin>/<name> id`);
    return () => {};
  }
  namespacedActions.set(id, handler);
  return () => {
    if (namespacedActions.get(id) === handler) {
      namespacedActions.delete(id);
    }
  };
}

const text = (args: Args, name: string): string => {
  const value = args[name];
  return typeof value === "string" ? value : "";
};

const unavailable = (what: string): void => notifyInfo(`${what} is not available here.`);
const need = (env: ActionEnv): string | null => env.sessionId;

/** The route of a session's page, or the list of sessions. */
const sessionPath = (id: string): string => pathFor(SESSION_ROUTE, { id });

export const HANDLERS: Readonly<Record<ClientActionId, Handler>> = {
  new_session: (env) => {
    env.go(NEW_SESSION_PATH);
    env.focusComposer();
  },
  open_session: (env, args) => env.go(text(args, "session") === "" ? SESSIONS_ALL_ROUTE : sessionPath(text(args, "session"))),
  edit_last_message: (env) => (env.editLastMessage === undefined ? unavailable("Editing the last message") : env.editLastMessage()),
  open_queue: (env) => (env.openQueue === undefined ? unavailable("The queue") : env.openQueue()),
  open_context: (env) => (env.openContext === undefined ? unavailable("The context meter") : env.openContext()),
  open_cost: (env) => env.go(withQuery(MODELS_PATH, { session: need(env) })),
  open_usage: (env) => env.go(withQuery(MODELS_PATH, { session: need(env) })),
  open_settings: (env) => (env.openSettings === undefined ? unavailable("The session settings") : env.openSettings()),
  open_memory: (env) => env.go(withQuery(MEMORY_ROUTE, { session: need(env) })),
  open_labels: (env) => env.go(withQuery(MEMORY_ROUTE, { session: need(env) })),
  attach_files: (env) => env.attachFiles(),
  open_files: (env) => (env.openAttachments === undefined ? unavailable("The attachments") : env.openAttachments()),
  open_workspace: async (env) => {
    const path = await env.workspace();
    if (path === null) {
      notifyInfo("This session has no working folder yet.");
    } else if (!(await env.showFolder(path))) {
      env.copy(path);
      notifyInfo("Working folder copied", path);
    }
  },
  open_delegates: () => (delegatesMenu === null ? notifyInfo("Sub-agents menu not available yet") : delegatesMenu()),
  open_skills: (env) => env.openPlus("skills"),
  open_tools: (env) => env.openModal("tools"),
  open_plugins: (env) => env.openModal("plugins"),
  open_trace: (env) => {
    const sessionId = need(env);
    if (sessionId === null || env.lastTurnId === null) {
      notifyInfo("There is no turn to trace yet.");
    } else {
      env.go(pathFor(TRACE_ROUTE, { sessionId, turnId: env.lastTurnId }));
    }
  },
  open_doctor: (env) => env.go(withQuery(SETTINGS_PATH, { tab: "doctor" })),
  explain_setting: (env, args) => env.go(withQuery(SETTINGS_PATH, { tab: "explain", key: text(args, "key") === "" ? null : text(args, "key") })),
  show_help: (env, args) => env.showHelp(text(args, "name")),
  set_theme: (env, args) => {
    const mode = text(args, "mode");
    if (isThemeChoice(mode)) {
      env.setTheme(mode);
    } else {
      env.nextTheme();
    }
  },
  toggle_sidebar: (env) => env.toggleSidebar(),
  test_chat_messages: (env) => env.testChatMessages === undefined ? unavailable("Test chat messages") : env.testChatMessages(),
  show_version: (env) => notifyInfo(`Agent Harness ${env.version}`),
  open_search: (env, args) => env.go(withQuery(SEARCH_PATH, { q: text(args, "query") === "" ? null : text(args, "query") })),
};

/** Do what the engine asked. An id this app does not know (a newer engine) is said, not guessed. */
export async function performClientAction(id: string, args: Args, env: ActionEnv): Promise<void> {
  if (!isClientActionId(id)) {
    const registered = namespacedActions.get(id);
    if (registered !== undefined) {
      await registered(env, args);
      return;
    }
    notifyInfo(`This version of the app cannot do "${id}" yet.`);
    return;
  }
  await HANDLERS[id](env, args);
}
