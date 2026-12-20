import type { DockviewApi } from "dockview-react";
import { useEffect } from "react";

import { navigate, pathFor } from "../../router/Router";
import { SESSION_ROUTE } from "../../screens/sessions/paths";
import { SessionPlacement, panePath, sessionPaneRequestPath, sessionsGridPath } from "../navigation/Routes";
import { jumpToNextBlocked } from "../attention/useAttention";
import type { LayoutCommand } from "./Constants";
import { Axis, Direction, DockCommand, PaneKind } from "./Constants";
import { KeyHandler, resolveKey } from "./KeyRouting";
import { restoresOnEscape } from "./Keymap";
import type { LayoutDoc, LayoutScope } from "./Layout";
import { closeTab, reopenClosedTab, focusDirection, focusPane, groupsOf, newBrowserPaneId, newChatPaneId, openChangesPane, openPluginPane, sessionOfFocusedPane, sessionPaneOf, splitActive } from "./Layout";
import { isLayoutCommand, layoutResult } from "./LayoutCommands";
import { getLayout, setLayout, updateLayout } from "./LayoutStore";
import { applySavedLayout } from "./SavedLayoutsStore";
import {nativeShellCommands,NativeShellCommandKind} from "../browser/ShellCommands";


export type DockController = { readonly scope: LayoutScope; readonly api: () => DockviewApi | null };

let controller: DockController | null = null;

const dockListeners = new Set<() => void>();

export function onDockChange(listener: () => void): () => void {
  dockListeners.add(listener);
  return () => { dockListeners.delete(listener); };
}

export function setDockController(next: DockController | null): void {
  controller = next;
  for (const listener of [...dockListeners]) listener();
}

export const dockScope = (): LayoutScope | null => controller?.scope ?? null;

export const dockOnScreen = (): boolean => controller !== null;

function split(doc: LayoutDoc, axis: Axis): LayoutDoc {
  const ref = doc.active === null ? undefined : doc.panes[doc.active];
  if (ref?.kind !== PaneKind.Chat || ref.sessionId === undefined) {
    return doc;
  }
  return splitActive(doc, axis, newChatPaneId(doc, ref.sessionId), { kind: PaneKind.Chat, sessionId: ref.sessionId });
}

function focusNext(doc: LayoutDoc): LayoutDoc {
  const shown = groupsOf(doc.dock).flatMap((group) => (group.active === null ? [] : [group.active]));
  const at = doc.active === null ? -1 : shown.indexOf(doc.active);
  const next = shown[(at + 1) % shown.length];
  return next === undefined ? doc : focusPane(doc, next);
}

const DIRECTION_OF = { [DockCommand.FocusLeft]: Direction.Left, [DockCommand.FocusRight]: Direction.Right, [DockCommand.FocusUp]: Direction.Up, [DockCommand.FocusDown]: Direction.Down } as const;

function toggleMaximize(api: DockviewApi | null): void {
  if (api === null) {
    return;
  }
  if (api.hasMaximizedGroup()) {
    api.exitMaximizedGroup();
  } else if (api.activePanel !== undefined) {
    api.maximizeGroup(api.activePanel);
  }
}

const leaveMaximize = (api: () => DockviewApi | null) => (): void => {
  const dock = api();
  if (dock?.hasMaximizedGroup() === true) {
    dock.exitMaximizedGroup();
  }
};

export function commitLayout(scope: LayoutScope, change: (doc: LayoutDoc) => LayoutDoc, exitMaximize: () => void): boolean {
  const current = getLayout(scope);
  const next = change(current);
  if (next === current) {
    return false;
  }
  exitMaximize();
  setLayout(scope, next);
  return true;
}

