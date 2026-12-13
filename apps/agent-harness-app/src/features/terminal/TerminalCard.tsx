import { useEffect, useState } from "react";

import { Button } from "@/components/ui/button";
import { useClient } from "../../client/ClientProvider";
import { dockOnScreen } from "../layout/useDockKeys";
import { TERMINAL_NOT_FOUND, TerminalWords } from "./Constants";
import { showTerminal } from "./OpenTerminal";
import { errorCode } from "./TerminalStream";
import type { OpenedTerminal } from "./OpenedTerminal";

/**
 * The link on the result card of the agent's `terminal_open`: it focuses the terminal's pane (or opens one beside the focused pane). Not drawn without a dock
 * on screen. A terminal the host no longer has shows "Terminal closed", disabled.
 */
export function TerminalCard({ terminal }: { readonly terminal: OpenedTerminal }) {
  const client = useClient();
  const [closed, setClosed] = useState(false);
  const [failure, setFailure] = useState<string | null>(null);
  useEffect(() => {
    let alive = true;
    client.terminals.get({ id: terminal.id }).then(
      () => undefined,
      (error: unknown) => {
        if (alive && errorCode(error) === TERMINAL_NOT_FOUND) {
          setClosed(true);
        }
      },
    );
    return () => {
      alive = false;
    };
  }, [client, terminal.id]);
  if (!dockOnScreen()) {
    return null;
  }
  const click = async (): Promise<void> => {
    const result = await showTerminal(client, terminal.id, terminal.placement);
    setClosed(result.kind === "closed");
    setFailure(result.kind === "failed" ? result.message : null);
  };
  return (
    <div data-slot="terminal-card" className="flex items-center gap-2 text-xs">
      <Button size="sm" variant="outline" disabled={closed} aria-label={closed ? TerminalWords.Closed : `${TerminalWords.Show} ${terminal.title}`} onClick={() => void click()}>
        {closed ? TerminalWords.Closed : TerminalWords.Show}
      </Button>
      {failure === null ? null : <span className="text-destructive">{failure}</span>}
    </div>
  );
}
