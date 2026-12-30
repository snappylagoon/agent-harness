import type { AiClient, Context, DataHostBindings, ISessionUnitOfWork } from "@agent-harness/plugin-sdk";

/** Host-owned implementations; Data owns the lifetime of every unit it opens. */
export interface DataStorage {
  unitOfWork(label?: string): Promise<ISessionUnitOfWork>;
}

export interface DataBindings extends DataHostBindings {
  readonly storageOf: (ctx: Context) => DataStorage;
  readonly registryClient: (ctx: Context) => AiClient;
}

let configured: Readonly<DataBindings> | undefined;

/** Configure in the composition root before mounting Data or creating an embedder. */
export function configureDataBindings(next: Readonly<DataBindings>): void {
  const snapshot = { ...next };
  for (const name of functionBindings) {
    if (typeof snapshot[name] !== "function") {
      throw new TypeError(`data: host binding '${name}' must be a function`);
    }
  }
  for (const name of valueBindings) {
    if (snapshot[name] === undefined || snapshot[name] === null) {
      throw new TypeError(`data: host binding '${name}' is required`);
    }
  }
  configured = Object.freeze(snapshot);
}

/** Resolve only inside calls, after host composition has configured Data. */
export function dataBindings(): Readonly<DataBindings> {
  if (configured === undefined) {
    throw new Error("data: configureDataBindings must be called by the host before using host helpers");
  }
  return configured;
}

const functionBindings = [
  "storageOf", "registryClient", "SessionConflict", "FileStoreError",
  "createSchemaValidator", "parsePluginCollection", "parsePluginFilter", "parsePluginOrder",
  "transitionCollection", "transitionVector", "servingGeneration", "vectorSpecChanged",
  "canReact", "evaluateReactionFilter", "nextDepth", "reduceDelivery", "newId",
  "newPluginCollection", "newPluginMigration", "newPluginFile", "newPluginVector",
  "newPluginVectorState", "newPluginReactionDelivery", "profileOf", "vectorsOf", "blobKey",
  "stageBlobBytes", "registerBlobWriter", "publishBlobWriter", "settleBlobWriterFailure", "collectOwnedFileBlobs",
] as const satisfies readonly (keyof DataBindings)[];

const valueBindings = [
  "PluginDataApi", "PluginDataTier", "PluginDataState", "PluginDataEventKind",
  "PluginDataVectorMetric", "PluginDataVectorState", "PluginDataVectorEventKind",
  "PluginReactionDeliveryState", "PluginReactionDeliveryEventKind", "AiApprovalDuration",
  "DEFAULT_FILE_MAX_BYTES",
] as const satisfies readonly (keyof DataBindings)[];

export function storageOf(ctx: Context): DataStorage {
  return dataBindings().storageOf(ctx);
}

export function registryClient(ctx: Context): AiClient {
  return dataBindings().registryClient(ctx);
}
