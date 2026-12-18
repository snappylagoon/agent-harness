import { useQueryClient } from "@tanstack/react-query";
import { OctagonXIcon } from "lucide-react";
import { useEffect, useReducer } from "react";

import { Button } from "@/components/ui/button";

import { useClient } from "../../client/ClientProvider";
import { keys } from "../../client/Query";
import { native } from "../../native/Native";
import { dockChatSessionIds } from "./Sessions";
import type { ComputerShellPort } from "./Shell";
import { ComputerStopEventKind, ComputerStopPhase, IDLE_STOP_STATE, canResume, canStop, firstActiveStatus, nextComputerStopState, stopVisible } from "./StopState";
import { reasonText } from "./Texts";
import { useComputerStatuses } from "./useComputerStatus";

export interface ComputerStopControlProps {
  /** The sessions to watch; the chat panes on screen when left out. */
  readonly sessionIds?: readonly string[];
  /** The shell; the native one when left out (absent in a plain page and the demo). */
  readonly shell?: ComputerShellPort | null;
}

/**
 * The person's stop control (docs/COMPUTER.md, "The person's controls"): shown only while a computer grant is active. A big Stop revokes the grant and releases the
 * held input; while the window waits for the person it says why and offers Resume. What it shows is derived from `ComputerStopState`.
 */
export function ComputerStopControl({ sessionIds, shell }: ComputerStopControlProps) {
  const client = useClient();
  const queries = useQueryClient();
  const port = shell === undefined ? native.computer()?.shell ?? null : shell;
  const ids = sessionIds ?? dockChatSessionIds();
  const statuses = useComputerStatuses(ids);
  const [state, dispatch] = useReducer(nextComputerStopState, IDLE_STOP_STATE);
  const seen = firstActiveStatus(statuses.map((q) => q.data));
  useEffect(() => dispatch({ kind: ComputerStopEventKind.Observed, status: seen }), [seen]);
  const refresh = (): void => { void queries.invalidateQueries({ queryKey: keys.computer.all }); };

  if (!stopVisible(state)) return null;
  const stop = async (): Promise<void> => {
    if (state.phase === ComputerStopPhase.Idle || state.phase === ComputerStopPhase.Revoking) return;
    const { grant } = state;
    dispatch({ kind: ComputerStopEventKind.StopRequested });
    await port?.releaseAll().catch(() => undefined);
    try {
      await client.computer.grants.revoke({ grantId: grant.id, expectedRevision: grant.revision });
      dispatch({ kind: ComputerStopEventKind.Revoked });
    } catch {
      dispatch({ kind: ComputerStopEventKind.RevokeFailed });
    }
    refresh();
  };
  const resume = async (): Promise<void> => {
    if (state.phase !== ComputerStopPhase.AwaitingPerson) return;
    try {
      await client.computer.resume({ targetId: state.targetId });
      await port?.resume();
    } catch { /* the status shows what the host holds */ }
    refresh();
  };
  return (
    <div role="group" aria-label="Computer control" data-surface="computer-stop" data-phase={state.phase} className="pointer-events-auto fixed bottom-4 left-1/2 z-50 flex -translate-x-1/2 items-center gap-3 rounded-lg border bg-popover p-2 text-popover-foreground shadow-lg">
      <div className="min-w-0 text-sm" role="status">
        <p className="font-medium">{`An agent controls a window (${state.grant.mode})`}</p>
        {state.phase === ComputerStopPhase.AwaitingPerson ? <p className="text-muted-foreground">{reasonText(state.reason)}</p> : null}
        {state.phase === ComputerStopPhase.RevokeFailed ? <p role="alert" className="text-destructive">Stop did not reach the host. Try again.</p> : null}
      </div>
      {canResume(state) ? <Button type="button" variant="outline" className="h-(--chrome-control-height)" onClick={() => void resume()}>Resume</Button> : null}
      <Button type="button" variant="destructive" size="lg" className="h-(--chrome-control-height)" disabled={!canStop(state)} onClick={() => void stop()}>
        <OctagonXIcon aria-hidden />
        Stop
      </Button>
    </div>
  );
}
