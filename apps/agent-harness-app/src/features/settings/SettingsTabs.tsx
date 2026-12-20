import type { ReactNode } from "react";

import type { MethodResult } from "@agent-harness/client-sdk";

import { useSlot } from "../../slots/Slot";
import { UiSlot } from "../../slots/Slots";
import type { Contribution, SlotRegistry } from "../../slots/Slots";
import { SkillsTab } from "../../screens/settings/SkillsTab";
import { ModelsTab } from "../models/ModelsTab";
import { AgentsTab } from "./AgentsTab";
import { BrowserProfilesTab } from "./BrowserProfilesTab";
import { ExtensionsTab, PluginPageKind } from "./ExtensionsTab";
import { FoldersSections } from "./FoldersTab";
import { Experimental, FilesAndEmbedding, Host, SessionTypes } from "./HostTabs";
import { HarnessesTab } from "./HarnessesTab";
import { McpServers } from "./McpServers";
import { ProjectsTab } from "./ProjectsTab";
import { PromptLibraryTab } from "./PromptLibraryTab";
import { SETTINGS_TABS, builtinTabId } from "./SettingsNav";
import type { SettingsOption } from "./SettingsNav";
import { splitWarnings } from "./Settings";
import { VoiceTab } from "./VoiceTab";
import { ComputerTab } from "./ComputerTab";
import { SessionHooksTab } from "./SessionHooksTab";
import { WebhooksTab } from "./WebhooksTab";
import { ToolsTab } from "./ToolsTab";
import { CouncilSettings } from "../council/CouncilSettings";
import { useCouncilSettingsAvailable } from "../council/useCouncil";

// The renders of the built-in settings tabs, with the static imports. `SETTINGS_TABS` (SettingsNav.ts) is the data; this is the table the page's tabs
// come from: `SettingsTabDef = SettingsOption + render`. `registerSettingsTabs` puts them into the slot registry as `settings.tab` entries of owner `app`,
// and the sidebar and the page read the registry, so a plugin's tab sorts with them (docs/specs/UI_SLOTS.md).

export type DoctorReport = MethodResult<"config.doctor">;

/** What a tab's render reads: the caller is an operator (then `report` is the host report), and the `?key=` of an explain link. */
export type SettingsTabContext = { readonly operator: boolean; readonly report: DoctorReport | null; readonly explainKey: string | null };

export type SettingsTabDef = SettingsOption & { readonly render: (ctx: SettingsTabContext) => ReactNode };

const RENDERS: Readonly<Record<string, (ctx: SettingsTabContext) => ReactNode>> = {
  host: (ctx) => <Host report={ctx.report} explainKey={ctx.explainKey} />,
  types: () => <SessionTypes />,
  prompts: () => <PromptLibraryTab />,
  skills: () => <SkillsTab />,
  agents: () => <AgentsTab />,
  council: () => <CouncilSettings />,
  "browser-profiles": () => <BrowserProfilesTab />,
  mcp: () => <McpServers />,
  tools: () => <ToolsTab />,
  models: () => <ModelsTab />,
  "core-plugins": () => <ExtensionsTab key="core" kind={PluginPageKind.Core} />,
  "community-plugins": () => <ExtensionsTab key="community" kind={PluginPageKind.Community} />,
  folders: () => <FoldersSections />,
  projects: () => <ProjectsTab />,
  webhooks: () => <WebhooksTab />,
  files: (ctx) => (ctx.report === null ? null : <FilesAndEmbedding report={ctx.report} />),
  harnesses: () => <HarnessesTab />,
  voice: () => <VoiceTab />,
  computer: () => <ComputerTab />,
  "session-hooks": (ctx) => <SessionHooksTab operator={ctx.operator} />,
  experimental: (ctx) => <Experimental warnings={ctx.report === null ? null : splitWarnings(ctx.report.warnings).experimental} />,
};

/** The built-in tabs: each row of the table with its render. */
export const SETTINGS_TAB_DEFS: readonly SettingsTabDef[] = SETTINGS_TABS.map((tab) => ({ ...tab, render: RENDERS[tab.id]! }));

/** Put the built-in tabs into `registry` (owner `app`, in the table's order). Returns the remover of all of them. */
export function registerSettingsTabs(registry: SlotRegistry): () => void {
  const removers = SETTINGS_TAB_DEFS.map((tab, index) =>
    registry.register({
      slot: UiSlot.SettingsTab,
      id: builtinTabId(tab.id),
      order: index,
      label: tab.label,
      render: (ctx) => tab.render({ operator: ctx.operator === true, report: (ctx.report as DoctorReport | null | undefined) ?? null, explainKey: ctx.explainKey ?? null }),
    }),
  );
  return () => removers.forEach((remove) => remove());
}

/** The tabs the registry holds for the page: the built-ins (as rows of the table, by registry order) and the plugins' entries. */
export function useSettingsTabs(): { readonly entries: readonly Contribution<typeof UiSlot.SettingsTab>[]; readonly builtins: readonly SettingsOption[]; readonly plugged: readonly Contribution<typeof UiSlot.SettingsTab>[] } {
  const councilAvailable = useCouncilSettingsAvailable();
  const entries = useSlot(UiSlot.SettingsTab, { route: "settings" }).filter((entry) => entry.id !== builtinTabId("council") || councilAvailable);
  const plugged = entries.filter((entry) => entry.source === "plugin");
  const builtins = entries
    .filter((entry) => entry.source !== "plugin")
    .flatMap((entry) => SETTINGS_TABS.filter((tab) => builtinTabId(tab.id) === entry.id));
  return { entries, builtins, plugged };
}

