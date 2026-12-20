
export const PluginId = { nav: "e2e-nav", incompatible: "e2e-future" } as const;

export const EntryId = { nav: `${PluginId.nav}.nav`, incompatible: `${PluginId.incompatible}.nav` } as const;

export const NavTitle = { v1: "E2E nav one", v2: "E2E nav two" } as const;

export const BROKEN_SLOT = "app.nope";
export const BROKEN_PROBLEM_FRAGMENT = "slot: Invalid option";
export const FUTURE_ENGINES_RANGE = ">=99.0.0";
