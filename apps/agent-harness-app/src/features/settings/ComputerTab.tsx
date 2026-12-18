import { Switch } from "@/components/ui/switch";

import { dockChatSessionIds } from "../computer/Sessions";
import { setComputerPrefs, useComputerPrefs } from "../computer/ComputerPrefs";
import { useComputerStatuses } from "../computer/useComputerStatus";
import { SettingsCategory, SettingsGroup, SettingsRow } from "./Group";
import { ComputerAvailabilityKind, computerPageView } from "./ComputerModel";

export interface ComputerTabProps {
  /** The sessions whose status is read; the chat panes on screen when left out. */
  readonly sessionIds?: readonly string[];
}

/** Settings > Computer. Opening the page changes nothing: it reads the status and shows one person preference. */
export function ComputerTab({ sessionIds }: ComputerTabProps) {
  const statuses = useComputerStatuses(sessionIds ?? dockChatSessionIds());
  const prefs = useComputerPrefs();
  const view = computerPageView(statuses.map((q) => ({ data: q.data, isError: q.isError })));
  return (
    <div className="flex flex-col gap-8" aria-label="Computer" role="region">
      <SettingsCategory title="Availability" description="Whether an agent can use a window of this computer, and what is missing when it cannot.">
        <SettingsGroup>
          <SettingsRow label="Status">
            <p role="status" data-view={view.kind} className="text-sm">
              {view.kind === ComputerAvailabilityKind.Checking ? "Checking."
                : view.kind === ComputerAvailabilityKind.NoSession ? "Open a chat to see whether computer use is available."
                : view.kind === ComputerAvailabilityKind.Failed ? "The host did not answer, so this page cannot say whether computer use is available."
                : view.kind === ComputerAvailabilityKind.Unavailable ? view.text
                : "Available."}
            </p>
          </SettingsRow>
          {view.kind === ComputerAvailabilityKind.Available ? (
            <SettingsRow label="Active consent" description="The window an agent may use now. Stop it from the Stop control on screen.">
              <p data-slot="computer-mode" className="text-sm">{view.mode === null ? "None" : view.mode === "drive" ? "Drive: the agent may click and type." : "Observe: the agent may only look."}</p>
            </SettingsRow>
          ) : null}
        </SettingsGroup>
      </SettingsCategory>
      <SettingsCategory title="What the model sees" description="Screenshots of a granted window go to the model only when you allow it. Until then the model gets the list of what is on the window.">
        <SettingsGroup>
          <SettingsRow label="Send screenshots to the model" htmlFor="computer-screenshots" description="Off by default. This app tells the host your choice while it is open.">
            <Switch id="computer-screenshots" checked={prefs.screenshotsToModel} onCheckedChange={(checked) => setComputerPrefs({ screenshotsToModel: checked })} aria-label="Send screenshots to the model" />
          </SettingsRow>
        </SettingsGroup>
      </SettingsCategory>
      <SettingsCategory title="Allowed applications" description="A list of applications an agent may use. Not built yet.">
        <SettingsGroup>
          <SettingsRow label="Allowed applications" description="Coming in a later step. Nothing is stored here.">
            <p aria-disabled="true" className="text-sm text-muted-foreground">Not available yet.</p>
          </SettingsRow>
        </SettingsGroup>
      </SettingsCategory>
    </div>
  );
}