export function runDockCommand(command: DockCommand | LayoutCommand): void {
  if (controller === null) {
    return;
  }
  const { scope, api } = controller;
  if (isLayoutCommand(command)) {
    commitLayout(scope, (doc) => layoutResult(command, doc), leaveMaximize(api));
    return;
  }
  const apply = (change: (doc: LayoutDoc) => LayoutDoc): void => updateLayout(scope, change);
  switch (command) {
    case DockCommand.SplitRight:
      apply((doc) => split(doc, Axis.Row));
      return;
    case DockCommand.SplitDown:
      apply((doc) => split(doc, Axis.Column));
      return;
    case DockCommand.ClosePane:
      apply((doc) => (doc.active === null ? doc : closeTab(doc, doc.active)));
      return;
    case DockCommand.ReopenClosedTab:
      commitLayout(scope, reopenClosedTab, leaveMaximize(api));
      return;
    case DockCommand.OpenBrowser:
      apply((doc) => splitActive(doc, Axis.Row, newBrowserPaneId(doc), { kind: PaneKind.Browser }));
      return;
    case DockCommand.OpenChanges:
      apply((doc) => openChangesPane(doc, sessionOfFocusedPane(doc) ?? undefined));
      return;
    case DockCommand.FocusNext:
      apply(focusNext);
      return;
    case DockCommand.JumpNextBlocked:
      jumpToNextBlocked();
      return;
    case DockCommand.ShowNeedsYou:
      document.querySelector<HTMLElement>("[data-needs-you-session]")?.focus();
      return;
    case DockCommand.ToggleMaximize:
      toggleMaximize(api());
      return;
    case DockCommand.FocusLeft:
    case DockCommand.FocusRight:
    case DockCommand.FocusUp:
    case DockCommand.FocusDown:
      apply((doc) => focusDirection(doc, DIRECTION_OF[command]));
      return;
    default: {
      const never: never = command;
      throw new Error(`unknown dock command ${String(never)}`);
    }
  }
}

export function applySavedLayoutOnDock(name: string): void {
  if (controller !== null) {
    const { scope, api } = controller;
    commitLayout(scope, (doc) => applySavedLayout(scope, name, doc), leaveMaximize(api));
  }
}

export function openPluginPaneOnDock(entryId: string, title: string): void {
  if (controller !== null) {
    updateLayout(controller.scope, (doc) => openPluginPane(doc, entryId, title));
  }
}

export function openSessionOnDock(sessionId: string): void {
  navigate(pathFor(SESSION_ROUTE, { id: sessionId }));
}

export function openSubAgentOnDock(sessionId: string): void {
  const scope = dockScope();
  const pane = scope === null ? undefined : sessionPaneOf(getLayout(scope), sessionId);
  const path = scope === null ? null : pane === undefined ? sessionPaneRequestPath(scope, [sessionId], SessionPlacement.Tab) : panePath(scope, pane);
  if (path === null) openSessionOnDock(sessionId);
  else navigate(path);
}

export function openSessionsBeside(sessionIds: readonly string[]): void {
  const scope = dockScope();
  const path = (scope === null ? null : sessionPaneRequestPath(scope, sessionIds, SessionPlacement.Right, true)) ?? sessionsGridPath(sessionIds);
  if (path !== null) navigate(path);
}

const isEditable = (element: Element | null): boolean => element instanceof HTMLElement && (element.isContentEditable || ["INPUT", "TEXTAREA", "SELECT"].includes(element.tagName));
const inTerminal = (): boolean => document.activeElement?.closest("[data-pane-kind=terminal]") != null;

export function useDockKeys(): void {
  useEffect(()=>nativeShellCommands.listen(NativeShellCommandKind.Dock,command=>{if(command)runDockCommand(command);}),[]);
  useEffect(() => {
    const onKey = (event: KeyboardEvent): void => {
      if (event.defaultPrevented || event.isComposing) return;
      const api = controller?.api() ?? null;
      if (restoresOnEscape(event, api?.hasMaximizedGroup() === true ? (api.activePanel?.id ?? "") : null)) {
        api?.exitMaximizedGroup();
        return;
      }
      const route = resolveKey(event, { terminalFocused: inTerminal(), dialogOpen: document.querySelector("[role=dialog]") !== null, editableFocused: isEditable(document.activeElement) });
      if (route.handler === KeyHandler.Dock && route.command !== undefined) {
        event.preventDefault();
        runDockCommand(route.command);
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);
}
