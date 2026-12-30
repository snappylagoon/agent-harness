import type { ReactNode } from "react";
import { useLocalization } from "@agent-harness/i18n/react";

import type { MethodResult } from "@agent-harness/client-sdk";

import { useSlot } from "../../slots/Slot";
import { UiSlot } from "../../slots/Slots";
import type { Contribution, SlotRegistry } from "../../slots/Slots";
import { SkillsTab } from "../../screens/settings/SkillsTab";
import { ModelsTab } from "../models/ModelsTab";
import { AgentsTab } from "./AgentsTab";
import { BrowserProfilesTab } from "./BrowserProfilesTab";
import { EmbeddingsTab } from "./EmbeddingsTab";
import { ExtensionsTab, PluginPageKind } from "./ExtensionsTab";
import { FoldersSections } from "./FoldersTab";
import { Experimental, FilesAndEmbedding, Host, SessionTypes } from "./HostTabs";
import { SessionHooksTab } from "./SessionHooksTab";
import { HarnessesTab } from "./HarnessesTab";
import { LabelsTab } from "./LabelsTab";
import { McpServers } from "./McpServers";
import { ProjectsTab } from "./ProjectsTab";
import { PromptLibraryTab } from "./PromptLibraryTab";
import { SETTINGS_TABS, builtinTabId } from "./SettingsNav";
import type { SettingsOption } from "./SettingsNav";
import { splitWarnings } from "./Settings";
import { StorageInventoryTab } from "./StorageInventoryTab";
import { VoiceTab } from "./VoiceTab";
import { ComputerTab } from "./ComputerTab";
import { WebhooksTab } from "./WebhooksTab";
import { ToolsTab } from "./ToolsTab";
import { CouncilSettings } from "../council/CouncilSettings";
import { useCouncilSettingsAvailable } from "../council/useCouncil";


export type DoctorReport = MethodResult<"config.doctor">;

export type SettingsTabContext = { readonly operator: boolean; readonly report: DoctorReport | null; readonly explainKey: string | null };

export type SettingsTabDef = SettingsOption & { readonly render: (ctx: SettingsTabContext) => ReactNode };

const RENDERS: Readonly<Record<string, (ctx: SettingsTabContext) => ReactNode>> = {
  host: (ctx) => <Host report={ctx.report} explainKey={ctx.explainKey} />,
  types: (ctx) => <SessionTypes operator={ctx.operator} />,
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
  storage: () => <StorageInventoryTab />,
  labels: () => <LabelsTab />,
  projects: () => <ProjectsTab />,
  hooks: (ctx) => <SessionHooksTab operator={ctx.operator} />,
  webhooks: () => <WebhooksTab />,
  files: (ctx) => (ctx.report === null ? null : <FilesAndEmbedding report={ctx.report} />),
  harnesses: () => <HarnessesTab />,
  voice: () => <VoiceTab />,
  embeddings: () => <EmbeddingsTab />,
  computer: () => <ComputerTab />,
  experimental: (ctx) => <Experimental warnings={ctx.report === null ? null : splitWarnings(ctx.report.warnings).experimental} />,
};

export const SETTINGS_TAB_DEFS: readonly SettingsTabDef[] = SETTINGS_TABS.map((tab) => ({ ...tab, render: RENDERS[tab.id]! }));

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

export function useSettingsTabs(): { readonly entries: readonly Contribution<typeof UiSlot.SettingsTab>[]; readonly builtins: readonly SettingsOption[]; readonly plugged: readonly Contribution<typeof UiSlot.SettingsTab>[] } {
  const { engine } = useLocalization();
  const councilAvailable = useCouncilSettingsAvailable();
  const entries = useSlot(UiSlot.SettingsTab, { route: "settings" }).filter((entry) => entry.id !== builtinTabId("council") || councilAvailable);
  const plugged = entries.filter((entry) => entry.source === "plugin");
  const builtins = entries
    .filter((entry) => entry.source !== "plugin")
    .flatMap((entry) => SETTINGS_TABS.filter((tab) => builtinTabId(tab.id) === entry.id));
  const localized = builtins.map(tab => tab.id === "storage"
    ? { ...tab, label: engine.t("app.settings.storage.title"), about: engine.t("app.settings.storage.help") }
    : tab);
  return { entries, builtins: localized, plugged };
}

