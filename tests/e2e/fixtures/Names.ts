// The names the deterministic loop spec (tests/e2e/Loop.webview2.ts) and its fixtures share (AGENTS.md: shared constants). The live specs name nothing of the
// agent's plugin: the agent picks its own ids.

/** The two manifest plugins of the loop checks; the id is also the plugin's folder name. */
export const PluginId = { nav: "e2e-nav", incompatible: "e2e-future" } as const;

/** The id of each plugin's one entry (`<plugin id>.<name>`). */
export const EntryId = { nav: `${PluginId.nav}.nav`, incompatible: `${PluginId.incompatible}.nav` } as const;

/** The title the nav plugin shows: one per version, so an upgrade and a rollback are visible in the DOM. */
export const NavTitle = { v1: "E2E nav one", v2: "E2E nav two" } as const;

/** The slot a broken manifest names: it is not a slot of any host. */
export const BROKEN_SLOT = "app.nope";
/** A fragment of the validator's sentence for the broken slot. */
export const BROKEN_PROBLEM_FRAGMENT = "slot: Invalid option";
/** The `engines.harness` range the incompatible plugin asks for. */
export const FUTURE_ENGINES_RANGE = ">=99.0.0";
