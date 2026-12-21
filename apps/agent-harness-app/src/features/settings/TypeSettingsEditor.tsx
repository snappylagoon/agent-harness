import { useMutation, useQueryClient } from "@tanstack/react-query";
import { useMemo } from "react";

import type { MethodResult } from "@agent-harness/client-sdk";

import { ProblemAlert } from "@/components/ProblemAlert";
import { Button } from "@/components/ui/button";

import { useClient } from "../../client/ClientProvider";
import { keys } from "../../client/Query";
import { typeSettingsSource } from "../history/History";
import { HistoryPanel } from "../history/HistoryPanel";
import { messageOf } from "../../lib/Errors";
import { notifySuccess } from "../../lib/Toast";
import { SessionsView } from "../operations/View";
import { OperationsView } from "./OperationsView";
import { SettingsSections, useSettingsForm } from "./SettingsSections";
import type { SectionName } from "./SettingsSections";
import type { Dict } from "./TypeSettings";


export type StoredTypeSettings = MethodResult<"session_types.settings.get">["settings"];

const OPERATION_SECTIONS: readonly SectionName[] = ["automations", "compaction", "summarization", "memory"];

export function TypeSettingsEditor({ code, stored, view = SessionsView.General }: { code: string; stored: StoredTypeSettings | undefined; view?: SessionsView }) {
  const client = useClient();
  const queries = useQueryClient();
  const form = useSettingsForm((stored?.config ?? {}) as Dict);

  const save = useMutation({
    mutationFn: () =>
      client.sessionTypes.settings.update({
        code,
        config: form.draft,
        replace: true,
        ...(stored?.runtime ? {} : { runtime: { graph: code } }),
        expectedVersion: stored?.version ?? 0,
      }),
    onSuccess: async (result) => {
      notifySuccess(result.changed ? `Saved as version ${result.settings.version}.` : "Nothing changed.");
      await queries.invalidateQueries({ queryKey: keys.config.all });
    },
  });

  return (
    <div className="flex flex-col gap-4">
      {view === SessionsView.General ? <SettingsSections form={form} without={OPERATION_SECTIONS} /> : null}
      {view === SessionsView.Operations ? <OperationsView draft={form.draft} edit={form.edit} /> : null}
      {save.isError ? <ProblemAlert message={messageOf(save.error)} /> : null}
      <div className="flex items-center gap-3">
        <Button type="button" disabled={form.blocked || save.isPending} onClick={() => save.mutate()}>
          Save settings
        </Button>
        {form.blocked ? <span className="text-xs text-destructive">Fix the highlighted fields to save.</span> : null}
      </div>
    </div>
  );
}

export function TypeHistory({ code }: { code: string }) {
  const client = useClient();
  const source = useMemo(() => typeSettingsSource(client, code), [client, code]);
  return <HistoryPanel source={source} invalidate={[keys.config.typeSettings(code), keys.config.all]} />;
}
