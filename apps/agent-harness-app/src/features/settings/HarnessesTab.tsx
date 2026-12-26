import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Spinner } from "@/components/ui/spinner";
import { BoxesIcon, CheckIcon, CopyIcon, RefreshCwIcon } from "lucide-react";
import { Disclosure } from "@/components/ui/disclosure";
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
import { LimitsView } from "../models/LimitsView";
import { harnessLimits } from "../models/Limits";
import { useHarnessModels } from "../models/UseHarnessModels";
import { newestHarnessResponse } from "../models/HarnessResponses";
import { CollectionCard, CollectionGrid } from "./CollectionGrid";
import { ModelsView, withModelsView } from "../models/View";
import { SettingsCategory, SettingsGroup, SettingsRow } from "./Group";
import { HarnessActionKind, HarnessTone, SIGN_IN_IDLE, SignInEventKind, SignInPhase, actionText, harnessRows, installButton, signInButton, signInReducer, versionText } from "./HarnessesModel";
import type { HarnessRow } from "./HarnessesModel";
import { useHarnessStatus } from "./UseHarnessStatus";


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

function SignIn({ row, command }: { row: HarnessRow; command: string }) {
  const client = useClient();
  const [state, dispatch] = useReducer(signInReducer, SIGN_IN_IDLE);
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

export const HARNESS_TERMS_NOTE =
  "agha runs the program you installed and signed in to with your own account (claude, codex, grok or agy). agha does not store or share that login. The terms of service of each vendor apply to your use. One login serves one person.";

export function HarnessesTab() {
  const client = useClient();
  const queries = useQueryClient();
  const list = useHarnessStatus();
  const models = useHarnessModels(true);
  const refresh = useMutation({
    mutationFn: () => client.harnesses.status({ refresh: true }),
    onSuccess: (answer) => {
      queries.setQueryData(keys.harnesses.status, (previous: typeof answer | undefined) => newestHarnessResponse(previous, answer));
      void queries.invalidateQueries({ queryKey: keys.harnesses.models });
    },
    onError: notifyError,
  });
  const rows = list.data === undefined ? [] : harnessRows(list.data.harnesses);
  const state = loadState(list);
  return (
    <section aria-label="Harnesses">
      <SettingsCategory title="Provider accounts">
        <SettingsRow label="DeepSeek and OpenRouter" description="Assign the credential reference used for model requests and account balances.">
          <a className={buttonVariants({ variant: "outline" })} href={`#${withModelsView("/settings?tab=models", ModelsView.Providers)}`}>Manage providers</a>
        </SettingsRow>
      </SettingsCategory>
      <SettingsCategory
        title="Harnesses"
        description="The coding CLIs agha can run, each with its state."
      >
        <p className="text-xs text-muted-foreground" data-slot="harness-terms-note">{HARNESS_TERMS_NOTE}</p>
        <div className="flex h-(--chrome-height) items-center justify-end">
          <Button variant="outline" className="h-(--chrome-control-height)" disabled={refresh.isPending || state === LoadState.Loading} onClick={() => refresh.mutate()}>
            <Spinner decorative icon={RefreshCwIcon} spinning={refresh.isPending} />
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
            {rows.map((row) => {
              const offered = models.data?.harnesses.find((one) => one.harnessId === row.harnessId)?.models ?? [];
              return <div key={row.harnessId}>
                <Row row={row} />
                <Disclosure className="px-3 pb-2" icon={BoxesIcon} title="Models" hint={offered.length} data-harness-models={row.harnessId}>
                  {models.isPending ? <p className="py-2 text-xs text-muted-foreground">Loading models...</p> : null}
                  {models.isError ? <p role="alert" className="py-2 text-xs text-destructive">Could not load models.</p> : null}
                  {models.isSuccess && offered.length === 0 ? <p className="py-2 text-xs text-muted-foreground">No models advertised.</p> : null}
                  {offered.length === 0 ? null : <CollectionGrid className="mt-2" aria-label={`${row.name} models`}>
                    {offered.map((model) => <CollectionCard key={model.id}>
                      <h4 className="text-sm font-medium">{model.name}</h4>
                      <p className="break-all font-mono text-xs text-muted-foreground">{model.id}{model.isDefault ? " (default)" : ""}</p>
                      <LimitsView limits={harnessLimits(model.id, model.limits)} />
                    </CollectionCard>)}
                  </CollectionGrid>}
                </Disclosure>
              </div>;
            })}
          </SettingsGroup>
        )}
      </SettingsCategory>
    </section>
  );
}
