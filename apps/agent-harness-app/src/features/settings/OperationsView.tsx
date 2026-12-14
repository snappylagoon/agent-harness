import { ProblemAlert } from "@/components/ProblemAlert";
import { Spinner } from "@/components/ui/spinner";
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group";

import { messageOf } from "../../lib/Errors";
import { navigate } from "../../router/Router";
import { useOperationsCatalogue } from "../operations/Hooks";
import { SESSIONS_VIEWS, SessionsView, viewFromAddress } from "../operations/View";
import { setDefaultModel } from "../operations/Settings";
import type { Dict } from "../operations/Settings";
import { ModelPicker } from "../models/ModelPicker";
import { SettingsCategory, SettingsGroup, SettingsRow } from "./Group";
import { OperationCard } from "./OperationCard";
import { withView } from "./SessionsView";
import { getIn, setIn } from "./TypeSettings";
import type { Dict as Draft } from "./TypeSettings";

// The Operations view of the Sessions page (the second of its two views, `?tab=types&view=operations`): the model operations run on when they name none, then
// one card per aspect of the catalogue the host serves. The draft is the one of the General view, so one Save settings keeps both.

const VIEW_LABEL: Readonly<Record<SessionsView, string>> = { [SessionsView.General]: "General", [SessionsView.Operations]: "Operations", [SessionsView.Archived]: "Archived" };
const OPERATIONS_PATH = "operations";

/** The segmented control that picks the view; the choice is the address, so a link opens the same view. */
export function SessionsViewToggle({ address }: { address: string }) {
  const view = viewFromAddress(address);
  return (
    <ToggleGroup
      className="h-(--chrome-height) max-w-full shrink-0 items-center overflow-x-auto [scrollbar-width:none] [&_button]:h-(--chrome-control-height) [&_button]:shrink-0"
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
      {SESSIONS_VIEWS.map((one) => (
        <ToggleGroupItem key={one} value={one} aria-label={VIEW_LABEL[one]}>
          {VIEW_LABEL[one]}
        </ToggleGroupItem>
      ))}
    </ToggleGroup>
  );
}

function DefaultModel({ value, onChange }: { value: Dict | undefined; onChange: (next: Dict) => void }) {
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

/** `draft` is the whole settings document; the cards edit its `operations`. */
export function OperationsView({ draft, edit }: { draft: Draft; edit: (next: Draft) => void }) {
  const catalogue = useOperationsCatalogue();
  const stored = getIn(draft, OPERATIONS_PATH);
  const value = typeof stored === "object" && stored !== null && !Array.isArray(stored) ? (stored as Dict) : undefined;
  const change = (next: Dict): void => edit(setIn(draft, OPERATIONS_PATH, Object.keys(next).length === 0 ? undefined : next));
  if (catalogue.isError) {
    return <ProblemAlert message={messageOf(catalogue.error)} />;
  }
  if (catalogue.isPending) {
    return <Spinner className="size-4" />;
  }
  return (
    <div className="flex flex-col gap-8" data-slot="operations-view">
      <DefaultModel value={value} onChange={change} />
      {catalogue.data.aspects.map((aspect) => (
        <OperationCard key={aspect.id} aspect={aspect} value={value} onChange={change} />
      ))}
    </div>
  );
}
