/**
 * `ui.contributions.list` (docs/specs/UI_SLOTS.md): what the plugins and the `config/ui/` folder put in the desktop app's slots. The entries
 * were validated when they were registered (the kernel's `ui` registry), so this only filters: an entry written for a newer manifest contract
 * than this host serves is left out, and so is one that names a scope the caller's token does not hold. Each owner has a `rev` (a hash of its served items) in `owners`, and `refusals` lists the manifest files refused now.
 * The revision is a hash of what is
 * served, so it changes when, and only when, the served set does (no counter to keep in step with plugin reloads).
 */

import { UI_CONTRACT, UI_SLOT_SINCE, uiOwnerOf } from "@agent-harness/kernel";
import { UI_MANIFEST_VERSION, uiSlotCatalog } from "@agent-harness/protocol/wire";

import type { IHost } from "../Host";

export type UiListed = {
  /** `<plugin row>/<id>`. */
  readonly id: string;
  readonly owner: string;
  /** The manifest entry, keys as its author wrote them. */
  readonly entry: Readonly<Record<string, unknown>>;
  /** Only for a `module` entry: where the app loads its code from. */
  readonly module?: { readonly plugin: string; readonly file: string; readonly css?: string; readonly hash: string };
};

export type UiList = {
  readonly items: readonly UiListed[];
  readonly revision: number;
  readonly contract: number;
  readonly manifestVersion: number;
  /** One per owner with served items; `rev` changes only when that owner's items do. */
  readonly owners: readonly { readonly owner: string; readonly rev: number }[];
  /** The manifest files refused now, by path. */
  readonly refusals: readonly { readonly owner: string; readonly path: string; readonly message: string }[];
};

/** Whether the caller holds a scope; the engine's own callers hold all. */
export type HoldsScope = (scope: string) => boolean;

const holdsAll: HoldsScope = () => true;

/** FNV-1a over the text, kept to 31 bits: a small stable integer. */
function revisionOf(text: string): number {
  let hash = 0x811c9dc5;
  for (let index = 0; index < text.length; index += 1) {
    hash ^= text.charCodeAt(index);
    hash = Math.imul(hash, 0x01000193) >>> 0;
  }
  return hash & 0x7fffffff;
}

/** What a caller asks of the list: `includePreview` also serves the entries of plugins in status `preview`; `safe` serves only what ships (no user-origin entry). */
export type UiListOptions = { readonly includePreview?: boolean; readonly safe?: boolean };

export function listUi(host: IHost, holds: HoldsScope = holdsAll, options: UiListOptions = {}): UiList {
  const items = host.kernel.root.ui
    .list()
    .flatMap(({ id, entry }): UiListed[] => {
      if ((entry.status === "preview" && options.includePreview !== true) || (options.safe === true && entry.origin === "user")) {
        return [];
      }
      const requires = entry.manifest["requires"] as { readonly contract?: number; readonly scope?: readonly string[] } | undefined;
      const needs = Math.max(requires?.contract ?? 1, UI_SLOT_SINCE[entry.manifest["slot"] as keyof typeof UI_SLOT_SINCE] ?? 1);
      if (needs > UI_CONTRACT || (requires?.scope ?? []).some((scope) => !holds(scope))) {
        return [];
      }
      return [{ id, owner: uiOwnerOf(id), entry: entry.manifest, ...(entry.module === undefined ? {} : { module: entry.module }) }];
    })
    .sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
  const byOwner = new Map<string, UiListed[]>();
  for (const item of items) {
    byOwner.set(item.owner, [...(byOwner.get(item.owner) ?? []), item]);
  }
  const owners = [...byOwner]
    .map(([owner, own]) => ({ owner, rev: revisionOf(JSON.stringify(own)) }))
    .sort((a, b) => (a.owner < b.owner ? -1 : a.owner > b.owner ? 1 : 0));
  const refusals = host.kernel.root.ui.refusals().sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0));
  return { items, revision: revisionOf(JSON.stringify(items)), contract: UI_CONTRACT, manifestVersion: UI_MANIFEST_VERSION, owners, refusals };
}

/** `ui.slots.list`: the slot catalogue, built from the protocol's tables. */
export function listUiSlots(): { readonly contract: number; readonly slots: ReturnType<typeof uiSlotCatalog> } {
  return { contract: UI_CONTRACT, slots: uiSlotCatalog() };
}
