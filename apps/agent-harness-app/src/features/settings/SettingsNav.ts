// The options of the settings page, in the groups the sidebar shows (docs/specs/SETTINGS_PAGE_PLAN.md). The chosen option is the address: `/settings?tab=<id>`.
// This is the pure part: what is offered to whom, and which option an address means.

/**
 * One tab of the settings page, as data: the page's built-in tabs are this table, registered into the slot registry as `settings.tab` entries of owner `app`
 * (`SettingsTabs.tsx` holds their renders), and a plugin's tab sits beside them under Extensions.
 */
export type SettingsOption = {
  readonly id: string;
  readonly label: string;
  /** What the page under the title says it is for. */
  readonly about: string;
  /** The sidebar group the tab is listed in. */
  readonly group: string;
  /** Only for an operator: a token that may not read the host report does not see it at all. */
  readonly operator: boolean;
};

export type SettingsGroup = { readonly title: string; readonly options: readonly SettingsOption[] };

export const SETTINGS_PATH = "/settings";

/** Where Back goes: the sessions (the landing and the list of recent ones). */
export const BACK_PATH = "/sessions";

/** The tabs the app has itself, in the order the sidebar lists them. */
export const SETTINGS_TABS: readonly SettingsOption[] = [
  { id: "host", label: "Host", about: "The engine this app talks to, what it is made of, and where a setting comes from.", group: "General", operator: false },
  { id: "types", label: "Sessions", about: "How the sessions of each type run: the model, approvals, limits and tools (General), and the engine's own work for them, with its prompts, executors and runs (Operations).", group: "General", operator: true },
  { id: "projects", label: "Projects", about: "Projects: a folder of its own and one or many repos, with the branch and remotes git finds in each.", group: "General", operator: true },
  { id: "models", label: "Models", about: "The models, the providers that serve them and the provider models between the two: add one, change one, test a connection. Your changes are kept in your own file; the shipped rows stay as they are.", group: "AI", operator: true },
  { id: "prompts", label: "Prompts", about: "Your own reusable prompts: write one, import one, or export one. They run as /name in the composer.", group: "AI", operator: true },
  { id: "tools", label: "Tools", about: "The tools the model can call.", group: "AI", operator: true },
  { id: "skills", label: "Skills", about: "The skills the model can use, and where they come from.", group: "AI", operator: true },
  { id: "mcp", label: "MCP servers", about: "Servers whose tools the model can use. A tool asks before it runs unless its server says it only reads and you trust that.", group: "AI", operator: true },
  { id: "agents", label: "Agents", about: "Named agents: instructions, skills, MCP servers, tools, a model and limits that a session can run as. Write one, import one, or export one to share.", group: "AI", operator: true },
  { id: "council", label: "Council", about: "Presets, ordered members, chair and answer defaults for Council runs.", group: "AI", operator: false },
  { id: "core-plugins", label: "Core Plugins", about: "Plugins that ship with the host: turn them on or off, restore defaults and inspect their status.", group: "Plugins", operator: true },
  { id: "community-plugins", label: "Community Plugins", about: "Installed and community plugins: browse, install, review permissions and manage versions.", group: "Plugins", operator: true },
  { id: "folders", label: "Folders", about: "Folders for chats.", group: "Data", operator: true },
  { id: "files", label: "Files and embedding", about: "How files are read and how the engine searches by meaning.", group: "Data", operator: true },
  { id: "webhooks", label: "Webhooks", about: "Send the events of this engine to a URL, signed, with a history of what was delivered.", group: "Data", operator: true },
  { id: "harnesses", label: "Harnesses", about: "The coding CLIs agha can run, each with its state.", group: "This app", operator: false },
  { id: "voice", label: "Voice", about: "Dictation in the message box: whether it can run here, the transcription model and where the audio goes, the language, the microphone and the shortcut.", group: "This app", operator: false },
  { id: "browser-profiles", label: "Browser", about: "Browser profiles and the allow and deny lists of sites the browser tools may open.", group: "This app", operator: true },
  { id: "computer", label: "Computer", about: "Whether the agent can use a window of this computer: what is missing when it cannot, the active consent and its mode, and what the model may see.", group: "This app", operator: false },
  { id: "session-hooks", label: "Session hooks", about: "Notifications, sounds and scripts for session and sub-agent events.", group: "This app", operator: false },
  { id: "experimental", label: "Experimental", about: "Options that belong to this app only, and the experimental parts the host loaded.", group: "This app", operator: false },
];

/** The group a plugin's tab is listed under. */
export const EXTENSIONS_GROUP = "Extensions";

/** The registry id of a built-in tab (owner `app`): the address keeps the bare id. */
export const builtinTabId = (id: string): string => `app/${id}`;

/** `/doctor` and `/explain` ask for a tab that is now a section of Host: they land on Host and the section is brought into view. */
export const SECTION_OF_TAB: Readonly<Record<string, string>> = { doctor: "Doctor", explain: "Where a setting comes from" };

/** The options this caller is offered, group by group (a group with none left is dropped). */
export function offered(operator: boolean, tabs: readonly SettingsOption[] = SETTINGS_TABS): readonly SettingsGroup[] {
  const titles = [...new Set(tabs.map((tab) => tab.group))];
  return titles
    .map((title) => ({ title, options: tabs.filter((tab) => tab.group === title && (operator || !tab.operator)) }))
    .filter((group) => group.options.length > 0);
}

/** The groups with only the options that match what a person typed: every word of the query is found in the label, the description or the group title, ignoring case; an empty query keeps all. */
export function matching(groups: readonly SettingsGroup[], query: string): readonly SettingsGroup[] {
  const words = query.toLowerCase().split(/\s+/).filter((word) => word !== "");
  if (words.length === 0) {
    return groups;
  }
  return groups
    .map((group) => ({ title: group.title, options: group.options.filter((option) => words.every((word) => `${option.label} ${option.about} ${group.title}`.toLowerCase().includes(word))) }))
    .filter((group) => group.options.length > 0);
}

/**
 * The option an address means: its `tab`, Host for no tab or for one that is now a section of Host, and Host again for an option this caller is not offered or a
 * plugin tab that is gone. `plugged` are the ids of the tabs plugins add (`<plugin>/<name>`).
 */
export function selectedOption(tab: string | null, operator: boolean, plugged: readonly string[], tabs: readonly SettingsOption[] = SETTINGS_TABS): string {
  if (tab === null || SECTION_OF_TAB[tab] !== undefined) {
    return "host";
  }
  if (tab.includes("/")) {
    return plugged.includes(tab) ? tab : "host";
  }
  // Older plugin-manager links continue to open the core plugin page.
  const wanted = tab === "plugins" || tab === "extensions" ? "core-plugins" : tab;
  const known = offered(operator, tabs).some((group) => group.options.some((option) => option.id === wanted));
  return known ? wanted : "host";
}

export const settingsAddress = (id: string): string => `${SETTINGS_PATH}?tab=${encodeURIComponent(id)}`;
