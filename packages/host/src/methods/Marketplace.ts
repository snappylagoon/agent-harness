
import type { IMarketplaceAdminCall, IMarketplaceDone, IMarketplaceInspected, IMarketplaceListed, IMarketplaceUploaded, MarketplaceAdmin, MarketplaceKind, Scope } from "@agent-harness/plugin-marketplace";

import type { IHost } from "../Host";
import { isCommunityRef, setCommunityEnabled } from "./Community";

export const MARKETPLACE_NOT_CONFIGURED = "marketplace_not_configured";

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

export function spellRefusal(error: unknown): never {
  if (error instanceof Error && error.name === "MarketplaceError") {
    const { code, details } = error as Error & { code: string; details: Readonly<Record<string, unknown>> };
    throw new MarketplaceRefused(`marketplace_${code}`, error.message, details);
  }
  throw error;
}

function refused<T>(work: () => T): T {
  try {
    return work();
  } catch (error) {
    return spellRefusal(error);
  }
}

async function refusedAsync<T>(work: () => Promise<T>): Promise<T> {
  try {
    return await work();
  } catch (error) {
    return spellRefusal(error);
  }
}

const callOf = (input: MarketplaceCall): IMarketplaceAdminCall => ({ kind: input.kind, ref: input.ref, ...(input.scope === undefined ? {} : { scope: input.scope }), ...(input.trusted === undefined ? {} : { trusted: input.trusted }) });

export function marketplaceList(host: IHost): IMarketplaceListed {
  return refused(() => adminOf(host).list());
}

export function marketplaceInspect(host: IHost, input: { readonly kind: MarketplaceKind; readonly ref: string }): Promise<IMarketplaceInspected> {
  return refusedAsync(async () => await adminOf(host).inspect(input));
}

export function marketplaceAdd(host: IHost, input: MarketplaceCall): Promise<IMarketplaceDone> {
  return refusedAsync(async () => await adminOf(host).add(callOf(input)));
}

export function marketplaceUpdate(host: IHost, input: MarketplaceCall): Promise<IMarketplaceDone> {
  return refusedAsync(async () => await adminOf(host).update(callOf(input)));
}

export function marketplaceRemove(host: IHost, input: Omit<MarketplaceCall, "trusted">): IMarketplaceDone {
  return refused(() => adminOf(host).remove(callOf(input)));
}

export function marketplaceUpload(host: IHost, input: { readonly name: string; readonly data: Uint8Array }): IMarketplaceUploaded {
  return refused(() => adminOf(host).upload(input.name, input.data));
}

export function marketplaceSetEnabled(host: IHost, input: { readonly ref: string; readonly enabled: boolean; readonly scope?: Scope }): IMarketplaceDone | Promise<IMarketplaceDone> {
  adminOf(host);
  if (isCommunityRef(host, input.ref)) {
    return setCommunityEnabled(host, input.ref, input.enabled);
  }
  return refused(() => adminOf(host).setEnabled({ ref: input.ref, enabled: input.enabled, ...(input.scope === undefined ? {} : { scope: input.scope }) }));
}
