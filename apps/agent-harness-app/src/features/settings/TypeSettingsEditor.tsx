import { useMutation, useQueryClient } from "@tanstack/react-query";
import { useMemo } from "react";
import type { ReactNode } from "react";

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
import { SETTINGS_VIEWS, scopesOf } from "../operations/ViewScopes";
import { SettingsFooter } from "./SettingsFooter";
import { SettingsSections, useSettingsForm } from "./SettingsSections";
import type { SettingsForm } from "./SettingsSections";
import { OperationParts, Part, PartKind } from "./SessionViewParts";
import { SystemPromptSettings } from "./SystemPromptSettings";
import { YamlEditor } from "./YamlEditor";
import type { SectionName } from "./SettingsSections";
import type { Dict } from "./TypeSettings";


export type StoredTypeSettings = MethodResult<"session_types.settings.get">["settings"];

const ALL_SECTIONS: readonly SectionName[] = ["model", "generation", "approvals", "tasks", "automations", "compaction", "memory", "limits", "tools", "browser", "advanced"];
const MEMORY_SECTIONS: readonly SectionName[] = ["memory"];
const COMPACTION_SECTIONS: readonly SectionName[] = ["compaction"];
const hiding = (...keep: readonly (readonly SectionName[])[]): readonly SectionName[] => ALL_SECTIONS.filter((name) => !keep.some((list) => list.includes(name)));

/** The sections a view lists. Automations are the title operation, which the Title tab has. */
export const SECTIONS_OF_VIEW: Readonly<Record<string, readonly SectionName[]>> = {
  [SessionsView.General]: hiding(["model", "generation", "approvals", "tasks", "limits", "tools", "browser", "advanced"]),
  [SessionsView.Memory]: hiding(MEMORY_SECTIONS),
  [SessionsView.Compaction]: hiding(COMPACTION_SECTIONS),
};

/** One tab: the settings of the session it holds, then the operation it runs and the prompts that operation is told. */
function ViewParts({ view, form, lead }: { view: SessionsView; form: SettingsForm; lead: ReactNode }) {
  const hidden = SECTIONS_OF_VIEW[view];
  return (
    <>
      {hidden === undefined ? null : (
        <Part kind={PartKind.Settings}>
          {view === SessionsView.General ? lead : null}
          <SettingsSections form={form} without={hidden} />
        </Part>
      )}
      {scopesOf(view).map((scope) => (
        <OperationParts key={`${scope.aspect}:${scope.operation ?? ""}`} scope={scope} draft={form.draft} edit={form.edit} defaultModel={view === SessionsView.General} promptsLead={view === SessionsView.General ? <SystemPromptSettings /> : null} />
      ))}
    </>
  );
}

export function TypeSettingsEditor({ code, stored, view = SessionsView.General, searching = false, yaml = false, lead = null }: { code: string; stored: StoredTypeSettings | undefined; view?: SessionsView; searching?: boolean; yaml?: boolean; lead?: ReactNode }) {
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
    <div className="flex flex-col gap-8">
      {yaml ? <YamlEditor form={form} /> : (searching ? SETTINGS_VIEWS : [view]).map((one) => <ViewParts key={one} view={one} form={form} lead={lead} />)}
      {save.isError ? <ProblemAlert message={messageOf(save.error)} /> : null}
      <SettingsFooter>
        <Button type="button" disabled={form.blocked || save.isPending} onClick={() => save.mutate()}>
          Save settings
        </Button>
        {form.blocked ? <span className="text-xs text-destructive">Fix the highlighted fields to save.</span> : null}
      </SettingsFooter>
    </div>
  );
}

export function TypeHistory({ code }: { code: string }) {
  const client = useClient();
  const source = useMemo(() => typeSettingsSource(client, code), [client, code]);
  return <HistoryPanel source={source} invalidate={[keys.config.typeSettings(code), keys.config.all]} />;
}
