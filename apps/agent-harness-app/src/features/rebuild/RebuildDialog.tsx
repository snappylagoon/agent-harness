import { useQuery } from "@tanstack/react-query";
import { useEffect, useState } from "react";

import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { useClient } from "../../client/ClientProvider";
import { notifyError, notifySuccess } from "../../lib/Toast";
import { setRebuildDialogOpen, useRebuildDialogOpen } from "./Dialog";
import { unfinishedTurns } from "./Running";
import { REBUILD_PHASES, RebuildPhase, RebuildState, canAck, canCancel, canStart, canSwap } from "./State";
import type { RebuildStatus } from "./State";
import { useRebuild } from "./useRebuild";

export const REBUILD_TEXT = {
  title: "Rebuild the app",
  idle: "Builds the latest dev in a separate folder while the app keeps working, then swaps: the app closes and the new build opens (about 40 seconds).",
  profile: "Model profile",
  defaultProfile: "Default",
  start: "Rebuild",
  cancel: "Cancel the rebuild",
  swap: "Swap now",
  close: "Close",
  dismiss: "Dismiss",
  swapping: "Swapping: the app closes now and the new build opens.",
  stopsTurns: (count: number) => `${count} ${count === 1 ? "chat has a turn" : "chats have turns"} that did not end. "Swap when they end" waits up to 30 minutes for ${count === 1 ? "it" : "them"} and then keeps the app; "Stop them and swap" ends ${count === 1 ? "it" : "them"} now and they are closed when the new build starts.`,
  swapForce: "Stop them and swap",
  swapWait: "Swap when they end",
  built: (commit: string) => `Built ${commit}. The running app is untouched until you swap.`,
  done: (commit: string) => `Rebuilt: now running ${commit}.`,
  failed: (step: string, error: string) => `The rebuild failed at ${step}: ${error}`,
  canceled: "The rebuild was canceled. The running app was not touched.",
  phase: (index: number, label: string) => `Building, step ${index} of ${REBUILD_PHASES.length}: ${label}`,
} as const;

const PHASE_LABEL: Record<RebuildPhase, string> = {
  [RebuildPhase.Prepare]: "the clean folder of dev",
  [RebuildPhase.Hook]: "the profile hook",
  [RebuildPhase.Install]: "the dependencies",
  [RebuildPhase.Build]: "the build (a few minutes)",
};

/** The one line that says where the rebuild is, derived from the state. */
export function headline(status: RebuildStatus): string {
  switch (status.state) {
    case RebuildState.Idle:
      return REBUILD_TEXT.idle;
    case RebuildState.Building:
      return REBUILD_TEXT.phase(REBUILD_PHASES.indexOf(status.phase) + 1, PHASE_LABEL[status.phase]);
    case RebuildState.ReadyToSwap:
      return REBUILD_TEXT.built(status.commit);
    case RebuildState.Swapping:
      return REBUILD_TEXT.swapping;
    case RebuildState.Done:
      return REBUILD_TEXT.done(status.commit);
    case RebuildState.Failed:
      return REBUILD_TEXT.failed(status.step, status.error);
    case RebuildState.Canceled:
      return REBUILD_TEXT.canceled;
  }
}

export function RebuildDialog() {
  const open = useRebuildDialogOpen();
  return (
    <Dialog open={open} onOpenChange={setRebuildDialogOpen}>
      <DialogContent>{open ? <Body /> : null}</DialogContent>
    </Dialog>
  );
}

function Body() {
  const { info, status, log, start, swap, cancel, ack } = useRebuild(true);
  const client = useClient();
  const [chosen, setChosen] = useState<string | null>(null);
  const profile = chosen ?? info.lastProfile ?? "";
  const ready = canSwap(status);
  const busy = useQuery({ queryKey: ["rebuild", "busy"], queryFn: async () => (await client.sessions.attention({})).items, enabled: ready });
  const stopped = ready ? unfinishedTurns(busy.data ?? []) : 0;
  const fail = (error: unknown) => notifyError(error);
  return (
    <div className="grid gap-4">
      <DialogHeader>
        <DialogTitle>{REBUILD_TEXT.title}</DialogTitle>
        <DialogDescription>{headline(status)}</DialogDescription>
      </DialogHeader>
      {canStart(status) ? (
        <fieldset className="grid gap-2" aria-label={REBUILD_TEXT.profile}>
          <legend className="text-sm text-muted-foreground">{REBUILD_TEXT.profile}</legend>
          <div className="flex flex-wrap gap-2">
            {["", ...info.profiles].map((name) => (
              <Button key={name} type="button" size="sm" variant={name === profile ? "default" : "outline"} aria-pressed={name === profile} onClick={() => setChosen(name)}>
                {name === "" ? REBUILD_TEXT.defaultProfile : name}
              </Button>
            ))}
          </div>
        </fieldset>
      ) : null}
      {ready && stopped > 0 ? <p className="text-sm text-destructive">{REBUILD_TEXT.stopsTurns(stopped)}</p> : null}
      {status.state === RebuildState.Building && log !== "" ? <Log text={log} /> : null}
      <DialogFooter>
        {canAck(status) ? (
          <Button type="button" variant="ghost" onClick={() => ack.mutate(undefined, { onError: fail })}>
            {REBUILD_TEXT.dismiss}
          </Button>
        ) : null}
        {canCancel(status) ? (
          <Button type="button" variant="outline" onClick={() => cancel.mutate(undefined, { onError: fail })}>
            {REBUILD_TEXT.cancel}
          </Button>
        ) : null}
        {canStart(status) ? (
          <Button type="button" disabled={start.isPending} onClick={() => start.mutate(profile, { onError: fail })}>
            {REBUILD_TEXT.start}
          </Button>
        ) : null}
        {ready && stopped > 0 ? (
          <Button type="button" variant="destructive" disabled={swap.isPending} onClick={() => swap.mutate(true, { onError: fail })}>
            {REBUILD_TEXT.swapForce}
          </Button>
        ) : null}
        {ready ? (
          <Button type="button" disabled={swap.isPending} onClick={() => swap.mutate(false, { onError: fail })}>
            {stopped > 0 ? REBUILD_TEXT.swapWait : REBUILD_TEXT.swap}
          </Button>
        ) : null}
        {status.state === RebuildState.Swapping ? null : (
          <Button type="button" variant="ghost" onClick={() => setRebuildDialogOpen(false)}>
            {REBUILD_TEXT.close}
          </Button>
        )}
      </DialogFooter>
    </div>
  );
}

function Log({ text }: { text: string }) {
  return (
    <pre className="max-h-48 overflow-auto rounded-md bg-muted p-2 text-xs" aria-label="Build log" tabIndex={0}>
      {text}
    </pre>
  );
}

/** After a swap the new app finds `done` in the status file: say so once, and forget it. */
export function useRebuildDone(): void {
  const { info, status, ack } = useRebuild(false);
  useEffect(() => {
    if (!info.available || status.state !== RebuildState.Done) return;
    notifySuccess(REBUILD_TEXT.done(status.commit));
    ack.mutate();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [info.available, status.state]);
}
