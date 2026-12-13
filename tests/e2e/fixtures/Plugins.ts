import { UiSlotId } from "@agent-harness/protocol/wire";

import { BROKEN_SLOT, EntryId, FUTURE_ENGINES_RANGE, NavTitle, PluginId } from "./Names";

// The manifest plugins of the deterministic loop checks, as file maps (`relative path -> text`) handed to `ui.plugins.validate` and `ui.plugins.install`
// inline. A manifest plugin is data only: no build, no module.

export type PluginFiles = Readonly<Record<string, string>>;

export const MANIFEST_FILE = "ui.plugin.json";

type Nav = { readonly id: string; readonly entryId: string; readonly version: string; readonly title: string; readonly slot?: string; readonly engines?: string };

const navPlugin = (nav: Nav): PluginFiles => ({
  [MANIFEST_FILE]: `${JSON.stringify(
    {
      id: nav.id,
      name: nav.title,
      version: nav.version,
      contract: 1,
      manifestVersion: 1,
      source: "workspace",
      ...(nav.engines === undefined ? {} : { engines: { harness: nav.engines } }),
      entries: [{ id: nav.entryId, slot: nav.slot ?? UiSlotId.AppNavItem, order: 900, kind: "panel", title: nav.title, icon: "puzzle", blocks: [{ kind: "markdown", text: `# ${nav.title}\n\nNothing here.` }] }],
    },
    null,
    2,
  )}\n`,
});

const base = { id: PluginId.nav, entryId: EntryId.nav } as const;

/** Version 1 of the nav plugin, and the upgrade a rollback goes back from. */
export const navPluginV1: PluginFiles = navPlugin({ ...base, version: "1.0.0", title: NavTitle.v1 });
export const navPluginV2: PluginFiles = navPlugin({ ...base, version: "2.0.0", title: NavTitle.v2 });

/** A manifest the validator refuses: an entry for a slot that does not exist. */
export const brokenPlugin: PluginFiles = navPlugin({ ...base, version: "1.0.0", title: NavTitle.v1, slot: BROKEN_SLOT });

/** A good plugin that needs a newer host (`engines.harness`): install refuses it as incompatible. */
export const incompatiblePlugin: PluginFiles = navPlugin({ id: PluginId.incompatible, entryId: EntryId.incompatible, version: "1.0.0", title: "E2E future", engines: FUTURE_ENGINES_RANGE });
