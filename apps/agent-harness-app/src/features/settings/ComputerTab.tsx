import { Switch } from "@/components/ui/switch";

import { dockChatSessionIds } from "../computer/Sessions";
import { setComputerPrefs, useComputerPrefs } from "../computer/ComputerPrefs";
import { useComputerStatuses, useHostComputerStatus } from "../computer/useComputerStatus";
import { SettingsCategory, SettingsGroup, SettingsRow } from "./Group";
import { ComputerProfilesSection } from "./ComputerProfilesSection";
import { ComputerAvailabilityKind, computerPageView } from "./ComputerModel";

export interface ComputerTabProps {
  /** The sessions whose status is read; the chat panes on screen when left out. */
  readonly sessionIds?: readonly string[];
}

/** Settings > Computer. Opening the page changes nothing: it reads the status and shows one person preference. */
export function ComputerTab({ sessionIds }: ComputerTabProps) {
  const ids = sessionIds ?? dockChatSessionIds();
  const statuses = useComputerStatuses(ids);
  // Settings opens in its own window with no chat: the host-wide status answers then
  const host = useHostComputerStatus(ids.length === 0);
  const view = computerPageView(ids.length === 0 ? [{ data: host.data, isError: host.isError }] : statuses.map((q) => ({ data: q.data, isError: q.isError })));
  const prefs = useComputerPrefs();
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
      <SettingsCategory title="Allowed applications" description="Named allow and deny lists of windows an agent may use. A deny match refuses; an allow list refuses every window it does not name.">
        <ComputerProfilesSection />
      </SettingsCategory>
    </div>
  );
}
