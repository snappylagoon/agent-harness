import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { CheckIcon, CopyIcon, RefreshCwIcon } from "lucide-react";
import { useEffect, useReducer } from "react";

import { HarnessAvailability } from "@agent-harness/core/Harnesses";

import { LoadNotice } from "@/components/LoadNotice";
import { Badge } from "@/components/ui/badge";
import { Button, buttonVariants } from "@/components/ui/button";

import { LoadState, loadState } from "../../client/LoadState";
import { useClient } from "../../client/ClientProvider";
import { keys } from "../../client/Query";
import { notifyError, notifyInfo } from "../../lib/Toast";
import { useCopied } from "../../lib/UseCopied";
import { showTerminal } from "../terminal/OpenTerminal";
import { AiIcon } from "../models/AiIcon";
import { SettingsCategory, SettingsGroup } from "./Group";
import { HarnessActionKind, HarnessTone, SIGN_IN_IDLE, SignInEventKind, SignInPhase, actionText, harnessRows, installButton, signInButton, signInReducer, versionText } from "./HarnessesModel";
import type { HarnessRow } from "./HarnessesModel";
import { useHarnessStatus } from "./UseHarnessStatus";

// Settings > Harnesses (docs/HARNESSES.md): the coding CLIs agha can run, each with its state. The rows are the host's `harnesses.status` answer; the first call probes,
// and Refresh asks it to probe again. A signed-out row has a Sign in button (it opens the login terminal; the host's `harness.availability_changed` event refreshes the list); a missing or outdated row shows the install hint and a guide link. A row is a chrome-height line.

const BADGE_CLASS: Readonly<Record<HarnessTone, string>> = {
  [HarnessTone.Good]: "bg-emerald-500/15 text-emerald-700 dark:text-emerald-400",
  [HarnessTone.Warning]: "bg-amber-500/15 text-amber-700 dark:text-amber-400",
  [HarnessTone.Danger]: "bg-destructive/10 text-destructive",
  [HarnessTone.Neutral]: "bg-muted text-muted-foreground",
};

function CopyHint({ text }: { text: string }) {
  const { copied, copy } = useCopied();
  return (
    <Button variant="ghost" size="icon" className="size-(--chrome-control-height) shrink-0" aria-label="Copy install command" onClick={() => void copy(text)}>
      {copied ? <CheckIcon /> : <CopyIcon />}
    </Button>
  );
}

/** The Sign in button of a row (or its failure text): the phase of the row comes from the reducer, never from flags. */
function SignIn({ row, command }: { row: HarnessRow; command: string }) {
  const client = useClient();
  const [state, dispatch] = useReducer(signInReducer, SIGN_IN_IDLE);
  // The refetch after the host's availability event changed the row out of signed_out: the sign in is over.
  useEffect(() => {
    if (row.state !== HarnessAvailability.SignedOut) dispatch({ kind: SignInEventKind.AvailabilityChanged });
  }, [row.state]);
  const button = signInButton(state);
  const start = async () => {
    if (state.phase !== SignInPhase.Idle && state.phase !== SignInPhase.Failed) return;
    dispatch({ kind: SignInEventKind.Click });
    try {
      const answer = await client.harnesses.signIn({ harnessId: row.harnessId as never });
      dispatch({ kind: SignInEventKind.Opened, terminalId: answer.terminalId });
      const shown = await showTerminal(client, answer.terminalId);
      if (shown.kind === "closed") dispatch({ kind: SignInEventKind.Dismissed });
      else if (shown.kind === "no_dock") notifyInfo("Sign in runs in a terminal. Open the terminal dock to see it.");
      else if (shown.kind === "failed") notifyError(new Error(shown.message));
    } catch (error) {
      dispatch({ kind: SignInEventKind.Failed, message: error instanceof Error ? error.message : "Sign in failed" });
      notifyError(error);
    }
  };
  return (
    <>
      <Button variant="outline" className="h-(--chrome-control-height) shrink-0" disabled={button.disabled} onClick={() => void start()} title={command}>
        {button.label}
      </Button>
      {state.phase === SignInPhase.Waiting ? (
        <Button variant="ghost" className="h-(--chrome-control-height) shrink-0" onClick={() => dispatch({ kind: SignInEventKind.Dismissed })}>Stop waiting</Button>
      ) : null}
    </>
  );
}

