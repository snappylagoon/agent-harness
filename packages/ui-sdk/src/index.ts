import type { ComponentType, ReactNode } from "react";

/** The host object the app installs before any plugin entry renders (`modules/HostObject.ts` in the app). */
export type UiHostObject = {
  readonly contract: number;
  readonly react: unknown;
  readonly jsxRuntime: unknown;
  readonly ui: Readonly<Record<string, unknown>>;
  readonly api?: unknown;
};

/**
 * The client of a module: namespaces of functions that mirror the app's client (`api.client.sessions.list({})`). Only the methods whose scope the
 * manifest lists in `requires.scope` (plus the open ones, `public` and `*`) work; any other throws an error that names the scope to add. The token and
 * the transport are not reachable from it.
 */
export type ScopedClient = { readonly [namespace: string]: { readonly [method: string]: (...args: never[]) => unknown } | ((...args: never[]) => unknown) };

/** Per-plugin storage; the host prefixes every key with `ui_plugin.<id>.`. */
export type PluginStore = {
  get(key: string): string | null;
  set(key: string, value: string): void;
  remove(key: string): void;
};

/** One file waiting in the composer. */
export type UiComposerAttachment = { readonly name: string; readonly size: number };

/**
 * The composer host API (contract 6). `api.composer` exists ONLY for a module in the slot `chat.composer`, and only on a host of contract 6 or
 * higher: elsewhere, and on an older host, it is `undefined`, so a module checks it before use. The draft, the busy flag and the attachments live in
 * the host (keyed by session), not in the plugin: they survive a plugin that is disabled or crashes, and the built-in composer picks them up. The
 * host re-renders the module when any of them change, so plain reads are enough (no subscription).
 *
 * It has NO member that answers an approval or a question: those stay with the built-in surface, whatever a plugin does.
 */
export type UiComposerApi = {
  readonly sessionId: string | null;
  readonly projectId: string | null;
  /** Sends like the built-in composer does; while a turn runs the message queues behind it. */
  send(text: string, options?: { readonly files?: readonly File[] }): Promise<void>;
  readonly draft: string;
  setDraft(text: string): void;
  readonly busy: boolean;
  stop(): void;
  /** The model the session will use, read only. */
  readonly model: { readonly id: string | null; readonly label: string | null };
  readonly attachments: readonly UiComposerAttachment[];
  /** Opens the host's file picker. */
  addAttachments(): Promise<void>;
  removeAttachment(index: number): void;
};

/** One line of the open conversation, as a module may read it. */
export type UiChatItem = {
  readonly kind: "user" | "assistant" | "tool" | "error";
  readonly id: string;
  readonly text: string;
};

/**
 * The chat host API (contract 6), for a module of any slot on a host of contract 6 or higher (`undefined` below it). It reads the open conversation
 * and moves between sessions. Like `UiComposerApi` it cannot answer an approval or a question.
 */
export type UiChatApi = {
  readonly items: readonly UiChatItem[];
  openSession(id: string): void;
  back(): void;
};

/**
 * The pane host API (contract 7, extended in 8), for a module in the slot `app.pane` only. A pane that sets `replaces` (contract 8) is drawn in place of the
 * built-in pane kind it names (`chat`, `terminal`, `browser` or `tasks`), for new panes and for panes restored from a saved layout; it gets the pane's own
 * session, terminal id and address, and the built-in comes back (with the same state) when the plugin is off, in safe mode, or crashes repeatedly.
 */
export type UiPaneApi = {
  readonly id: string;
  /** The pane kind in the layout: `chat`, `tasks`, `terminal`, `browser` or `plugin`. */
  readonly kind?: string;
  /** The session of a `chat` or `tasks` pane (absent for the others). */
  readonly sessionId?: string;
  /** The project id of the pane's workspace scope when inside a project layout. */
  readonly projectId?: string | null;
  /** The currently focused chat session id in the same workspace, if any. */
  readonly activeSessionId?: string | null;
  /** The terminal of a `terminal` pane. */
  readonly terminalId?: string;
  /** The address of a `browser` pane. */
  readonly url?: string;
  /** Sets the address of a `browser` pane (no effect for another kind). */
  setUrl(url: string): void;
  /** Navigate to a specific turn in a chat session (add-only host contract). */
  openAtTurn?(sessionId: string, turnId: string): void;
  /** JSON kept per entry, at most 64000 characters. */
  readonly state: { get(): unknown; set(value: unknown): void };
  setTitle(text: string): void;
  close(): void;
  /**
   * Opens a pane of one of this plugin's own `app.pane` entries (`entry`: its id in the manifest) against this pane. `placement` is `beside` (default, to the
   * right), `below`, `tab` (a tab of this pane's group) or `new_group`; an unknown entry or placement is ignored. Add-only inside contract 8: a host built
   * before it has no `open`, so call it as `api.pane.open?.(...)`.
   */
  open?(options: { readonly entry: string; readonly placement?: string }): void;
};

