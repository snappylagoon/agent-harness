/**
 * The host's marketplace methods (docs/MARKETPLACE.md, "The app"): what the desktop app's Skills tab does with the marketplaces, the plugins installed from
 * them and the imported skill repositories. Thin over the `marketplace` service of `plugin-marketplace` (`MarketplaceAdmin`), which is there only when the
 * plugins file mounts the `marketplace` row. A refusal of the store (`MarketplaceError`) leaves as a `marketplace_*` error the protocol's table knows.
 */

import type { IMarketplaceAdminCall, IMarketplaceDone, IMarketplaceInspected, IMarketplaceListed, IMarketplaceUploaded, MarketplaceAdmin, MarketplaceKind, Scope } from "@agent-harness/plugin-marketplace";

import type { IHost } from "../Host";
import { isCommunityRef, setCommunityEnabled } from "./Community";

/** The code of "the host mounts no marketplace": the other codes are the store's own, spelled `marketplace_<code>`. */
export const MARKETPLACE_NOT_CONFIGURED = "marketplace_not_configured";

/** A marketplace refusal as the API reads one: a `code` the error table knows, and the store's details. */
export class MarketplaceRefused extends Error {
  constructor(
    readonly code: string,
    message: string,
    readonly detail: Readonly<Record<string, unknown>> = {},
  ) {
    super(message);
    this.name = "MarketplaceRefused";
  }
}

export type MarketplaceCall = { readonly kind: MarketplaceKind; readonly ref: string; readonly scope?: Scope; readonly trusted?: boolean };

function adminOf(host: IHost): MarketplaceAdmin {
  let admin: MarketplaceAdmin | undefined;
  try {
    admin = (host.kernel.root as { marketplace?: { admin?: MarketplaceAdmin } }).marketplace?.admin;
  } catch {
    admin = undefined;
  }
  if (admin === undefined) {
    throw new MarketplaceRefused(MARKETPLACE_NOT_CONFIGURED, "this host mounts no marketplace: add the `marketplace` and `bundles` rows to the plugins file (docs/MARKETPLACE.md)");
  }
  return admin;
}

/** Throw `error`, a store refusal spelled for the wire. */
export function spellRefusal(error: unknown): never {
  // by name, not `instanceof`: the plugin is loaded by its path and may be a second copy of the module
  if (error instanceof Error && error.name === "MarketplaceError") {
    const { code, details } = error as Error & { code: string; details: Readonly<Record<string, unknown>> };
    throw new MarketplaceRefused(`marketplace_${code}`, error.message, details);
  }
  throw error;
}

/** Run `work`, spelling a store refusal for the wire. */
function refused<T>(work: () => T): T {
  try {
    return work();
  } catch (error) {
    return spellRefusal(error);
  }
}

/** Only the keys a call has: the admin's options are `exactOptionalPropertyTypes`-clean. */
const callOf = (input: MarketplaceCall): IMarketplaceAdminCall => ({ kind: input.kind, ref: input.ref, ...(input.scope === undefined ? {} : { scope: input.scope }), ...(input.trusted === undefined ? {} : { trusted: input.trusted }) });

export function marketplaceList(host: IHost): IMarketplaceListed {
  return refused(() => adminOf(host).list());
}

export function marketplaceInspect(host: IHost, input: { readonly kind: MarketplaceKind; readonly ref: string }): IMarketplaceInspected {
  return refused(() => adminOf(host).inspect(input));
}

export function marketplaceAdd(host: IHost, input: MarketplaceCall): IMarketplaceDone {
  return refused(() => adminOf(host).add(callOf(input)));
}

export function marketplaceUpdate(host: IHost, input: MarketplaceCall): IMarketplaceDone {
  return refused(() => adminOf(host).update(callOf(input)));
}

export function marketplaceRemove(host: IHost, input: Omit<MarketplaceCall, "trusted">): IMarketplaceDone {
  return refused(() => adminOf(host).remove(callOf(input)));
}

export function marketplaceUpload(host: IHost, input: { readonly name: string; readonly data: Uint8Array }): IMarketplaceUploaded {
  return refused(() => adminOf(host).upload(input.name, input.data));
}

/** A community plugin (`<id>@community`) is turned on or off by the install state, and mounted or unmounted now: that answer is a promise. Any other plugin answers at once. */
export function marketplaceSetEnabled(host: IHost, input: { readonly ref: string; readonly enabled: boolean; readonly scope?: Scope }): IMarketplaceDone | Promise<IMarketplaceDone> {
  adminOf(host);
  if (isCommunityRef(host, input.ref)) {
    return setCommunityEnabled(host, input.ref, input.enabled);
  }
  return refused(() => adminOf(host).setEnabled({ ref: input.ref, enabled: input.enabled, ...(input.scope === undefined ? {} : { scope: input.scope }) }));
}
