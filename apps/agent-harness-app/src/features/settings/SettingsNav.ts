export type SettingsOption = {
  readonly id: string;
  readonly label: string;
  readonly about: string;
  readonly group: string;
  readonly operator: boolean;
};

export type SettingsGroup = { readonly title: string; readonly options: readonly SettingsOption[] };

export const SETTINGS_PATH = "/settings";

export const BACK_PATH = "/sessions";

export const SETTINGS_TABS: readonly SettingsOption[] = [
  { id: "host", label: "Host", about: "The engine this app talks to, what it is made of, and where a setting comes from.", group: "General", operator: false },
  { id: "types", label: "Sessions", about: "Session types, operations and archived sessions.", group: "General", operator: false },
  { id: "projects", label: "Projects", about: "Projects: a folder of its own and one or many repos, with the branch and remotes git finds in each.", group: "General", operator: true },
  { id: "hooks", label: "Hooks", about: "Desktop notifications, hook sounds and scripts for session, turn and subagent events.", group: "General", operator: false },
  { id: "models", label: "Models", about: "The models, the providers that serve them and the provider models between the two: add one, change one, test a connection. Your changes are kept in your own file; the shipped rows stay as they are.", group: "AI", operator: true },
  { id: "prompts", label: "Prompts", about: "Your own reusable prompts: write one, import one, or export one. Reference them as !name pills in the composer.", group: "AI", operator: true },
  { id: "tools", label: "Tools", about: "The tools the model can call.", group: "AI", operator: true },
  { id: "skills", label: "Skills", about: "The skills the model can use, and where they come from.", group: "AI", operator: true },
  { id: "mcp", label: "MCP servers", about: "Servers whose tools the model can use. A tool asks before it runs unless its server says it only reads and you trust that.", group: "AI", operator: true },
  { id: "agents", label: "Agents", about: "Named agents: instructions, skills, MCP servers, tools, a model and limits that a session can run as. Write one, import one, or export one to share.", group: "AI", operator: true },
  { id: "council", label: "Council", about: "Presets, ordered members, chair and answer defaults for Council runs.", group: "AI", operator: false },
  { id: "core-plugins", label: "Core Plugins", about: "Plugins that ship with the host: turn them on or off, restore defaults and inspect their status.", group: "Plugins", operator: true },
  { id: "community-plugins", label: "Community Plugins", about: "Installed and community plugins: browse, install, review permissions and manage versions.", group: "Plugins", operator: true },
  { id: "folders", label: "Folders", about: "Folders for chats.", group: "Data", operator: true },
  { id: "storage", label: "Storage & Cleanup", about: "Preview observed storage and retention eligibility in approved host areas.", group: "Data", operator: true },
  { id: "labels", label: "Labels", about: "Create labels and group them into categories for yourself or a project.", group: "Data", operator: false },
  { id: "files", label: "Files and embedding", about: "How files are read and how the engine searches by meaning.", group: "Data", operator: true },
  { id: "webhooks", label: "Webhooks", about: "Send the events of this engine to a URL, signed, with a history of what was delivered.", group: "Data", operator: true },
  { id: "harnesses", label: "Harnesses", about: "The coding CLIs agha can run, each with its state.", group: "This app", operator: false },
  { id: "voice", label: "Voice", about: "Dictation in the message box: whether it can run here, the transcription model and where the audio goes, the language, the microphone and the shortcut.", group: "This app", operator: false },
  { id: "embeddings", label: "Embeddings", about: "The one model that searches by meaning: memory, past chats, turn summaries, files and notes. Choose a model, or none to search by words only.", group: "This app", operator: true },
  { id: "browser-profiles", label: "Browser", about: "Browser profiles and the allow and deny lists of sites the browser tools may open.", group: "This app", operator: true },
  { id: "computer", label: "Computer", about: "Whether the agent can use a window of this computer: what is missing when it cannot, the active consent and its mode, and what the model may see.", group: "This app", operator: false },
  { id: "experimental", label: "Experimental", about: "Options that belong to this app only, and the experimental parts the host loaded.", group: "This app", operator: false },
];

export const EXTENSIONS_GROUP = "Extensions";

export const builtinTabId = (id: string): string => `app/${id}`;

export const SECTION_OF_TAB: Readonly<Record<string, string>> = { doctor: "Doctor", explain: "Where a setting comes from" };

export function offered(operator: boolean, tabs: readonly SettingsOption[] = SETTINGS_TABS): readonly SettingsGroup[] {
  const titles = [...new Set(tabs.map((tab) => tab.group))];
  return titles
    .map((title) => ({ title, options: tabs.filter((tab) => tab.group === title && (operator || !tab.operator)) }))
    .filter((group) => group.options.length > 0);
}

export function matching(groups: readonly SettingsGroup[], query: string): readonly SettingsGroup[] {
  const words = query.toLowerCase().split(/\s+/).filter((word) => word !== "");
  if (words.length === 0) {
    return groups;
  }
  return groups
    .map((group) => ({ title: group.title, options: group.options.filter((option) => words.every((word) => `${option.label} ${option.about} ${group.title}`.toLowerCase().includes(word))) }))
    .filter((group) => group.options.length > 0);
}

export function selectedOption(tab: string | null, operator: boolean, plugged: readonly string[], tabs: readonly SettingsOption[] = SETTINGS_TABS): string {
  if (tab === null || SECTION_OF_TAB[tab] !== undefined) {
    return "host";
  }
  if (tab.includes("/")) {
    return plugged.includes(tab) ? tab : "host";
  }
  const wanted = tab === "session-hooks" ? "hooks" : tab === "plugins" || tab === "extensions" ? "core-plugins" : tab;
  const known = offered(operator, tabs).some((group) => group.options.some((option) => option.id === wanted));
  return known ? wanted : "host";
}

export const settingsAddress = (id: string): string => `${SETTINGS_PATH}?tab=${encodeURIComponent(id)}`;
