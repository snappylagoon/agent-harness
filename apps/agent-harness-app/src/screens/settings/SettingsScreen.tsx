import { useQuery } from "@tanstack/react-query";
import { useEffect } from "react";

import { useClient } from "../../client/ClientProvider";
import { keys } from "../../client/Query";
import { Problem } from "../../features/settings/HostTabs";
import { ManagementPage } from "../../features/settings/ManagementPage";
import { SECTION_OF_TAB, builtinTabId, selectedOption } from "../../features/settings/SettingsNav";
import { useSettingsTabs } from "../../features/settings/SettingsTabs";
import { isRefusal } from "../../lib/Errors";
import { hashParam } from "../../lib/Hash";
import { useHashPath } from "../../router/Router";
import { SlotEntry } from "../../slots/Slot";

// Screen 8: what the host is made of, where each setting comes from (`config.explain`), and, for an operator, the host report (doctor), the
// files and embedding set-up, and the settings of each session type (the Sessions tab). What a token may not read is not shown at all: its tabs are not there.
// The tabs are the `settings.tab` entries of the slot registry: the built-ins (features/settings/SettingsTabs.tsx) and the plugins' (docs/APP.md).

export function SettingsScreen() {
  const client = useClient();
  const doctor = useQuery({ queryKey: keys.config.doctor, queryFn: () => client.config.doctor({}), retry: false });
  // A token that may not read the host report is not an operator: those options are left out, not shown as an error.
  const operator = doctor.isSuccess;
  const refused = doctor.isError && isRefusal(doctor.error);
  // The option is the address: `/settings?tab=<id>` (`/doctor` and `/explain <key>` land here with `?tab=` and `?key=`). The sidebar reads the same address.
  const address = useHashPath();
  const asked = hashParam("tab");
  const { entries, builtins, plugged } = useSettingsTabs();
  const shown = selectedOption(asked, operator, plugged.map((one) => one.id), builtins);
  // the section a `?tab=doctor` / `?tab=explain` link names is scrolled to once it is on screen (the doctor report may still be loading)
  const section = asked === null ? undefined : SECTION_OF_TAB[asked];
  useEffect(() => {
    if (section !== undefined && (section !== "Doctor" || operator)) {
      document.querySelector(`section[aria-label="${section}"]`)?.scrollIntoView?.({ block: "start" });
    }
  }, [section, operator, address]);
  const known = builtins.find((option) => option.id === shown);
  const entry = entries.find((one) => one.id === (known === undefined ? shown : builtinTabId(shown)));
  const title = known?.label ?? entry?.label ?? entry?.id ?? "Settings";
  const ctx = { route: "settings", operator, report: operator ? doctor.data : null, explainKey: hashParam("key") };
  return (
    <ManagementPage title={title} about={known?.about} headingId="settings-title" panel={{ role: "tabpanel", id: "settings-panel", "aria-labelledby": `settings-tab-${shown}` }}>
      {!operator && !refused && doctor.isError ? <div className="mb-4"><Problem error={doctor.error} /></div> : null}
      {entry === undefined ? null : <SlotEntry entry={entry} ctx={ctx} position={{ index: 0, count: 1 }} />}
    </ManagementPage>
  );
}
