import { isAgentError } from "@agent-harness/client-sdk";
import type { AgentClient } from "@agent-harness/client-sdk";

import type { PanePlacement } from "@agent-harness/protocol/PanePlacement";

import { PaneKind } from "../layout/Constants";
import { focusPane, openTerminalPane, sessionOfFocusedPane, terminalPaneId } from "../layout/Layout";
import type { LayoutDoc } from "../layout/Layout";
import { placePane } from "../layout/Placement";
import { getLayout, updateLayout } from "../layout/LayoutStore";
import { dockScope } from "../layout/useDockKeys";
import { DEFAULT_COLS, DEFAULT_ROWS, TERMINAL_NOT_FOUND } from "./Constants";
import { errorCode } from "./TerminalStream";

export async function openTerminal(client: AgentClient, options: { readonly here: boolean }): Promise<string | null> {
  const scope = dockScope();
  if (scope === null) {
    return null;
  }
  const sessionId = options.here ? sessionOfFocusedPane(getLayout(scope)) : null;
  try {
    const terminal = await client.terminals.create({ cols: DEFAULT_COLS, rows: DEFAULT_ROWS, ...(sessionId === null ? {} : { sessionId }) });
    updateLayout(scope, (doc) => openTerminalPane(doc, terminal.id, { cwd: terminal.cwd, title: terminal.title }));
    return null;
  } catch (error) {
    return isAgentError(error) ? error.message : "The terminal could not be opened";
  }
}

export function showTerminalInDoc(doc: LayoutDoc, terminalId: string, fields: { readonly cwd: string; readonly title: string }, placement: PanePlacement | null = null): LayoutDoc {
  if (doc.panes[terminalPaneId(terminalId)] !== undefined) {
    return focusPane(doc, terminalPaneId(terminalId));
  }
  return placement === null
    ? openTerminalPane(doc, terminalId, fields)
    : placePane(doc, terminalPaneId(terminalId), { kind: PaneKind.Terminal, terminalId, cwd: fields.cwd, title: fields.title }, placement);
}

export type ShowResult = { readonly kind: "shown" } | { readonly kind: "closed" } | { readonly kind: "no_dock" } | { readonly kind: "failed"; readonly message: string };

export async function showTerminal(client: AgentClient, terminalId: string, placement: PanePlacement | null = null): Promise<ShowResult> {
  const scope = dockScope();
  if (scope === null) {
    return { kind: "no_dock" };
  }
  try {
    const terminal = await client.terminals.get({ id: terminalId });
    updateLayout(scope, (doc) => showTerminalInDoc(doc, terminalId, { cwd: terminal.cwd, title: terminal.title }, placement));
    return { kind: "shown" };
  } catch (error) {
    if (errorCode(error) === TERMINAL_NOT_FOUND) {
      return { kind: "closed" };
    }
    return { kind: "failed", message: isAgentError(error) ? error.message : "The terminal could not be shown" };
  }
}
