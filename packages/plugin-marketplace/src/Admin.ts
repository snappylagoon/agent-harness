import type { IBundleContents } from "./Bundle";
import { SkillImports } from "./Imports";
import type { IImportListed } from "./Imports";
import { MarketplaceError, MarketplaceErrorCode, Scope } from "./Store";
import type { IInstalled, IPluginListed, MarketplaceStore } from "./Store";


export const MarketplaceKind = { Marketplace: "marketplace", Plugin: "plugin", Skills: "skills" } as const;
export type MarketplaceKind = (typeof MarketplaceKind)[keyof typeof MarketplaceKind];

export interface IMarketplaceListed {
  readonly marketplaces: readonly { readonly name: string; readonly source: string; readonly kind: string; readonly plugins: number }[];
  readonly plugins: readonly IPluginListed[];
  readonly installed: readonly IInstalled[];
  readonly imports: readonly IImportListed[];
  readonly scopes: readonly Scope[];
}

export interface IMarketplaceInspected {
  readonly kind: MarketplaceKind;
  readonly ref: string;
  readonly name: string;
  readonly version: string | null;
  readonly source: string;
  readonly commit: string | null;
  readonly contents: IBundleContents;
  readonly skillNames: readonly string[];
}

export interface IMarketplaceDone {
  readonly kind: MarketplaceKind;
  readonly ref: string;
  readonly name: string;
  readonly message: string;
  readonly changed: boolean;
}

export interface IMarketplaceUploaded {
  readonly ref: string;
  readonly name: string;
  readonly bytes: number;
}

export interface IMarketplaceAdminCall {
  readonly kind: MarketplaceKind;
  readonly ref: string;
  readonly scope?: Scope;
  readonly trusted?: boolean;
}

const scopeIn = (store: MarketplaceStore, scope: Scope | undefined): Scope | undefined => {
  if (scope !== undefined && !store.scopes.includes(scope)) {
    throw new MarketplaceError(MarketplaceErrorCode.Invalid, `the ${scope} scope needs a project: this host has none`, { scope });
  }
  return scope;
};

const wrongKind = (kind: string, doing: string): MarketplaceError => new MarketplaceError(MarketplaceErrorCode.Invalid, `a ${kind} cannot be ${doing}`, { kind });

export class MarketplaceAdmin {
  private readonly imports: SkillImports;

  constructor(private readonly store: MarketplaceStore) {
    this.imports = new SkillImports(store);
  }

  list(): IMarketplaceListed {
    return {
      marketplaces: this.store.listMarketplaces(),
      plugins: this.store.listPlugins(),
      installed: this.store.listInstalled(),
      imports: this.imports.list(),
      scopes: this.store.scopes,
    };
  }

  async inspect(call: Pick<IMarketplaceAdminCall, "kind" | "ref">): Promise<IMarketplaceInspected> {
    switch (call.kind) {
      case MarketplaceKind.Plugin: {
        const found = await this.store.inspect(call.ref);
        return { kind: call.kind, ref: call.ref, name: found.spec, version: found.version, source: found.source, commit: found.commit, contents: found.contents, skillNames: [] };
      }
      case MarketplaceKind.Skills: {
        const found = await this.imports.inspect(call.ref);
        return { kind: call.kind, ref: call.ref, name: found.name, version: null, source: found.source, commit: found.commit, contents: found.contents, skillNames: found.skillNames };
      }
      default:
        throw wrongKind(call.kind, "inspected");
    }
  }

  upload(name: string, data: Uint8Array): IMarketplaceUploaded {
    return this.imports.stage(name, data);
  }

  async add(call: IMarketplaceAdminCall): Promise<IMarketplaceDone> {
    switch (call.kind) {
      case MarketplaceKind.Marketplace: {
        const added = await this.store.addMarketplace(call.ref);
        return { kind: call.kind, ref: call.ref, name: added.name, message: `Added ${added.name}: ${added.plugins} plugin(s).`, changed: true };
      }
      case MarketplaceKind.Plugin: {
        const scope = scopeIn(this.store, call.scope);
        const done = await this.store.install(call.ref, { trusted: call.trusted === true, ...(scope === undefined ? {} : { scope }) });
        return { kind: call.kind, ref: call.ref, name: done.spec, message: `${done.changed ? "Installed" : "Already installed:"} ${done.spec} ${done.version} (${done.scope}).`, changed: done.changed };
      }
      case MarketplaceKind.Skills: {
        const done = await this.imports.add(call.ref, { trusted: call.trusted === true });
        return { kind: call.kind, ref: call.ref, name: done.name, message: `Imported ${done.name}: ${done.skills} skill(s).`, changed: done.changed };
      }
      default:
        return assertKind(call.kind);
    }
  }

  async update(call: IMarketplaceAdminCall): Promise<IMarketplaceDone> {
    switch (call.kind) {
      case MarketplaceKind.Marketplace: {
        const updated = await this.store.updateMarketplace(call.ref);
        return { kind: call.kind, ref: call.ref, name: updated.name, message: `Updated ${updated.name}: ${updated.plugins} plugin(s).`, changed: true };
      }
      case MarketplaceKind.Plugin: {
        const scope = scopeIn(this.store, call.scope);
        const done = await this.store.update(call.ref, { trusted: call.trusted === true, ...(scope === undefined ? {} : { scope }) });
        return { kind: call.kind, ref: call.ref, name: done.spec, message: `${done.changed ? "Updated to" : "Already at"} ${done.version}: ${done.spec} (${done.scope}).`, changed: done.changed };
      }
      case MarketplaceKind.Skills: {
        const done = await this.imports.update(call.ref, { trusted: call.trusted === true });
        return { kind: call.kind, ref: call.ref, name: done.name, message: `${done.changed ? "Updated" : "Already at the latest:"} ${done.name}: ${done.skills} skill(s).`, changed: done.changed };
      }
      default:
        return assertKind(call.kind);
    }
  }

  remove(call: Omit<IMarketplaceAdminCall, "trusted">): IMarketplaceDone {
    switch (call.kind) {
      case MarketplaceKind.Marketplace:
        this.store.removeMarketplace(call.ref);
        return { kind: call.kind, ref: call.ref, name: call.ref, message: `Removed ${call.ref}.`, changed: true };
      case MarketplaceKind.Plugin:
        this.store.uninstall(call.ref, scopeIn(this.store, call.scope));
        return { kind: call.kind, ref: call.ref, name: call.ref, message: `Uninstalled ${call.ref}.`, changed: true };
      case MarketplaceKind.Skills:
        this.imports.remove(call.ref);
        return { kind: call.kind, ref: call.ref, name: call.ref, message: `Removed ${call.ref}.`, changed: true };
      default:
        return assertKind(call.kind);
    }
  }

  setEnabled(call: { readonly ref: string; readonly enabled: boolean; readonly scope?: Scope }): IMarketplaceDone {
    this.store.setEnabled(call.ref, call.enabled, scopeIn(this.store, call.scope));
    return { kind: MarketplaceKind.Plugin, ref: call.ref, name: call.ref, message: `${call.enabled ? "Enabled" : "Disabled"} ${call.ref}.`, changed: true };
  }
}

function assertKind(kind: never): never {
  throw new MarketplaceError(MarketplaceErrorCode.Invalid, `unknown kind ${String(kind)}`);
}
