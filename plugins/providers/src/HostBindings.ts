import type {
  AiLab, AiLabModel, AiPricing, AiProvider, AiProviderModel, AuthRefusalCode,
  BindingDeps, Describe, IAiBinding, IAuthRefusal, IAuthenticator, IAuthService, IModelEntry, ModelFiles,
} from "@agent-harness/plugin-sdk";

/** Structural host contracts; implementations remain owned by auth, models and the host. */
export interface IModelCatalogueEntry extends IModelEntry {
  readonly key?: string;
  readonly providerModel: AiProviderModel;
  readonly lab?: AiLab;
  readonly labModel?: AiLabModel;
  readonly pricing?: AiPricing;
  readonly discount?: number;
}

export type ModelEntryExtras = {
  readonly provider?: AiProvider;
  readonly key?: string;
  readonly lab?: AiLab;
  readonly labModel?: AiLabModel;
};
export type ModelFilePaths = {
  readonly labs?: string;
  readonly providers?: string;
  readonly user?: string;
};
export type LocatedModelFiles = {
  readonly labs: string | null;
  readonly providers: string | null;
  readonly user: string | null;
};
export interface ModelsFiles {
  current(): ModelFiles;
  onChange(listener: (files: ModelFiles) => void): () => void;
}
export interface AuthService extends IAuthService {
  addAuthenticator(authenticator: IAuthenticator): () => void;
}

export interface ProviderBindings {
  constantTimeEqual(a: string, b: string): boolean;
  parseApiToken(text: string): { readonly id: string; readonly secret: string } | null;
  refusal(code: AuthRefusalCode): IAuthRefusal;
  modelAddress(model: AiProviderModel): string;
  modelEntry(model: AiProviderModel, extras?: ModelEntryExtras): IModelCatalogueEntry;
  locateModelFiles(given?: ModelFilePaths): LocatedModelFiles | null;
  readFiles(paths: LocatedModelFiles): ModelFiles;
  bindingFor(provider: AiProvider, options?: {
    readonly clock?: NonNullable<BindingDeps["clock"]>;
    readonly protocols?: Readonly<Record<string, (provider: AiProvider, clock: NonNullable<BindingDeps["clock"]>, deps?: BindingDeps) => IAiBinding>>;
    readonly deps?: BindingDeps;
  }): IAiBinding;
  defaultProviders(environ?: Readonly<Record<string, string | undefined>>, files?: Pick<ModelFiles, "providers" | "providersPath">): AiProvider[];
  readonly DESCRIBERS: Readonly<Record<string, Describe>>;
}

let bindings: Readonly<ProviderBindings> | undefined;

/** Configure once in the host composition before mounting provider entries. */
export function configureProviderBindings(next: Readonly<ProviderBindings>): void {
  const names: readonly Exclude<keyof ProviderBindings, "DESCRIBERS">[] = [
    "constantTimeEqual", "parseApiToken", "refusal", "modelAddress", "modelEntry", "locateModelFiles", "readFiles", "bindingFor", "defaultProviders",
  ];
  for (const name of names) {
    if (typeof next[name] !== "function") throw new TypeError(`providers: host binding '${name}' must be a function`);
  }
  if (typeof next.DESCRIBERS !== "object" || next.DESCRIBERS === null || Array.isArray(next.DESCRIBERS) || Object.values(next.DESCRIBERS).some((describe) => typeof describe !== "function")) {
    throw new TypeError("providers: host binding 'DESCRIBERS' must be a describer table");
  }
  bindings = Object.freeze({
    constantTimeEqual: next.constantTimeEqual, parseApiToken: next.parseApiToken, refusal: next.refusal,
    modelAddress: next.modelAddress, modelEntry: next.modelEntry,
    locateModelFiles: next.locateModelFiles, readFiles: next.readFiles,
    bindingFor: next.bindingFor, defaultProviders: next.defaultProviders, DESCRIBERS: next.DESCRIBERS,
  });
}

function required(): Readonly<ProviderBindings> {
  if (bindings === undefined) throw new Error("providers: configureProviderBindings must be called by the host before using host helpers");
  return bindings;
}

export function constantTimeEqual(...args: Parameters<ProviderBindings["constantTimeEqual"]>): boolean {
  return required().constantTimeEqual(...args);
}
export function parseApiToken(...args: Parameters<ProviderBindings["parseApiToken"]>): ReturnType<ProviderBindings["parseApiToken"]> {
  return required().parseApiToken(...args);
}
export function refusal(...args: Parameters<ProviderBindings["refusal"]>): IAuthRefusal {
  return required().refusal(...args);
}
export function modelAddress(...args: Parameters<ProviderBindings["modelAddress"]>): string {
  return required().modelAddress(...args);
}
export function modelEntry(...args: Parameters<ProviderBindings["modelEntry"]>): IModelCatalogueEntry {
  return required().modelEntry(...args);
}
export function locateModelFiles(...args: Parameters<ProviderBindings["locateModelFiles"]>): LocatedModelFiles | null {
  return required().locateModelFiles(...args);
}
export function bindingFor(...args: Parameters<ProviderBindings["bindingFor"]>): IAiBinding {
  return required().bindingFor(...args);
}
export function defaultProviders(...args: Parameters<ProviderBindings["defaultProviders"]>): AiProvider[] {
  return required().defaultProviders(...args);
}
/** Read lazily so importing the plugin does not require host configuration. */
export function providerDescribers(): ProviderBindings["DESCRIBERS"] {
  return required().DESCRIBERS;
}
export function readFiles(...args: Parameters<ProviderBindings["readFiles"]>): ModelFiles {
  return required().readFiles(...args);
}
