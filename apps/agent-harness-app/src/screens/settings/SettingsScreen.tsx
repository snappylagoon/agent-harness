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


export function SettingsScreen() {
  const client = useClient();
  const doctor = useQuery({ queryKey: keys.config.doctor, queryFn: () => client.config.doctor({}), retry: false });
  const operator = doctor.isSuccess;
  const refused = doctor.isError && isRefusal(doctor.error);
  const address = useHashPath();
  const asked = hashParam("tab");
  const { entries, builtins, plugged } = useSettingsTabs();
  const shown = selectedOption(asked, operator, plugged.map((one) => one.id), builtins);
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
    <ManagementPage title={title} about={known?.about} headingId="settings-title" feather panel={{ role: "tabpanel", id: "settings-panel", "aria-labelledby": `settings-tab-${shown}` }}>
      {!operator && !refused && doctor.isError ? <div className="mb-4"><Problem error={doctor.error} /></div> : null}
      {entry === undefined ? null : <SlotEntry entry={entry} ctx={ctx} position={{ index: 0, count: 1 }} />}
    </ManagementPage>
  );
}
