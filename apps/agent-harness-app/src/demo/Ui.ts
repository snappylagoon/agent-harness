import { EventType } from "@agent-harness/event-bus";
import type { Script } from "@agent-harness/client-sdk/testing";

import { UI_PLUGINS_OWNER } from "../slots/Crashes";
import type { DemoBus } from "./Bus";

// What the demo world's plugin `demo-ui` puts in the app's slots (docs/specs/UI_SLOTS.md): one entry for each committed slot, in the manifest's
// own spelling (`ui.contributions.list` keeps the entry's keys verbatim). A test changes the set with `setUi`, which bumps the revision, the way a
// plugin that reloads does on a host; `ui.watch` pushes that change, so the app refetches at once. `ui.plugins.*` is a small list of installed UI plugins.

export type DemoUiView = { readonly id: string; readonly owner: string; readonly entry: Readonly<Record<string, unknown>>; /** A `module` entry also carries where its code is (contract 5). */ readonly module?: { readonly plugin: string; readonly file: string; readonly css?: string; readonly hash: string } };

const OWNER = "demo-ui";
const view = (id: string, entry: Readonly<Record<string, unknown>>): DemoUiView => ({ id: `${OWNER}/${id}`, owner: OWNER, entry });

export const DEMO_UI: readonly DemoUiView[] = [
  view("docs", { slot: "app.nav.item", order: 100, kind: "link", label: "Demo docs", icon: "book-open", url: "https://example.com/docs" }),
  view("panel", {
    slot: "app.nav.item",
    order: 110,
    kind: "panel",
    title: "Demo panel",
    icon: "puzzle",
    blocks: [
      { kind: "key_value", title: "Plan", rows: [{ label: "Seats", value: "12" }, { label: "Renewal", value: "1 March" }] },
      { kind: "markdown", text: "Managed by **demo-ui**." },
    ],
  }),
  view("remember", { slot: "chat.turn.assistant.actions", order: 100, kind: "button", label: "Remember this answer", icon: "bookmark", action: { type: "command", name: "remember", args: { text: "Pinned ${turn.id}" } } }),
  view("memory", { slot: "chat.turn.user.actions", order: 100, kind: "button", label: "Open memory", icon: "database", action: { type: "app", id: "open_memory" } }),
  view("skills", { slot: "chat.header.actions", order: 100, kind: "badge", label: "Skills", icon: "sparkles", source: { method: "skills.list" }, reduce: "count" }),
  view("lookup", {
    slot: "chat.turn.part.tool",
    key: "lookup",
    order: 100,
    kind: "key_value",
    title: "Lookup",
    rows: [{ label: "Asked", value: "${tool.input.query}" }, { label: "Source", value: "Demo notes" }],
  }),
  view("settings", {
    slot: "settings.tab",
    order: 100,
    kind: "panel",
    title: "Demo plugin",
    blocks: [
      { kind: "key_value", rows: [{ label: "Version", value: "1.0" }] },
      { kind: "markdown", text: "Settings of the **demo plugin**." },
      { kind: "form", title: "Find", fields: [{ name: "query", label: "Search for", type: "string" }], submit: { label: "Go", action: { type: "app", id: "open_search" } } },
    ],
  }),
  // the chat's own places (contract 2): small and labelled, each beside what the app draws there
  view("thread-before", { slot: "chat.thread.before", order: 100, kind: "markdown", text: "Demo note before the thread" }),
  view("thread-after", { slot: "chat.thread.after", order: 100, kind: "markdown", text: "Demo note after the thread" }),
  view("thread-empty", { slot: "chat.thread.empty", order: 100, kind: "markdown", text: "Demo hint for an empty chat" }),
  view("aside", { slot: "chat.aside", order: 100, kind: "panel", title: "Demo aside", blocks: [{ kind: "key_value", rows: [{ label: "Session", value: "${session.id}" }] }] }),
  view("chat.turn.before", { slot: "chat.turn.before", order: 100, kind: "markdown", text: "Demo note before turn ${turn.id}" }),
  view("chat.turn.after", { slot: "chat.turn.after", order: 100, kind: "markdown", text: "Demo note after the turn" }),
  view("user-before", { slot: "chat.turn.user.message.before", order: 100, kind: "markdown", text: "Demo note above your message" }),
  view("user-after", { slot: "chat.turn.user.message.after", order: 100, kind: "markdown", text: "Demo note under your message" }),
  view("assistant-before", { slot: "chat.turn.assistant.message.before", order: 100, kind: "markdown", text: "Demo note above the answer" }),
  view("assistant-after", { slot: "chat.turn.assistant.message.after", order: 100, kind: "markdown", text: "Demo note under the answer" }),
  view("chat.turn.panel", { slot: "chat.turn.panel", order: 100, kind: "key_value", title: "Demo details", rows: [{ label: "Plugin sees state", value: "${turn.state}" }] }),
  view("chat.turn.history", { slot: "chat.turn.history", order: 100, kind: "markdown", text: "Demo history note" }),
  view("turn-state", { slot: "chat.turn.state.badge", order: 100, kind: "badge", label: "Demo tools", icon: "wrench", source: { method: "tools.list" }, reduce: "count" }),
  view("reasoning", { slot: "chat.turn.part.reasoning", order: 100, kind: "markdown", text: "Demo note after the reasoning" }),
];