/** What the host gives a module's factory. */
export type UiPluginApi = {
  /** The composer host API: only in the slot `chat.composer`, only from contract 6; otherwise `undefined`. */
  readonly composer?: UiComposerApi;
  /** The chat host API: from contract 6; otherwise `undefined`. */
  readonly chat?: UiChatApi;
  /** The pane host API: only in the slot `app.pane`, only from contract 7; otherwise `undefined`. */
  readonly pane?: UiPaneApi;
  readonly contract: number;
  readonly client: ScopedClient;
  navigate(to: string): void;
  toast(message: string, kind?: "info" | "error"): void;
  readonly theme: { readonly mode: "light" | "dark" };
  readonly store: PluginStore;
};

export type UiModuleProps = { readonly api: UiPluginApi };

export type UiModuleFactory = (api: UiPluginApi) => ReactNode | ComponentType;

/** Identity helper: types the default export of a module. */
export const defineUiModule = (factory: UiModuleFactory): UiModuleFactory => factory;

function host(): UiHostObject {
  const found = (globalThis as { __AGENT_HARNESS_UI__?: UiHostObject }).__AGENT_HARNESS_UI__;
  if (!found) {
    throw new Error("@agent-harness/ui-sdk was used outside the host: __AGENT_HARNESS_UI__ is not installed");
  }
  return found;
}

/** One loose type for every component: the SDK must not depend on the app, so it cannot derive each component's own props. */
export type UiComponent = ComponentType<Record<string, unknown> & { children?: ReactNode; className?: string }>;

const ui = (name: string): UiComponent => host().ui[name] as UiComponent;

export const Button: UiComponent = ui("Button");
export const Badge: UiComponent = ui("Badge");
export const Card: UiComponent = ui("Card");
export const CardHeader: UiComponent = ui("CardHeader");
export const CardTitle: UiComponent = ui("CardTitle");
export const CardDescription: UiComponent = ui("CardDescription");
export const CardContent: UiComponent = ui("CardContent");
export const CardFooter: UiComponent = ui("CardFooter");
export const Input: UiComponent = ui("Input");
export const Label: UiComponent = ui("Label");
export const Textarea: UiComponent = ui("Textarea");
export const Switch: UiComponent = ui("Switch");
export const Checkbox: UiComponent = ui("Checkbox");
export const Select: UiComponent = ui("Select");
export const SelectContent: UiComponent = ui("SelectContent");
export const SelectGroup: UiComponent = ui("SelectGroup");
export const SelectItem: UiComponent = ui("SelectItem");
export const SelectLabel: UiComponent = ui("SelectLabel");
export const SelectTrigger: UiComponent = ui("SelectTrigger");
export const SelectValue: UiComponent = ui("SelectValue");
export const Tabs: UiComponent = ui("Tabs");
export const TabsList: UiComponent = ui("TabsList");
export const TabsTrigger: UiComponent = ui("TabsTrigger");
export const TabsContent: UiComponent = ui("TabsContent");
export const Alert: UiComponent = ui("Alert");
export const AlertTitle: UiComponent = ui("AlertTitle");
export const AlertDescription: UiComponent = ui("AlertDescription");
export const Separator: UiComponent = ui("Separator");
export const Skeleton: UiComponent = ui("Skeleton");
export const Spinner: UiComponent = ui("Spinner");
export const ScrollArea: UiComponent = ui("ScrollArea");
export const Tooltip: UiComponent = ui("Tooltip");
export const TooltipTrigger: UiComponent = ui("TooltipTrigger");
export const TooltipContent: UiComponent = ui("TooltipContent");
export const TooltipProvider: UiComponent = ui("TooltipProvider");
export const Dialog: UiComponent = ui("Dialog");
export const DialogTrigger: UiComponent = ui("DialogTrigger");
export const DialogContent: UiComponent = ui("DialogContent");
export const DialogHeader: UiComponent = ui("DialogHeader");
export const DialogFooter: UiComponent = ui("DialogFooter");
export const DialogTitle: UiComponent = ui("DialogTitle");
export const DialogDescription: UiComponent = ui("DialogDescription");
export const DialogClose: UiComponent = ui("DialogClose");
export const DropdownMenu: UiComponent = ui("DropdownMenu");
export const DropdownMenuTrigger: UiComponent = ui("DropdownMenuTrigger");
export const DropdownMenuContent: UiComponent = ui("DropdownMenuContent");
export const DropdownMenuItem: UiComponent = ui("DropdownMenuItem");
export const DropdownMenuLabel: UiComponent = ui("DropdownMenuLabel");
export const DropdownMenuSeparator: UiComponent = ui("DropdownMenuSeparator");
export const Table: UiComponent = ui("Table");
export const TableHeader: UiComponent = ui("TableHeader");
export const TableBody: UiComponent = ui("TableBody");
export const TableFooter: UiComponent = ui("TableFooter");
export const TableHead: UiComponent = ui("TableHead");
export const TableRow: UiComponent = ui("TableRow");
export const TableCell: UiComponent = ui("TableCell");
export const TableCaption: UiComponent = ui("TableCaption");
