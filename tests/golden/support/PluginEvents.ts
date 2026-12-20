export const PLUGIN_EVENTS = {
  McpChanged: "mcp/changed",
  McpWarned: "mcp/warned",
  SkillsRefused: "skills/refused",
  SkillsWarned: "skills/warned",
  BundlesRefused: "bundles/refused",
} as const;
export type PluginEventName = (typeof PLUGIN_EVENTS)[keyof typeof PLUGIN_EVENTS];
export const PLUGIN_EVENT_NAMES: readonly PluginEventName[] = Object.values(PLUGIN_EVENTS);

export type PluginBus = { on(name: string, fn: (...args: unknown[]) => void): () => void };

export type PluginEvent = { readonly name: PluginEventName; readonly args: readonly unknown[] };

export type PluginEventCollector = {
  readonly events: readonly PluginEvent[];
  count(name: PluginEventName): number;
  dispose(): void;
};

export function collectPluginEvents(root: PluginBus): PluginEventCollector {
  const events: PluginEvent[] = [];
  const offs = PLUGIN_EVENT_NAMES.map((name) =>
    root.on(name, (...args: unknown[]) => {
      events.push({ name, args });
    }),
  );
  return {
    events,
    count: (name) => events.filter((event) => event.name === name).length,
    dispose: () => {
      for (const off of offs.splice(0)) {
        off();
      }
    },
  };
}
