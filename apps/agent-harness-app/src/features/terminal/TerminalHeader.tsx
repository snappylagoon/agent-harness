import { useEffect, useState } from "react";
import type { MethodResult } from "@agent-harness/client-sdk";

import { Badge } from "@/components/ui/badge";
import { ChromeSwitch } from "@/components/ChromeSwitch";
import { useClient } from "../../client/ClientProvider";
import { TerminalWords } from "./Constants";

type Terminal = MethodResult<"terminals.get">;

/**
 * The strip above a terminal pane's screen: an agent-opened terminal wears the Agent badge (it is the agent's own), a terminal the person opened has the
 * switch that shares it with the agent (`terminals.update`). Nothing shows while the host's answer is not in or the terminal is gone.
 */
export function TerminalHeader({ terminalId }: { readonly terminalId: string }) {
  const client = useClient();
  const [terminal, setTerminal] = useState<Terminal | null>(null);
  useEffect(() => {
    let alive = true;
    client.terminals.get({ id: terminalId }).then(
      (found) => alive && setTerminal(found),
      () => alive && setTerminal(null),
    );
    return () => {
      alive = false;
    };
  }, [client, terminalId]);
  if (terminal === null) {
    return null;
  }
  const share = (shared: boolean): void => {
    setTerminal({ ...terminal, shared });
    client.terminals.update({ id: terminalId, shared }).then(setTerminal, () => setTerminal({ ...terminal, shared: !shared }));
  };
  return (
    <div data-slot="terminal-header" className="flex h-(--chrome-height) shrink-0 items-center gap-2 border-b px-2 text-xs">
      <span className="min-w-0 flex-1 truncate text-muted-foreground">{terminal.title}</span>
      {terminal.opener === "agent" ? (
        <Badge variant="secondary">{TerminalWords.Agent}</Badge>
      ) : (
        <div className="flex shrink-0 items-center gap-1.5">
          <ChromeSwitch
            size="sm"
            aria-label={TerminalWords.Share}
            checked={terminal.shared}
            onCheckedChange={share}
          />
          <span>{TerminalWords.Shared}</span>
        </div>
      )}
    </div>
  );
}