/** The Install button of a missing/outdated row: opens a terminal running the CLI install command and watches availability. */
function Install({ row, command }: { row: HarnessRow; command: string }) {
  const client = useClient();
  const [state, dispatch] = useReducer(signInReducer, SIGN_IN_IDLE);
  useEffect(() => {
    if (row.state !== HarnessAvailability.Missing && row.state !== HarnessAvailability.Outdated) {
      dispatch({ kind: SignInEventKind.AvailabilityChanged });
    }
  }, [row.state]);
  const button = installButton(state);
  const start = async () => {
    if (state.phase !== SignInPhase.Idle && state.phase !== SignInPhase.Failed) return;
    dispatch({ kind: SignInEventKind.Click });
    try {
      const answer = await client.harnesses.install({ harnessId: row.harnessId as never });
      dispatch({ kind: SignInEventKind.Opened, terminalId: answer.terminalId });
      const shown = await showTerminal(client, answer.terminalId);
      if (shown.kind === "closed") dispatch({ kind: SignInEventKind.Dismissed });
      else if (shown.kind === "no_dock") notifyInfo("Install runs in a terminal. Open the terminal dock to see it.");
      else if (shown.kind === "failed") notifyError(new Error(shown.message));
    } catch (error) {
      dispatch({ kind: SignInEventKind.Failed, message: error instanceof Error ? error.message : "Install failed" });
      notifyError(error);
    }
  };
  return (
    <>
      <Button variant="outline" className="h-(--chrome-control-height) shrink-0" disabled={button.disabled} onClick={() => void start()} title={command} data-slot="harness-install-button">
        {button.label}
      </Button>
      {state.phase === SignInPhase.Waiting ? (
        <Button variant="ghost" className="h-(--chrome-control-height) shrink-0" onClick={() => dispatch({ kind: SignInEventKind.Dismissed })}>Stop waiting</Button>
      ) : null}
    </>
  );
}

function Row({ row }: { row: HarnessRow }) {
  const text = actionText(row.action);
  const action = row.action;
  return (
    <div className="flex min-h-(--chrome-height) items-center gap-3 px-3 py-1" data-harness={row.harnessId} data-state={row.state} data-action={row.action.kind}>
      <AiIcon provider={row.harnessId} scope="provider" label={row.name} className="size-5 shrink-0" />
      <span className="w-32 shrink-0 truncate text-sm font-medium">{row.name}</span>
      <Badge variant="secondary" className={`shrink-0 ${BADGE_CLASS[row.tone]}`} data-slot="harness-state">{row.label}</Badge>
      <span className="w-40 shrink-0 truncate text-xs text-muted-foreground" data-slot="harness-version">{versionText(row)}</span>
      <code className="min-w-0 flex-1 truncate text-xs text-muted-foreground" title={text ?? undefined} data-slot="harness-action">{text ?? ""}</code>
      {action.kind === HarnessActionKind.SignIn && action.canRun ? <SignIn row={row} command={action.command} /> : null}
      {action.kind === HarnessActionKind.Install ? (
        <>
          {action.canRun ? (
            <Install row={row} command={action.command} />
          ) : (
            <a
              className={`${buttonVariants({ variant: "outline" })} h-(--chrome-control-height) shrink-0`}
              href={action.docsUrl}
              target="_blank"
              rel="noreferrer"
              data-slot="harness-install-button"
            >
              Install
            </a>
          )}
          <CopyHint text={action.hint} />
          <a className="shrink-0 text-xs text-primary underline-offset-4 hover:underline" href={action.docsUrl} target="_blank" rel="noreferrer" data-slot="harness-install-guide">Install guide</a>
        </>
      ) : null}
      <a className="shrink-0 text-xs text-primary underline-offset-4 hover:underline" href={row.docsUrl} target="_blank" rel="noreferrer">Docs</a>
    </div>
  );
}

/** The terms note: static text at the top of the page (docs/SUBSCRIPTION_HARNESSES.md). It names the programs as labels only. */
export const HARNESS_TERMS_NOTE =
  "agha runs the program you installed and signed in to with your own account (claude, codex, grok or agy). agha does not store or share that login. The terms of service of each vendor apply to your use. One login serves one person.";

export function HarnessesTab() {
  const client = useClient();
  const queries = useQueryClient();
  const list = useHarnessStatus();
  const refresh = useMutation({
    mutationFn: () => client.harnesses.status({ refresh: true }),
    onSuccess: (answer) => queries.setQueryData(keys.harnesses.status, answer),
    onError: notifyError,
  });
  const rows = list.data === undefined ? [] : harnessRows(list.data.harnesses);
  const state = loadState(list);
  return (
    <section aria-label="Harnesses">
      <SettingsCategory
        title="Harnesses"
        description="The coding CLIs agha can run, each with its state."
      >
        <p className="text-xs text-muted-foreground" data-slot="harness-terms-note">{HARNESS_TERMS_NOTE}</p>
        <div className="flex h-(--chrome-height) items-center justify-end">
          <Button variant="outline" className="h-(--chrome-control-height)" disabled={refresh.isPending || state === LoadState.Loading} onClick={() => refresh.mutate()}>
            <RefreshCwIcon className={refresh.isPending ? "animate-spin" : undefined} />
            Refresh
          </Button>
        </div>
        <LoadNotice
          state={state}
          error={list.error}
          loading={<p className="text-sm text-muted-foreground">Checking the harnesses...</p>}
          empty={<p className="text-sm text-muted-foreground">This host lists no harness.</p>}
          emptyNow={rows.length === 0}
        />
        {rows.length === 0 ? null : (
          <SettingsGroup label="Harness list">
            {rows.map((row) => (
              <Row key={row.harnessId} row={row} />
            ))}
          </SettingsGroup>
        )}
      </SettingsCategory>
    </section>
  );
}
