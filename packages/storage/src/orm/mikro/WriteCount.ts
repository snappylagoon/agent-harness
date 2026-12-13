/**
 * The row count of a write on libSQL (docs/SQLITE.md, "libSQL").
 *
 * `@mikro-orm/libsql` decides whether a statement returns rows by looking for the text ` returning ` in the SQL it was given, and
 * MikroORM gives it the SQL with the values written in. So an `UPDATE` or `INSERT` that stores a value containing " returning "
 * (a job's output, a sub-agent's report, a message) is run as if it had a `RETURNING` clause: the statement does run, the row is
 * written, but no row is read back and the count is `rows.length`, 0. Every conditional write that decides a race by its count
 * (`claim`, `move`, `finish`) then answers "lost" for a write it won, and the caller rolls its transaction back.
 *
 * `wrapWriteCount` puts the right count back: a write whose SQL has no `RETURNING` clause of its own and that came back with no
 * count gets the engine's `changes()` for the statement that just ran (a connection runs one statement at a time).
 */

type Query = { readonly sql: string; readonly parameters?: readonly unknown[] };

/** What the driver's `executeQuery` answers, as far as this file reads it. */
type Result = { readonly rows?: readonly unknown[]; readonly numAffectedRows?: bigint | number };

/** The raw connection, as far as this file touches it. */
type Executing = { executeQuery(query: Query): Promise<unknown> };

const WRITE = /^\s*(insert|update|delete|replace)\b/i;

/** `sql` without its quoted text and quoted names: what is left is the statement's own words. */
function words(sql: string): string {
  return sql.replace(/'(?:[^']|'')*'|"(?:[^"]|"")*"|`(?:[^`]|``)*`/g, " ");
}

/** Whether the statement is a write that really has a `RETURNING` clause (a word of its own, not inside a quoted value). */
export function hasReturning(sql: string): boolean {
  return /\breturning\b/i.test(words(sql));
}

/** Whether the statement is an `INSERT`, `UPDATE` or `DELETE` that has no `RETURNING` clause: its answer is a count, never rows. */
export function isPlainWrite(sql: string): boolean {
  return WRITE.test(sql) && !hasReturning(sql);
}

/** Replace `connection.executeQuery` so a plain write always answers with the engine's count of changed rows. */
export function wrapWriteCount(connection: Executing): void {
  const inner = connection.executeQuery.bind(connection);
  connection.executeQuery = async (query: Query): Promise<unknown> => {
    const result = await inner(query);
    const answer = result as Result;
    if (!isPlainWrite(query.sql) || answer.numAffectedRows !== undefined) {
      return result;
    }
    const counted = (await inner({ sql: "select changes() as changes", parameters: [] })) as { rows: readonly { changes: number | bigint }[] };
    return { ...answer, numAffectedRows: counted.rows[0]?.changes ?? 0 };
  };
}
