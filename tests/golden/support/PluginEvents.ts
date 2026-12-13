/**
 * The plugin bus events a golden host saves (plan section 3): they are not in the journal.
 * Each name is emitted with `ctx.emit` in the file noted.
 */
export const PLUGIN_EVENTS = {
  McpChanged: "mcp/changed", // packages/plugin-mcp/src/Servers.ts
  McpWarned: "mcp/warned", // packages/plugin-mcp/src/Servers.ts
  SkillsRefused: "skills/refused", // packages/plugin-skills/src/Directory.ts
  SkillsWarned: "skills/warned", // packages/plugin-skills/src/Directory.ts
  BundlesRefused: "bundles/refused", // packages/plugin-marketplace/src/Bundles.ts
} as const;
export type PluginEventName = (typeof PLUGIN_EVENTS)[keyof typeof PLUGIN_EVENTS];
export const PLUGIN_EVENT_NAMES: readonly PluginEventName[] = Object.values(PLUGIN_EVENTS);

/** The part of the kernel root the collector needs. */
export type PluginBus = { on(name: string, fn: (...args: unknown[]) => void): () => void };

export type PluginEvent = { readonly name: PluginEventName; readonly args: readonly unknown[] };

export type PluginEventCollector = {
  readonly events: readonly PluginEvent[];
  count(name: PluginEventName): number;
  /** Stop collecting; what was saved stays. */
  dispose(): void;
};

/** Subscribe to every plugin event name and save what arrives, in order. */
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
