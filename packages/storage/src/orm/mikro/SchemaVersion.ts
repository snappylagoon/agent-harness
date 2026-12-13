/**
 * The schema version of a SQLite-family store: a raw-SQL table `schema_version` (not an entity), one row per version applied.
 * It lets a build refuse a database a newer build migrated (`SchemaTooNewError`) and lets a preflight say what opening would change.
 */

/** The minimal connection these helpers need (`em.getConnection()` of MikroORM). */
// `any`: MikroORM's `execute` is generic with a constraint on T and takes more optional parameters; the callers cast the rows.
// eslint-disable-next-line @typescript-eslint/no-explicit-any
export type SqlConnection = { execute(sql: string): Promise<any> };

/**
 * The schema version this build understands. Bump it when a column the previous build needs is added or removed (a change an
 * older build cannot work with); a store stamped higher than this is refused unless `allowDowngrade` is set.
 */
export const SCHEMA_VERSION = 1;

/** The stored schema is newer than this build understands. */
export class SchemaTooNewError extends Error {
  readonly code = "schema_too_new";

  constructor(
    readonly storedVersion: number,
    readonly buildVersion: number,
  ) {
    super(`the database schema (version ${storedVersion}) is newer than this build understands (version ${buildVersion}); pass allow-downgrade to open it anyway`);
    this.name = "SchemaTooNewError";
  }
}

/** The one `alter table .. add column` statements of a schema update script (`getUpdateSchemaSQL`). */
export function addColumnStatements(sql: string): string[] {
  return sql.split(";\n").map((one) => one.trim()).filter((one) => /^alter table .+ add column /i.test(one));
}

const quote = (value: string): string => `'${value.replaceAll("'", "''")}'`;

/** The highest stored version; null when the table is absent or empty (a store made before versions existed). */
export async function readSchemaVersion(connection: SqlConnection): Promise<number | null> {
  const tables = (await connection.execute("select name from sqlite_master where type = 'table' and name = 'schema_version'")) as { name: string }[];
  if (tables.length === 0) {
    return null;
  }
  const rows = (await connection.execute("select max(version) as version from schema_version")) as { version: number | null }[];
  const version = rows[0]?.version;
  return version === null || version === undefined ? null : Number(version);
}

/** Record one applied version (creates the table when it is not there). */
export async function writeSchemaVersion(connection: SqlConnection, version: number, buildId: string | null, appliedAt: string): Promise<void> {
  await connection.execute("create table if not exists schema_version (version integer not null, build_id text, applied_at text not null)");
  await connection.execute(`insert into schema_version (version, build_id, applied_at) values (${Math.trunc(version)}, ${buildId === null ? "null" : quote(buildId)}, ${quote(appliedAt)})`);
}

/** What opening a store would change, computed without applying anything. */
export type SchemaChangePlan = {
  readonly storedVersion: number | null;
  readonly buildVersion: number;
  readonly addedColumns: { readonly table: string; readonly column: string }[];
  readonly addedTables: string[];
  /** Columns the database has and this build's entities do not: an older build may still need them. */
  readonly droppedColumns: { readonly table: string; readonly column: string }[];
};

const NAME = "[`\"]?(\\w+)[`\"]?";

/** Parse the schema update scripts (safe, and the full one) into a plan. */
export function parseSchemaPlan(storedVersion: number | null, safeSql: string, fullSql: string): SchemaChangePlan {
  const addedColumns = addColumnStatements(safeSql).flatMap((statement) => {
    const found = new RegExp(`^alter table ${NAME} add column ${NAME}`, "i").exec(statement);
    return found === null ? [] : [{ table: found[1]!, column: found[2]! }];
  });
  const statements = (sql: string): string[] => sql.split(";\n").map((one) => one.trim());
  const addedTables = statements(safeSql).flatMap((statement) => {
    const found = new RegExp(`^create table (?:if not exists )?${NAME}`, "i").exec(statement);
    return found === null ? [] : [found[1]!];
  });
  const droppedColumns = statements(fullSql).flatMap((statement) => {
    const found = new RegExp(`^alter table ${NAME} drop column ${NAME}`, "i").exec(statement);
    return found === null ? [] : [{ table: found[1]!, column: found[2]! }];
  });
  return { storedVersion, buildVersion: SCHEMA_VERSION, addedColumns, addedTables, droppedColumns };
}

/** The dry report of a store, when it can give one (the SQLite family); null otherwise. */
export async function preflightSchema(storage: object): Promise<SchemaChangePlan | null> {
  const plan = (storage as { planSchemaChanges?: () => Promise<SchemaChangePlan> }).planSchemaChanges;
  return typeof plan === "function" ? await plan.call(storage) : null;
}
