import { useEffect, useRef } from "react";

import { FadeScroll } from "@/components/ui/fade-scroll";
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group";

import { navigate } from "../../router/Router";
import { SESSIONS_VIEWS, SessionsView } from "../operations/View";
import { setDefaultModel } from "../operations/Settings";
import type { Dict } from "../operations/Settings";
import { ModelPicker } from "../models/ModelPicker";
import { SettingsCategory, SettingsGroup, SettingsRow } from "./Group";
import { withView } from "./SessionsView";


export const VIEW_LABEL: Readonly<Record<SessionsView, string>> = {
  [SessionsView.General]: "General",
  [SessionsView.Memory]: "Memory",
  [SessionsView.Compaction]: "Compaction",
  [SessionsView.Summaries]: "Summaries",
  [SessionsView.Title]: "Title",
  [SessionsView.Decisions]: "Decisions",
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
    <ToggleGroup
      className="h-(--chrome-height) w-max items-center [&_button]:h-(--chrome-control-height) [&_button]:shrink-0"
      variant="outline"
      aria-label="Sessions view"
      value={[view]}
      onValueChange={(next) => {
        const [picked] = next;
        if (picked !== undefined && picked !== view) {
          navigate(withView(address, picked as SessionsView));
        }
      }}
    >
      {views.map((one) => (
        <ToggleGroupItem key={one} value={one} aria-label={VIEW_LABEL[one]}>
          {VIEW_LABEL[one]}
        </ToggleGroupItem>
      ))}
    </ToggleGroup>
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