export type DemoUiPlugin = {
  id: string;
  name: string;
  version: string;
  status: "preview" | "active" | "disabled" | "failed";
  lastError: string | null;
  refusals: { path: string; message: string }[];
  entries: { id: string; slot: string; kind: string; label?: string }[];
  hasModule: boolean;
  origin: "user";
};

export const DEMO_UI_PLUGINS: readonly DemoUiPlugin[] = [
  { id: "acme-board", name: "Acme board", version: "1.2.0", status: "active", lastError: null, refusals: [], entries: [{ id: "acme-board.panel", slot: "app.nav.item", kind: "panel", label: "Acme board" }], hasModule: false, origin: "user" },
  { id: "old-notes", name: "Old notes", version: "0.3.0", status: "failed", lastError: "entry old-notes.note: unknown slot", refusals: [], entries: [], hasModule: false, origin: "user" },
];

export type DemoUi = {
  readonly script: Script;
  /** Replace what the plugins serve; the revision grows, so a client that refetches sees the change, and a client that watches is told. */
  readonly setUi: (items: readonly DemoUiView[]) => void;
  /** Replace the installed UI plugins. */
  readonly setPlugins: (items: readonly DemoUiPlugin[]) => void;
};

const hashOf = (value: unknown): number => {
  const text = JSON.stringify(value);
  let hash = 0;
  for (let at = 0; at < text.length; at += 1) {
    hash = (Math.imul(hash, 31) + text.charCodeAt(at)) | 0;
  }
  return hash >>> 0;
};

export function createUi(publish: DemoBus["publish"]): DemoUi {
  let items: readonly DemoUiView[] = DEMO_UI;
  let plugins: readonly DemoUiPlugin[] = DEMO_UI_PLUGINS;
  let revision = 1;
  // plugins taken out with ui.plugins.remove, kept so that ui.plugins.restore can bring one back
  const removed = new Map<string, DemoUiPlugin>();
  const owners = () => [...new Set(items.map((item) => item.owner))].map((owner) => ({ owner, rev: hashOf(items.filter((item) => item.owner === owner)) }));
  return {
    script: {
      "ui.plugins.remove": (params) => {
        removed.set(params.id, plugins.find((plugin) => plugin.id === params.id)!);
        plugins = plugins.filter((plugin) => plugin.id !== params.id);
        return { application: "applied", documentVersion: 1 };
      },
      "ui.plugins.restore": (params) => {
        const back = removed.get(params.id);
        if (back !== undefined) {
          plugins = [...plugins, { ...back, status: "active" }];
          removed.delete(params.id);
        }
        return { application: "applied" };
      },
      "ui.contributions.list": (params) => ({ items: params?.safe === true ? items.filter((item) => item.owner !== UI_PLUGINS_OWNER) : items, revision, contract: 8, manifestVersion: 1, owners: owners(), refusals: [] }),
      "ui.plugins.list": () => ({ items: plugins }),
      "ui.plugins.set_status": (params) => {
        plugins = plugins.map((plugin) => (plugin.id === params.id ? { ...plugin, status: params.status, lastError: null } : plugin));
        return { application: "applied" };
      },
    },
    setUi: (next) => {
      items = next;
      revision += 1;
      publish(EventType.UiPluginChanged, null, { revision });
    },
    setPlugins: (next) => {
      plugins = next;
    },
  };
}
