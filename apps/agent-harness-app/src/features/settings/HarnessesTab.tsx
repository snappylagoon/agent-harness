import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { RefreshCwIcon } from "lucide-react";

import { LoadNotice } from "@/components/LoadNotice";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";

import { LoadState, loadState } from "../../client/LoadState";
import { useClient } from "../../client/ClientProvider";
import { keys } from "../../client/Query";
import { notifyError } from "../../lib/Toast";
import { AiIcon } from "../models/AiIcon";
import { SettingsCategory, SettingsGroup } from "./Group";
import { HarnessTone, actionText, harnessRows, versionText } from "./HarnessesModel";
import type { HarnessRow } from "./HarnessesModel";

// Settings > Harnesses (docs/HARNESSES.md): the coding CLIs agha can run, each with its state. The rows are the host's `harnesses.status` answer; the first call probes,
// and Refresh asks it to probe again. Install hints and login commands are read-only text (the Sign in button comes with the sign-in step). A row is a chrome-height line.

const BADGE_CLASS: Readonly<Record<HarnessTone, string>> = {
  [HarnessTone.Good]: "bg-emerald-500/15 text-emerald-700 dark:text-emerald-400",
  [HarnessTone.Warning]: "bg-amber-500/15 text-amber-700 dark:text-amber-400",
  [HarnessTone.Danger]: "bg-destructive/10 text-destructive",
  [HarnessTone.Neutral]: "bg-muted text-muted-foreground",
};

function Row({ row }: { row: HarnessRow }) {
  const text = actionText(row.action);
  return (
    <div className="flex min-h-(--chrome-height) items-center gap-3 px-3 py-1" data-harness={row.harnessId} data-state={row.state} data-action={row.action.kind}>
      <AiIcon provider={row.harnessId} scope="provider" label={row.name} className="size-5 shrink-0" />
      <span className="w-32 shrink-0 truncate text-sm font-medium">{row.name}</span>
      <Badge variant="secondary" className={`shrink-0 ${BADGE_CLASS[row.tone]}`} data-slot="harness-state">{row.label}</Badge>
      <span className="w-40 shrink-0 truncate text-xs text-muted-foreground" data-slot="harness-version">{versionText(row)}</span>
      <code className="min-w-0 flex-1 truncate text-xs text-muted-foreground" title={text ?? undefined} data-slot="harness-action">{text ?? ""}</code>
      <a className="shrink-0 text-xs text-primary underline-offset-4 hover:underline" href={row.docsUrl} target="_blank" rel="noreferrer">Docs</a>
    </div>
  );
}

export function HarnessesTab() {
  const client = useClient();
  const queries = useQueryClient();
  const list = useQuery({ queryKey: keys.harnesses.status, queryFn: () => client.harnesses.status({}), staleTime: 60_000, refetchOnWindowFocus: false, retry: false });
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
