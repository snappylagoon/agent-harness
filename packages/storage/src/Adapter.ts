/**
 * Narrow storage adapter contract: the MikroORM storage core and driver hooks
 * the database adapter packages build on. It is not part of the storage
 * consumer surface (docs/PACKAGES.md); drivers import `@agent-harness/storage`
 * for the public IStorage/openStorage contract.
 */
export { ENTITY_SCHEMAS, MikroStorage, migrateTurnSummariesPostgres, missingHotIndexes } from "./orm/mikro/Storage";
export type { MikroHooks } from "./orm/mikro/Storage";
export { SQLITE_READ_PRAGMAS, WAL_PRAGMAS, beginPolicy, busy, wrapBegin, wrapWriteCount } from "./orm/mikro/Begin";
export type { BeginPolicy, BusyContext, RawConnection } from "./orm/mikro/Begin";
export { installPgvector } from "./orm/mikro/repositories/PgvectorIndex";
export { installPluginVectorsPgvector } from "./orm/mikro/repositories/PluginVectorsPgvector";
