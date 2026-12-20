
import { UI_CONTRACT, UI_SLOT_SINCE, uiOwnerOf } from "@agent-harness/kernel";
import { UI_MANIFEST_VERSION, uiSlotCatalog } from "@agent-harness/protocol/wire";

import type { IHost } from "../Host";

export type UiListed = {
  readonly id: string;
  readonly owner: string;
  readonly entry: Readonly<Record<string, unknown>>;
  readonly module?: { readonly plugin: string; readonly file: string; readonly css?: string; readonly hash: string; readonly scope?: readonly string[] };
};

export type UiList = {
  readonly items: readonly UiListed[];
  readonly revision: number;
  readonly contract: number;
  readonly manifestVersion: number;
  readonly owners: readonly { readonly owner: string; readonly rev: number }[];
  readonly refusals: readonly { readonly owner: string; readonly path: string; readonly message: string }[];
};

export type HoldsScope = (scope: string) => boolean;

const holdsAll: HoldsScope = () => true;

function revisionOf(text: string): number {
  let hash = 0x811c9dc5;
  for (let index = 0; index < text.length; index += 1) {
    hash ^= text.charCodeAt(index);
    hash = Math.imul(hash, 0x01000193) >>> 0;
  }
  return hash & 0x7fffffff;
}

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

export function listUiSlots(): { readonly contract: number; readonly slots: ReturnType<typeof uiSlotCatalog> } {
  return { contract: UI_CONTRACT, slots: uiSlotCatalog() };
}
