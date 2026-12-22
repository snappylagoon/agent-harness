import { useEffect, useRef } from "react";

import { FadeScroll } from "@/components/ui/fade-scroll";
import { PillTabs } from "@/components/ui/pill-tabs";

import { navigate } from "../../router/Router";
import { SESSIONS_VIEWS, SessionsView } from "../operations/View";
import { setDefaultModel } from "../operations/Settings";
import type { Dict } from "../operations/Settings";
import { ModelPicker } from "../models/ModelPicker";
import { SettingsCategory, SettingsGroup, SettingsRow } from "./Group";
import { withView } from "./SessionsView";


export const VIEW_LABEL: Readonly<Record<SessionsView, string>> = {
  [SessionsView.General]: "General",
  [SessionsView.Title]: "Title",
  [SessionsView.Decisions]: "Decisions",
  [SessionsView.Memory]: "Memory",
  [SessionsView.Summaries]: "Summaries",
  [SessionsView.Compaction]: "Compaction",
  [SessionsView.Catalogue]: "Catalogue",
  [SessionsView.Hooks]: "Hooks",
  [SessionsView.Archived]: "Archived",
};
export const OPERATIONS_PATH = "operations";

export function SessionsViewToggle({ address, view, operator }: { address: string; view: SessionsView; operator: boolean }) {
  const views = operator ? SESSIONS_VIEWS : [SessionsView.Hooks];
  const scroller = useRef<HTMLDivElement>(null);
  useEffect(() => {
    scroller.current?.querySelector<HTMLElement>("[aria-pressed=true]")?.scrollIntoView?.({ inline: "nearest", block: "nearest" });
  }, [view]);
  return (
    <FadeScroll ref={scroller} axis="x" gutter="auto" data-slot="sessions-tabs" className="min-w-0 flex-1 overflow-x-auto [scrollbar-width:none]">
    <PillTabs
      className="h-(--chrome-height) w-max flex-nowrap items-center [&_button]:h-(--chrome-control-height) [&_button]:shrink-0"
      label="Sessions view"
      value={view}
      onValueChange={(picked) => navigate(withView(address, picked))}
      tabs={views.map((one) => ({ value: one, label: VIEW_LABEL[one] }))}
    />
    </FadeScroll>
  );
}

export function DefaultModel({ value, onChange }: { value: Dict | undefined; onChange: (next: Dict) => void }) {
  const stored = typeof value?.["model"] === "string" ? (value["model"] as string) : undefined;
  return (
    <SettingsCategory title="Operations model" description="The model every operation runs on when its executor names none.">
      <SettingsGroup>
        <SettingsRow label="Default model" description="The session's own model unless you choose one.">
          <ModelPicker ariaLabel="Operations default model" value={stored ?? ""} emptyLabel="The session's model" onChange={(model) => onChange(setDefaultModel(value, model === "" ? undefined : model))} />
        </SettingsRow>
      </SettingsGroup>
    </SettingsCategory>
  );
}

