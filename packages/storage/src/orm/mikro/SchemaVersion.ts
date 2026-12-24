
// eslint-disable-next-line @typescript-eslint/no-explicit-any
export type SqlConnection = { execute(sql: string): Promise<any> };

export const SCHEMA_VERSION = 2;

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

export function addColumnStatements(sql: string): string[] {
  return sql.split(";\n").map((one) => one.trim()).filter((one) => /^alter table .+ add column /i.test(one));
}

const quote = (value: string): string => `'${value.replaceAll("'", "''")}'`;

export async function readSchemaVersion(connection: SqlConnection): Promise<number | null> {
  const tables = (await connection.execute("select name from sqlite_master where type = 'table' and name = 'schema_version'")) as { name: string }[];
  if (tables.length === 0) {
    return null;
  }
  const rows = (await connection.execute("select max(version) as version from schema_version")) as { version: number | null }[];
  const version = rows[0]?.version;
  return version === null || version === undefined ? null : Number(version);
}

export async function writeSchemaVersion(connection: SqlConnection, version: number, buildId: string | null, appliedAt: string): Promise<void> {
  await connection.execute("create table if not exists schema_version (version integer not null, build_id text, applied_at text not null)");
  await connection.execute(`insert into schema_version (version, build_id, applied_at) values (${Math.trunc(version)}, ${buildId === null ? "null" : quote(buildId)}, ${quote(appliedAt)})`);
}

export type SchemaChangePlan = {
  readonly storedVersion: number | null;
  readonly buildVersion: number;
  readonly addedColumns: { readonly table: string; readonly column: string }[];
  readonly addedTables: string[];
  readonly droppedColumns: { readonly table: string; readonly column: string }[];
};

const NAME = "[`\"]?(\\w+)[`\"]?";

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

export async function preflightSchema(storage: object): Promise<SchemaChangePlan | null> {
  const plan = (storage as { planSchemaChanges?: () => Promise<SchemaChangePlan> }).planSchemaChanges;
  return typeof plan === "function" ? await plan.call(storage) : null;
}
