import type { ComponentType, ReactNode } from "react";

export type UiHostObject = {
  readonly contract: number;
  readonly react: unknown;
  readonly jsxRuntime: unknown;
  readonly ui: Readonly<Record<string, unknown>>;
  readonly api?: unknown;
};

export type ScopedClient = { readonly [namespace: string]: { readonly [method: string]: (...args: never[]) => unknown } | ((...args: never[]) => unknown) };

export type PluginStore = {
  get(key: string): string | null;
  set(key: string, value: string): void;
  remove(key: string): void;
};

export type UiComposerAttachment = { readonly name: string; readonly size: number };

export type UiComposerApi = {
  readonly sessionId: string | null;
  readonly projectId: string | null;
  send(text: string, options?: { readonly files?: readonly File[] }): Promise<void>;
  readonly draft: string;
  setDraft(text: string): void;
  readonly busy: boolean;
  stop(): void;
  readonly model: { readonly id: string | null; readonly label: string | null };
  readonly attachments: readonly UiComposerAttachment[];
  addAttachments(): Promise<void>;
  removeAttachment(index: number): void;
};

export type UiChatItem = {
  readonly kind: "user" | "assistant" | "tool" | "error";
  readonly id: string;
  readonly text: string;
};

export type UiChatApi = {
  readonly items: readonly UiChatItem[];
  openSession(id: string): void;
  back(): void;
};

export type UiPaneApi = {
  readonly id: string;
  readonly kind?: string;
  readonly sessionId?: string;
  readonly projectId?: string;
  readonly activeSessionId?: string;
  readonly terminalId?: string;
  readonly url?: string;
  setUrl(url: string): void;
  openAtTurn?(sessionId: string, turnId: string): void;
  readonly state: { get(): unknown; set(value: unknown): void };
  setTitle(text: string): void;
  close(): void;
  open?(options: { readonly entry: string; readonly placement?: string }): void;
};

export type UiPluginApi = {
  readonly composer?: UiComposerApi;
  readonly chat?: UiChatApi;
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

import { defineUiModule as defineFactory } from "./Factory";
export const defineUiModule = defineFactory;

function host(): UiHostObject {
  const found = (globalThis as { __AGENT_HARNESS_UI__?: UiHostObject }).__AGENT_HARNESS_UI__;
  if (!found) {
    throw new Error("@agent-harness/ui-sdk was used outside the host: __AGENT_HARNESS_UI__ is not installed");
  }
  return found;
}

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
