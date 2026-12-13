import type { IBundleContents } from "./Bundle";
import { SkillImports } from "./Imports";
import type { IImportListed } from "./Imports";
import { MarketplaceError, MarketplaceErrorCode, Scope } from "./Store";
import type { IInstalled, IPluginListed, MarketplaceStore } from "./Store";

/**
 * What the desktop app's Skills tab does with the marketplace (docs/MARKETPLACE.md, "The app"): one facade over the store and the skill imports, with the shapes
 * the protocol's `marketplace.*` methods answer. It adds nothing the `/plugin:*` commands cannot do; it gives them structure instead of text.
 */

/** What an entry of a marketplace, or a skill repository, is: the third one is a repository that is only a tree of `SKILL.md` folders. */
export const MarketplaceKind = { Marketplace: "marketplace", Plugin: "plugin", Skills: "skills" } as const;
export type MarketplaceKind = (typeof MarketplaceKind)[keyof typeof MarketplaceKind];

export interface IMarketplaceListed {
  readonly marketplaces: readonly { readonly name: string; readonly source: string; readonly kind: string; readonly plugins: number }[];
  readonly plugins: readonly IPluginListed[];
  readonly installed: readonly IInstalled[];
  readonly imports: readonly IImportListed[];
  /** The scopes an install may use here: `user`, and the project's two when the host has a project. */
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
  /** What it is now called: the marketplace's own name, the plugin spec or the import's name. */
  readonly name: string;
  readonly message: string;
  /** False when nothing changed (the same version was already there). */
  readonly changed: boolean;
}

/** What an upload gives back: where the zip waits (`ref`, a source for `inspect` and `add` of kind `skills`), the name it will import as, and its size. */
export interface IMarketplaceUploaded {
  readonly ref: string;
  readonly name: string;
  readonly bytes: number;
}

export interface IMarketplaceAdminCall {
  readonly kind: MarketplaceKind;
  /** A source (a marketplace folder, `owner/repo`, a git URL), a plugin as `plugin@marketplace`, or the name of what is already added. */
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

  /** What `ref` would bring in, without bringing it. A marketplace holds no code of its own: nothing to inspect. */
  inspect(call: Pick<IMarketplaceAdminCall, "kind" | "ref">): IMarketplaceInspected {
    switch (call.kind) {
      case MarketplaceKind.Plugin: {
        const found = this.store.inspect(call.ref);
        return { kind: call.kind, ref: call.ref, name: found.spec, version: found.version, source: found.source, commit: found.commit, contents: found.contents, skillNames: [] };
      }
      case MarketplaceKind.Skills: {
        const found = this.imports.inspect(call.ref);
        return { kind: call.kind, ref: call.ref, name: found.name, version: null, source: found.source, commit: found.commit, contents: found.contents, skillNames: found.skillNames };
      }
      default:
        throw wrongKind(call.kind, "inspected");
    }
  }

  /** Keep a zip the page uploaded (a zip it was given, or a folder it zipped) as a source for a skill import. Nothing is read from it until `inspect` or `add`. */
  upload(name: string, data: Uint8Array): IMarketplaceUploaded {
    return this.imports.stage(name, data);
  }

  /** Add a marketplace, install a plugin, or import a skill repository. The last two need `trusted`. */
  add(call: IMarketplaceAdminCall): IMarketplaceDone {
    switch (call.kind) {
      case MarketplaceKind.Marketplace: {
        const added = this.store.addMarketplace(call.ref);
        return { kind: call.kind, ref: call.ref, name: added.name, message: `Added ${added.name}: ${added.plugins} plugin(s).`, changed: true };
      }
      case MarketplaceKind.Plugin: {
        const scope = scopeIn(this.store, call.scope);
        const done = this.store.install(call.ref, { trusted: call.trusted === true, ...(scope === undefined ? {} : { scope }) });
        return { kind: call.kind, ref: call.ref, name: done.spec, message: `${done.changed ? "Installed" : "Already installed:"} ${done.spec} ${done.version} (${done.scope}).`, changed: done.changed };
      }
      case MarketplaceKind.Skills: {
        const done = this.imports.add(call.ref, { trusted: call.trusted === true });
        return { kind: call.kind, ref: call.ref, name: done.name, message: `Imported ${done.name}: ${done.skills} skill(s).`, changed: done.changed };
      }
      default:
        return assertKind(call.kind);
    }
  }

  /** Fetch again: a marketplace (git), an installed plugin, or an imported skill repository. */
  update(call: IMarketplaceAdminCall): IMarketplaceDone {
    switch (call.kind) {
      case MarketplaceKind.Marketplace: {
        const updated = this.store.updateMarketplace(call.ref);
        return { kind: call.kind, ref: call.ref, name: updated.name, message: `Updated ${updated.name}: ${updated.plugins} plugin(s).`, changed: true };
      }
      case MarketplaceKind.Plugin: {
        const scope = scopeIn(this.store, call.scope);
        const done = this.store.update(call.ref, { trusted: call.trusted === true, ...(scope === undefined ? {} : { scope }) });
        return { kind: call.kind, ref: call.ref, name: done.spec, message: `${done.changed ? "Updated to" : "Already at"} ${done.version}: ${done.spec} (${done.scope}).`, changed: done.changed };
      }
      case MarketplaceKind.Skills: {
        const done = this.imports.update(call.ref, { trusted: call.trusted === true });
        return { kind: call.kind, ref: call.ref, name: done.name, message: `${done.changed ? "Updated" : "Already at the latest:"} ${done.name}: ${done.skills} skill(s).`, changed: done.changed };
      }
      default:
        return assertKind(call.kind);
    }
  }

  /** Remove a marketplace (refused while something installed came from it), uninstall a plugin, or delete an import. */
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

  /** Turn an installed plugin on or off in a scope (an import is on until it is removed). */
  setEnabled(call: { readonly ref: string; readonly enabled: boolean; readonly scope?: Scope }): IMarketplaceDone {
    this.store.setEnabled(call.ref, call.enabled, scopeIn(this.store, call.scope));
    return { kind: MarketplaceKind.Plugin, ref: call.ref, name: call.ref, message: `${call.enabled ? "Enabled" : "Disabled"} ${call.ref}.`, changed: true };
  }
}

function assertKind(kind: never): never {
  throw new MarketplaceError(MarketplaceErrorCode.Invalid, `unknown kind ${String(kind)}`);
}
