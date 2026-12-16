import { isAgentError } from "@agent-harness/client-sdk";
import type { AgentClient } from "@agent-harness/client-sdk";

import { DEFAULT_COLS, DEFAULT_ROWS } from "../terminal/Constants";
import { encodeBase64 } from "../terminal/Base64";
import { openTerminalPane } from "../layout/Layout";
import { updateLayout } from "../layout/LayoutStore";
import { dockScope } from "../layout/useDockKeys";
import type { SetupRun } from "./WorkspaceSetup";

/** The Enter key of a terminal: a carriage return, as the terminal screen sends it. */
const ENTER = "\r";

export const RunSetupKind = {
  Ran: "ran",
  NoDock: "no_dock",
  Failed: "failed",
} as const;
export type RunSetupKind = (typeof RunSetupKind)[keyof typeof RunSetupKind];

export type RunSetupResult =
  | { readonly kind: typeof RunSetupKind.Ran; readonly terminalId: string }
  | { readonly kind: typeof RunSetupKind.NoDock }
  | { readonly kind: typeof RunSetupKind.Failed; readonly message: string };

/**
 * Run one approved setup command in a terminal pane: `terminals.create` in the worktree folder, a pane for it, then the command typed ONCE.
 * The caller gives only commands the plan (`setupRuns`) allows. Without a dock on screen nothing happens.
 */
export async function runSetupInTerminal(client: AgentClient, projectId: string, run: SetupRun): Promise<RunSetupResult> {
  const scope = dockScope();
  if (scope === null) return { kind: RunSetupKind.NoDock };
  const title = `Setup: ${run.repo}`;
  try {
    const terminal = await client.terminals.create({ cols: DEFAULT_COLS, rows: DEFAULT_ROWS, cwd: run.cwd, projectId, title });
    updateLayout(scope, (doc) => openTerminalPane(doc, terminal.id, { cwd: terminal.cwd, title: terminal.title }));
    await client.terminals.input({ id: terminal.id, dataB64: encodeBase64(`${run.command}${ENTER}`) });
    return { kind: RunSetupKind.Ran, terminalId: terminal.id };
  } catch (error) {
    return { kind: RunSetupKind.Failed, message: isAgentError(error) ? error.message : "The setup could not be started" };
  }
}
